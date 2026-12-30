//! Takes the real keyboard and mouse from Windows with low-level hooks. Input that
//! programs make, such as the friend's, is let through to this computer.
//! Windows keeps Ctrl+Alt+Del and Win+L for itself.

use crate::platform::{evdev, TEST_MARK};
use crate::{exit_with_app, Escape, Result};
use std::cell::RefCell;
use std::ptr::null_mut;
use std::sync::mpsc::{channel, Sender};
use windows_sys::Win32::Foundation::{LPARAM, LRESULT, POINT, WPARAM};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::UI::HiDpi::{SetProcessDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::GetAsyncKeyState;
use windows_sys::Win32::UI::WindowsAndMessaging::*;

struct Hooks {
    out: Sender<String>,
    escape: Escape,
    test: bool,
    done: bool,
}

thread_local! {
    static HOOKS: RefCell<Option<Hooks>> = const { RefCell::new(None) };
}

pub fn check() -> Result<()> {
    Ok(())
}

impl Hooks {
    fn real(&self, injected: bool, extra: usize) -> bool {
        !self.done && (!injected || (self.test && extra == TEST_MARK))
    }
    fn say(&self, line: String) {
        let _ = self.out.send(line);
    }
}

/// Runs `f` for an event; true means the event is ours and Windows must not see it.
unsafe fn hook(code: i32, w: WPARAM, l: LPARAM, f: impl FnOnce(&mut Hooks) -> bool) -> LRESULT {
    if code == HC_ACTION as i32 && HOOKS.with(|h| h.borrow_mut().as_mut().is_some_and(f)) {
        return 1;
    }
    CallNextHookEx(null_mut(), code, w, l)
}

unsafe extern "system" fn keyboard(code: i32, w: WPARAM, l: LPARAM) -> LRESULT {
    hook(code, w, l, |h| {
        let e = &*(l as *const KBDLLHOOKSTRUCT);
        if !h.real(e.flags & LLKHF_INJECTED != 0, e.dwExtraInfo) {
            return false;
        }
        let down = e.flags & LLKHF_UP == 0;
        // AltGr also sends a made-up Ctrl with an odd scan code; it finds no key here.
        if let Some(key) = evdev(e.scanCode, e.flags & LLKHF_EXTENDED != 0) {
            if h.escape.key(key, down) {
                h.done = true;
                h.say("escape".into());
            } else {
                h.say(format!("k {key} {}", u8::from(down)));
            }
        }
        true
    })
}

unsafe extern "system" fn mouse(code: i32, w: WPARAM, l: LPARAM) -> LRESULT {
    hook(code, w, l, |h| {
        let e = &*(l as *const MSLLHOOKSTRUCT);
        if !h.real(e.flags & LLMHF_INJECTED != 0, e.dwExtraInfo) {
            return false;
        }
        let high = (e.mouseData >> 16) as u16;
        let line = match w as u32 {
            WM_MOUSEMOVE => {
                let mut now = POINT { x: 0, y: 0 };
                GetCursorPos(&mut now);
                format!("d {} {}", e.pt.x - now.x, e.pt.y - now.y)
            }
            WM_LBUTTONDOWN => "b 0 1".into(),
            WM_LBUTTONUP => "b 0 0".into(),
            WM_MBUTTONDOWN => "b 1 1".into(),
            WM_MBUTTONUP => "b 1 0".into(),
            WM_RBUTTONDOWN => "b 2 1".into(),
            WM_RBUTTONUP => "b 2 0".into(),
            WM_XBUTTONDOWN => format!("b {} 1", 2 + high.clamp(1, 2)),
            WM_XBUTTONUP => format!("b {} 0", 2 + high.clamp(1, 2)),
            WM_MOUSEWHEEL => format!("w 0 {}", -i32::from(high as i16)),
            WM_MOUSEHWHEEL => format!("w {} 0", high as i16),
            _ => return true,
        };
        h.say(line);
        true
    })
}

pub fn run(with_mouse: bool) -> Result<()> {
    exit_with_app();
    let (out, lines) = channel::<String>();
    std::thread::spawn(move || {
        for line in lines {
            println!("{line}");
            if line == "escape" {
                std::process::exit(0);
            }
        }
    });
    unsafe {
        SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        // Windows must see held keys go up first, or it would think they stay down.
        let first = if with_mouse { 1 } else { 8 };
        while (first..255).any(|k| GetAsyncKeyState(k) < 0) {
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        let test = std::env::var_os("SWAPSEAT_TEST_GRAB").is_some();
        HOOKS.with(|h| *h.borrow_mut() = Some(Hooks { out: out.clone(), escape: Escape::default(), test, done: false }));
        let module = GetModuleHandleW(std::ptr::null());
        if SetWindowsHookExW(WH_KEYBOARD_LL, Some(keyboard), module, 0).is_null()
            || (with_mouse && SetWindowsHookExW(WH_MOUSE_LL, Some(mouse), module, 0).is_null())
        {
            return Err("Windows did not allow taking over the keyboard and mouse.".into());
        }
        out.send("ready".into())?;
        let mut msg: MSG = std::mem::zeroed();
        while GetMessageW(&mut msg, null_mut(), 0, 0) > 0 {}
    }
    Ok(())
}
