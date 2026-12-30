//! Takes the real keyboards and mice from the desktop, through libinput so that
//! touchpads and pointer speed behave normally.

use crate::{exit_with_app, Escape, Result};
use input::event::keyboard::{KeyState, KeyboardEventTrait};
use input::event::pointer::{Axis, ButtonState, PointerScrollEvent};
use input::event::{KeyboardEvent, PointerEvent};
use input::{Event, Libinput, LibinputInterface};
use std::fs::{File, OpenOptions};
use std::os::fd::{AsRawFd, OwnedFd};
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
use std::path::{Path, PathBuf};
use std::time::Duration;

const EVIOCGRAB: libc::c_ulong = 0x4004_4590;
const EVIOCGKEY: libc::c_ulong = 0x8060_4518; // 96 bytes, one bit per key

/// Keyboards, mice and touchpads. Power buttons and lid switches stay with the system.
fn devices() -> Vec<PathBuf> {
    let Ok(dir) = std::fs::read_dir("/dev/input") else { return vec![] };
    let mut found: Vec<PathBuf> = dir
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.file_name().is_some_and(|n| n.to_string_lossy().starts_with("event")))
        .filter(|p| {
            let Ok(meta) = std::fs::metadata(p) else { return false };
            let (major, minor) = (libc::major(meta.rdev()), libc::minor(meta.rdev()));
            let info = std::fs::read_to_string(format!("/run/udev/data/c{major}:{minor}")).unwrap_or_default();
            info.lines().any(|l| {
                ["E:ID_INPUT_KEYBOARD=1", "E:ID_INPUT_MOUSE=1", "E:ID_INPUT_TOUCHPAD=1", "E:ID_INPUT_POINTINGSTICK=1"].contains(&l)
            })
        })
        .collect();
    found.sort();
    found
}

pub fn check() -> Result<()> {
    let all = devices();
    if all.is_empty() {
        return Err("No keyboard or mouse was found.".into());
    }
    if all.iter().any(|p| File::open(p).is_err()) {
        return Err("TrueSwap needs permission to read your keyboard and mouse. Run: sudo usermod -aG input $USER, then log out and in.".into());
    }
    Ok(())
}

struct Grabber;

impl LibinputInterface for Grabber {
    fn open_restricted(&mut self, path: &Path, flags: i32) -> std::result::Result<OwnedFd, i32> {
        let file = OpenOptions::new()
            .custom_flags(flags)
            .read(true)
            .write(flags & libc::O_ACCMODE != libc::O_RDONLY)
            .open(path)
            .map_err(|e| e.raw_os_error().unwrap_or(libc::EIO))?;
        // The desktop must see held keys go up first, or it would think they stay down.
        for _ in 0..300 {
            let mut keys = [0u8; 96];
            let n = unsafe { libc::ioctl(file.as_raw_fd(), EVIOCGKEY as _, keys.as_mut_ptr()) };
            if n < 0 || keys.iter().all(|b| *b == 0) {
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        if unsafe { libc::ioctl(file.as_raw_fd(), EVIOCGRAB as _, 1) } != 0 {
            return Err(std::io::Error::last_os_error().raw_os_error().unwrap_or(libc::EIO));
        }
        Ok(file.into())
    }
    fn close_restricted(&mut self, fd: OwnedFd) {
        drop(fd); // closing also ends the grab
    }
}

pub fn run(mouse: bool) -> Result<()> {
    if !mouse {
        return Err("not supported here".into());
    }
    check()?;
    exit_with_app();
    let mut lib = Libinput::new_from_path(Grabber);
    for path in devices() {
        let name = path.to_string_lossy();
        match lib.path_add_device(&name) {
            Some(mut dev) => {
                let _ = dev.config_tap_set_enabled(true); // fails on anything but a touchpad
            }
            None => return Err(format!("Could not take over {name}. Another program may be using it.").into()),
        }
    }
    println!("ready");

    let mut escape = Escape::default();
    loop {
        let mut poll = libc::pollfd { fd: lib.as_raw_fd(), events: libc::POLLIN, revents: 0 };
        unsafe { libc::poll(&mut poll, 1, -1) };
        lib.dispatch()?;
        for event in &mut lib {
            match event {
                Event::Keyboard(KeyboardEvent::Key(k)) => {
                    let down = k.key_state() == KeyState::Pressed;
                    if escape.key(k.key(), down) {
                        println!("escape");
                        return Ok(());
                    }
                    println!("k {} {}", k.key(), u8::from(down));
                }
                Event::Pointer(PointerEvent::Motion(m)) => println!("d {:.2} {:.2}", m.dx(), m.dy()),
                Event::Pointer(PointerEvent::Button(b)) => {
                    let n = match b.button() {
                        0x110 => 0,
                        0x111 => 2,
                        0x112 => 1,
                        0x113 => 3,
                        0x114 => 4,
                        _ => continue,
                    };
                    println!("b {n} {}", u8::from(b.button_state() == ButtonState::Pressed));
                }
                Event::Pointer(PointerEvent::ScrollWheel(s)) => {
                    let get = |a| if s.has_axis(a) { s.scroll_value_v120(a) } else { 0.0 };
                    println!("w {:.0} {:.0}", get(Axis::Horizontal), get(Axis::Vertical));
                }
                Event::Pointer(PointerEvent::ScrollFinger(s)) => {
                    let get = |a| if s.has_axis(a) { s.scroll_value(a) * 8.0 } else { 0.0 };
                    println!("w {:.0} {:.0}", get(Axis::Horizontal), get(Axis::Vertical));
                }
                _ => {}
            }
        }
    }
}
