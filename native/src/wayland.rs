//! Hyprland, Sway and other compositors with the wlr virtual pointer protocol.

use crate::{Backend, Result};
use rustix::fs::{memfd_create, MemfdFlags};
use std::io::Write;
use std::os::fd::{AsFd, OwnedFd};
use std::time::Instant;
use wayland_client::{
    globals::{registry_queue_init, GlobalListContents},
    protocol::{
        wl_buffer, wl_compositor, wl_keyboard, wl_output, wl_pointer, wl_region, wl_registry, wl_seat, wl_shm, wl_shm_pool,
        wl_surface,
    },
    Connection, Dispatch, EventQueue, Proxy, QueueHandle, WEnum,
};
use wayland_protocols_misc::zwp_virtual_keyboard_v1::client::{
    zwp_virtual_keyboard_manager_v1::ZwpVirtualKeyboardManagerV1, zwp_virtual_keyboard_v1::ZwpVirtualKeyboardV1,
};
use wayland_protocols_wlr::layer_shell::v1::client::{zwlr_layer_shell_v1, zwlr_layer_surface_v1};
use wayland_protocols_wlr::virtual_pointer::v1::client::{
    zwlr_virtual_pointer_manager_v1::ZwlrVirtualPointerManagerV1, zwlr_virtual_pointer_v1::ZwlrVirtualPointerV1,
};
use xkbcommon::xkb;

#[derive(Default)]
struct Output {
    name: String,
    width: i32,
    height: i32,
}

#[derive(Default)]
struct State {
    outputs: Vec<(wl_output::WlOutput, Output)>,
    has_keyboard: bool,
    keymap: Option<(OwnedFd, u32)>,
}

impl Dispatch<wl_registry::WlRegistry, GlobalListContents> for State {
    fn event(_: &mut Self, _: &wl_registry::WlRegistry, _: wl_registry::Event, _: &GlobalListContents, _: &Connection, _: &QueueHandle<Self>) {}
}

impl Dispatch<wl_output::WlOutput, ()> for State {
    fn event(state: &mut Self, proxy: &wl_output::WlOutput, event: wl_output::Event, _: &(), _: &Connection, _: &QueueHandle<Self>) {
        let Some((_, out)) = state.outputs.iter_mut().find(|(p, _)| p == proxy) else { return };
        match event {
            wl_output::Event::Name { name } => out.name = name,
            wl_output::Event::Mode { flags: WEnum::Value(f), width, height, .. } if f.contains(wl_output::Mode::Current) => {
                (out.width, out.height) = (width, height);
            }
            _ => {}
        }
    }
}

impl Dispatch<wl_seat::WlSeat, ()> for State {
    fn event(state: &mut Self, _: &wl_seat::WlSeat, event: wl_seat::Event, _: &(), _: &Connection, _: &QueueHandle<Self>) {
        if let wl_seat::Event::Capabilities { capabilities: WEnum::Value(c) } = event {
            state.has_keyboard = c.contains(wl_seat::Capability::Keyboard);
        }
    }
}

impl Dispatch<wl_keyboard::WlKeyboard, ()> for State {
    fn event(state: &mut Self, _: &wl_keyboard::WlKeyboard, event: wl_keyboard::Event, _: &(), _: &Connection, _: &QueueHandle<Self>) {
        if let wl_keyboard::Event::Keymap { format: WEnum::Value(wl_keyboard::KeymapFormat::XkbV1), fd, size } = event {
            state.keymap = Some((fd, size));
        }
    }
}

impl Dispatch<zwlr_layer_surface_v1::ZwlrLayerSurfaceV1, ()> for State {
    fn event(_: &mut Self, proxy: &zwlr_layer_surface_v1::ZwlrLayerSurfaceV1, event: zwlr_layer_surface_v1::Event, _: &(), _: &Connection, _: &QueueHandle<Self>) {
        if let zwlr_layer_surface_v1::Event::Configure { serial, .. } = event {
            proxy.ack_configure(serial);
        }
    }
}

wayland_client::delegate_noop!(State: ignore wl_surface::WlSurface);
wayland_client::delegate_noop!(State: ignore wl_shm::WlShm);
wayland_client::delegate_noop!(State: ignore wl_buffer::WlBuffer);
wayland_client::delegate_noop!(State: wl_shm_pool::WlShmPool);
wayland_client::delegate_noop!(State: wl_compositor::WlCompositor);
wayland_client::delegate_noop!(State: wl_region::WlRegion);
wayland_client::delegate_noop!(State: zwlr_layer_shell_v1::ZwlrLayerShellV1);
wayland_client::delegate_noop!(State: ZwpVirtualKeyboardManagerV1);
wayland_client::delegate_noop!(State: ZwpVirtualKeyboardV1);
wayland_client::delegate_noop!(State: ZwlrVirtualPointerManagerV1);
wayland_client::delegate_noop!(State: ZwlrVirtualPointerV1);

pub struct Wayland {
    queue: EventQueue<State>,
    state: State,
    pointer: ZwlrVirtualPointerV1,
    keyboard: ZwpVirtualKeyboardV1,
    xkb: xkb::State,
    start: Instant,
}

struct Session {
    globals: wayland_client::globals::GlobalList,
    queue: EventQueue<State>,
    state: State,
}

fn connect() -> Result<Session> {
    let conn = Connection::connect_to_env().map_err(|e| format!("No Wayland session found: {e}"))?;
    let (globals, mut queue) = registry_queue_init::<State>(&conn)?;
    let qh = queue.handle();
    let mut state = State::default();
    for g in globals.contents().clone_list().iter().filter(|g| g.interface == wl_output::WlOutput::interface().name) {
        let out = globals.registry().bind(g.name, g.version.min(4), &qh, ());
        state.outputs.push((out, Output::default()));
    }
    queue.roundtrip(&mut state)?;
    Ok(Session { globals, queue, state })
}

pub fn list() -> Result<()> {
    for (_, o) in connect()?.state.outputs {
        println!("{}\t{}\t{}", o.name, o.width, o.height);
    }
    Ok(())
}

/// Draws one almost invisible pixel for a moment. Screen sharing sends a picture
/// only when something changes, so a still screen would otherwise stay black.
pub fn poke(output: &str) -> Result<()> {
    let Session { globals, mut queue, mut state } = connect()?;
    let qh = queue.handle();
    let output = state.outputs.iter().find(|(_, o)| o.name == output).ok_or("that screen is gone")?.0.clone();
    let compositor: wl_compositor::WlCompositor = globals.bind(&qh, 1..=4, ())?;
    let shm: wl_shm::WlShm = globals.bind(&qh, 1..=1, ())?;
    let shell: zwlr_layer_shell_v1::ZwlrLayerShellV1 = globals.bind(&qh, 1..=4, ())?;

    let mut file = std::fs::File::from(memfd_create("swapseat-pixel", MemfdFlags::CLOEXEC)?);
    file.write_all(&[0, 0, 0, 1, 0, 0, 0, 2])?; // two pixels, each barely visible
    let pool = shm.create_pool(file.as_fd(), 8, &qh, ());
    let pixels = [0, 4].map(|at| pool.create_buffer(at, 1, 1, 4, wl_shm::Format::Argb8888, &qh, ()));

    let surface = compositor.create_surface(&qh, ());
    surface.set_input_region(Some(&compositor.create_region(&qh, ())));
    let layer = shell.get_layer_surface(&surface, Some(&output), zwlr_layer_shell_v1::Layer::Overlay, "swapseat".into(), &qh, ());
    layer.set_size(1, 1);
    layer.set_anchor(zwlr_layer_surface_v1::Anchor::Top | zwlr_layer_surface_v1::Anchor::Left);
    layer.set_exclusive_zone(-1);
    surface.commit();
    queue.roundtrip(&mut state)?;
    for i in 0..10 {
        surface.attach(Some(&pixels[i % 2]), 0, 0);
        surface.damage(0, 0, 1, 1);
        surface.commit();
        queue.roundtrip(&mut state)?;
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
    Ok(())
}

/// Used when no real keyboard is plugged in.
fn default_keymap() -> Result<(OwnedFd, u32)> {
    let ctx = xkb::Context::new(xkb::CONTEXT_NO_FLAGS);
    let map = xkb::Keymap::new_from_names(&ctx, "", "", "", "", None, xkb::KEYMAP_COMPILE_NO_FLAGS)
        .ok_or("could not build a keyboard layout")?;
    let mut text = map.get_as_string(xkb::KEYMAP_FORMAT_TEXT_V1).into_bytes();
    text.push(0);
    let mut file = std::fs::File::from(memfd_create("swapseat-keymap", MemfdFlags::CLOEXEC)?);
    file.write_all(&text)?;
    Ok((file.into(), text.len() as u32))
}

pub fn open(args: &[String]) -> Result<Wayland> {
    let Session { globals, mut queue, mut state } = connect()?;
    let qh = queue.handle();

    let wanted = args.iter().position(|a| a == "--output").and_then(|i| args.get(i + 1));
    let output = match wanted {
        Some(name) => Some(state.outputs.iter().find(|(_, o)| &o.name == name).ok_or("that screen is gone")?.0.clone()),
        None => None,
    };

    const HINT: &str = "This desktop does not allow remote control. It works on Hyprland, Sway and similar; others can only be viewed.";
    let pointers: ZwlrVirtualPointerManagerV1 = globals.bind(&qh, 2..=2, ()).map_err(|_| HINT)?;
    let keyboards: ZwpVirtualKeyboardManagerV1 = globals.bind(&qh, 1..=1, ()).map_err(|_| HINT)?;
    let seat: wl_seat::WlSeat = globals.bind(&qh, 1..=7, ())?;
    queue.roundtrip(&mut state)?;

    if state.has_keyboard {
        let kb = seat.get_keyboard(&qh, ());
        queue.roundtrip(&mut state)?;
        if kb.version() >= 3 {
            kb.release();
        }
    }
    let (fd, size) = match state.keymap.take() {
        Some(k) => k,
        None => default_keymap()?,
    };

    let pointer = pointers.create_virtual_pointer_with_output(Some(&seat), output.as_ref(), &qh, ());
    let keyboard = keyboards.create_virtual_keyboard(&seat, &qh, ());
    keyboard.keymap(wl_keyboard::KeymapFormat::XkbV1.into(), fd.as_fd(), size);

    let ctx = xkb::Context::new(xkb::CONTEXT_NO_FLAGS);
    let map = unsafe {
        xkb::Keymap::new_from_fd(&ctx, fd, size as usize, xkb::KEYMAP_FORMAT_TEXT_V1, xkb::KEYMAP_COMPILE_NO_FLAGS)
    }?
    .ok_or("could not read the keyboard layout")?;
    queue.roundtrip(&mut state)?;
    Ok(Wayland { queue, state, pointer, keyboard, xkb: xkb::State::new(&map), start: Instant::now() })
}

impl Wayland {
    fn time(&self) -> u32 {
        self.start.elapsed().as_millis() as u32
    }
    fn sync(&mut self) -> Result<()> {
        self.queue.roundtrip(&mut self.state)?;
        Ok(())
    }
}

impl Backend for Wayland {
    fn motion(&mut self, x: u32, y: u32) -> Result<()> {
        self.pointer.motion_absolute(self.time(), x, y, 65536, 65536);
        self.pointer.frame();
        self.sync()
    }

    fn button(&mut self, button: u32, down: bool) -> Result<()> {
        // BTN_LEFT, BTN_MIDDLE, BTN_RIGHT, BTN_SIDE, BTN_EXTRA
        let code = [0x110, 0x112, 0x111, 0x113, 0x114][button as usize];
        let state = if down { wl_pointer::ButtonState::Pressed } else { wl_pointer::ButtonState::Released };
        self.pointer.button(self.time(), code, state);
        self.pointer.frame();
        self.sync()
    }

    fn wheel(&mut self, dx: i32, dy: i32) -> Result<()> {
        let time = self.time();
        self.pointer.axis_source(wl_pointer::AxisSource::Wheel);
        for (axis, d) in [(wl_pointer::Axis::HorizontalScroll, dx), (wl_pointer::Axis::VerticalScroll, dy)] {
            if d != 0 {
                let value = f64::from(d) / 8.0;
                match d / 120 {
                    0 => self.pointer.axis(time, axis, value),
                    steps => self.pointer.axis_discrete(time, axis, value, steps),
                }
            }
        }
        self.pointer.frame();
        self.sync()
    }

    fn key(&mut self, code: u32, down: bool, repeat: bool) -> Result<()> {
        if repeat {
            return Ok(()); // programs repeat held keys themselves on Wayland
        }
        self.keyboard.key(self.time(), code, down.into());
        let dir = if down { xkb::KeyDirection::Down } else { xkb::KeyDirection::Up };
        if self.xkb.update_key((code + 8).into(), dir) != 0 {
            let s = &self.xkb;
            self.keyboard.modifiers(
                s.serialize_mods(xkb::STATE_MODS_DEPRESSED),
                s.serialize_mods(xkb::STATE_MODS_LATCHED),
                s.serialize_mods(xkb::STATE_MODS_LOCKED),
                s.serialize_layout(xkb::STATE_LAYOUT_EFFECTIVE),
            );
        }
        self.sync()
    }
}
