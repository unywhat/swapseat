use crate::{Backend, Result};
use std::mem::size_of;
use windows_sys::Win32::Foundation::POINT;
use windows_sys::Win32::UI::HiDpi::{SetProcessDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::*;
use windows_sys::Win32::UI::WindowsAndMessaging::*;

pub struct Windows {
    x: i32,
    y: i32,
    w: i32,
    h: i32,
}

/// The app already knows the screens on Windows; print the pointer position, for debugging.
pub fn list() -> Result<()> {
    let mut p = POINT { x: 0, y: 0 };
    unsafe {
        SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        GetCursorPos(&mut p);
    }
    println!("{}\t{}", p.x, p.y);
    Ok(())
}

/// Arguments: --rect X Y W H, the shared screen in physical pixels.
pub fn open(args: &[String]) -> Result<Windows> {
    unsafe { SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) };
    let n: Vec<i32> = args.iter().skip(1).filter_map(|a| a.parse().ok()).collect();
    match (args.first().map(String::as_str), n.as_slice()) {
        (Some("--rect"), &[x, y, w, h]) if w > 0 && h > 0 => Ok(Windows { x, y, w, h }),
        _ => Err("expected --rect X Y W H".into()),
    }
}

/// The tests cannot touch a real keyboard, so they mark input that stands in for one.
pub const TEST_MARK: usize = 0x5377_6170;

fn marker() -> usize {
    if std::env::var_os("SWAPSEAT_TEST_HANDS").is_some() { TEST_MARK } else { 0 }
}

fn send(input: INPUT) -> Result<()> {
    // Windows drops input aimed at administrator windows; that must not end the session.
    if unsafe { SendInput(1, &input, size_of::<INPUT>() as i32) } != 1 {
        eprintln!("Windows blocked an input event");
    }
    Ok(())
}

fn mouse(dx: i32, dy: i32, data: i32, flags: MOUSE_EVENT_FLAGS) -> Result<()> {
    send(INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 { mi: MOUSEINPUT { dx, dy, mouseData: data as u32, dwFlags: flags, time: 0, dwExtraInfo: marker() } },
    })
}

/// Linux key code to (scan code, extended).
fn scancode(code: u32) -> Option<(u16, bool)> {
    Some(match code {
        1..=83 | 86..=88 => (code as u16, false),
        89 => (0x73, false),  // IntlRo
        92 => (0x79, false),  // Convert
        93 => (0x70, false),  // KanaMode
        94 => (0x7B, false),  // NonConvert
        96 => (0x1C, true),   // NumpadEnter
        97 => (0x1D, true),   // ControlRight
        98 => (0x35, true),   // NumpadDivide
        99 => (0x37, true),   // PrintScreen
        100 => (0x38, true),  // AltRight
        102 => (0x47, true),  // Home
        103 => (0x48, true),  // ArrowUp
        104 => (0x49, true),  // PageUp
        105 => (0x4B, true),  // ArrowLeft
        106 => (0x4D, true),  // ArrowRight
        107 => (0x4F, true),  // End
        108 => (0x50, true),  // ArrowDown
        109 => (0x51, true),  // PageDown
        110 => (0x52, true),  // Insert
        111 => (0x53, true),  // Delete
        113 => (0x20, true),  // AudioVolumeMute
        114 => (0x2E, true),  // AudioVolumeDown
        115 => (0x30, true),  // AudioVolumeUp
        124 => (0x7D, false), // IntlYen
        125 => (0x5B, true),  // MetaLeft
        126 => (0x5C, true),  // MetaRight
        127 => (0x5D, true),  // ContextMenu
        163 => (0x19, true),  // MediaTrackNext
        164 => (0x22, true),  // MediaPlayPause
        165 => (0x10, true),  // MediaTrackPrevious
        _ => return None,
    })
}

impl Backend for Windows {
    fn motion(&mut self, x: u32, y: u32) -> Result<()> {
        let (vx, vy, vw, vh) = unsafe {
            (
                GetSystemMetrics(SM_XVIRTUALSCREEN),
                GetSystemMetrics(SM_YVIRTUALSCREEN),
                GetSystemMetrics(SM_CXVIRTUALSCREEN),
                GetSystemMetrics(SM_CYVIRTUALSCREEN),
            )
        };
        // Pixel on the shared screen, then its centre in the 0..65536 desktop space.
        let place = |t: u32, start: i32, len: i32, v0: i32, vlen: i32| {
            let px = i64::from(start) + i64::from(t) * i64::from(len) / 65536;
            (((px - i64::from(v0)) * 65536 + 32768) / i64::from(vlen.max(1))) as i32
        };
        mouse(
            place(x, self.x, self.w, vx, vw),
            place(y, self.y, self.h, vy, vh),
            0,
            MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK,
        )
    }

    fn button(&mut self, button: u32, down: bool) -> Result<()> {
        let (on, off, data) = match button {
            0 => (MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP, 0),
            1 => (MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP, 0),
            2 => (MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP, 0),
            n => (MOUSEEVENTF_XDOWN, MOUSEEVENTF_XUP, n as i32 - 2),
        };
        mouse(0, 0, data, if down { on } else { off })
    }

    fn wheel(&mut self, dx: i32, dy: i32) -> Result<()> {
        if dy != 0 {
            mouse(0, 0, -dy, MOUSEEVENTF_WHEEL)?;
        }
        if dx != 0 {
            mouse(0, 0, dx, MOUSEEVENTF_HWHEEL)?;
        }
        Ok(())
    }

    fn key(&mut self, code: u32, down: bool, _repeat: bool) -> Result<()> {
        let Some((scan, extended)) = scancode(code) else { return Ok(()) };
        let mut flags = KEYEVENTF_SCANCODE;
        if extended {
            flags |= KEYEVENTF_EXTENDEDKEY;
        }
        if !down {
            flags |= KEYEVENTF_KEYUP;
        }
        send(INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: 0, wScan: scan, dwFlags: flags, time: 0, dwExtraInfo: marker() } },
        })
    }
}

/// Scan code to Linux key code, the reverse of `scancode`.
pub fn evdev(scan: u32, extended: bool) -> Option<u32> {
    match (scan, extended) {
        (0x45, _) => return extended.then_some(69), // NumLock; without the flag it is Pause
        (0x36, _) => return Some(54),               // ShiftRight comes with a stray flag
        _ => {}
    }
    (1..=247).find(|&c| scancode(c) == Some((scan as u16, extended)))
}
