//! Reads input commands on stdin and performs them on this computer.
//!
//!   m X Y      move pointer; X and Y are 0..=65535 across the shared screen
//!   b N 0|1    mouse button up/down (0 left, 1 middle, 2 right, 3 back, 4 forward)
//!   w DX DY    scroll; 120 is one wheel notch, positive is right/down
//!   k CODE 0|1 key up/down, as a Linux evdev key code
//!   r          release everything that is held
//!
//! With `--grab all` it does the reverse: it takes this computer's own keyboard and
//! mouse away from the system and prints what is done with them in the same form,
//! except that movement is `d DX DY` in pixels. `--grab keys` takes only the keyboard.
//! Ctrl+Alt+Shift+Esc gives everything back and prints "escape".
//!
//! Prints "ready" once it can act. Releases everything when stdin closes.

use std::collections::BTreeSet;
use std::io::BufRead;

#[cfg(target_os = "linux")]
#[path = "evdev.rs"]
mod grab;
#[cfg(target_os = "linux")]
#[path = "wayland.rs"]
mod platform;
#[cfg(windows)]
#[path = "hooks.rs"]
mod grab;
#[cfg(windows)]
#[path = "windows.rs"]
mod platform;

/// Notices Ctrl+Alt+Shift+Esc in a stream of Linux key codes.
#[derive(Default)]
pub struct Escape {
    held: BTreeSet<u32>,
}

impl Escape {
    pub fn key(&mut self, code: u32, down: bool) -> bool {
        if !down {
            self.held.remove(&code);
            return false;
        }
        self.held.insert(code);
        let any = |a, b| self.held.contains(&a) || self.held.contains(&b);
        code == 1 && any(29, 97) && any(56, 100) && any(42, 54)
    }
}

/// Ends the program when the app closes our input or goes away.
pub fn exit_with_app() {
    std::thread::spawn(|| {
        let _ = std::io::copy(&mut std::io::stdin(), &mut std::io::sink());
        std::process::exit(0);
    });
}

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

pub trait Backend {
    fn motion(&mut self, x: u32, y: u32) -> Result<()>;
    fn button(&mut self, button: u32, down: bool) -> Result<()>;
    fn wheel(&mut self, dx: i32, dy: i32) -> Result<()>;
    /// `repeat` is set when the key was already down.
    fn key(&mut self, code: u32, down: bool, repeat: bool) -> Result<()>;
}

#[derive(Debug, PartialEq)]
enum Command {
    Move(u32, u32),
    Button(u32, bool),
    Wheel(i32, i32),
    Key(u32, bool),
    Release,
}

fn parse(line: &str) -> Option<Command> {
    let mut parts = line.split_ascii_whitespace();
    let kind = parts.next()?;
    let nums = parts.map(|p| p.parse::<i32>().ok()).collect::<Option<Vec<_>>>()?;
    let bit = |n: i32| match n {
        0 => Some(false),
        1 => Some(true),
        _ => None,
    };
    match (kind, nums.as_slice()) {
        ("m", &[x, y]) => Some(Command::Move(x.clamp(0, 65535) as u32, y.clamp(0, 65535) as u32)),
        ("b", &[n @ 0..=4, d]) => Some(Command::Button(n as u32, bit(d)?)),
        ("w", &[x, y]) => Some(Command::Wheel(x.clamp(-1200, 1200), y.clamp(-1200, 1200))),
        ("k", &[c @ 1..=247, d]) => Some(Command::Key(c as u32, bit(d)?)),
        ("r", &[]) => Some(Command::Release),
        _ => None,
    }
}

fn release_all(b: &mut impl Backend, keys: &mut BTreeSet<u32>, buttons: &mut BTreeSet<u32>) -> Result<()> {
    for k in std::mem::take(keys) {
        b.key(k, false, false)?;
    }
    for n in std::mem::take(buttons) {
        b.button(n, false)?;
    }
    Ok(())
}

fn run() -> Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.first().map(String::as_str) == Some("--list") {
        return platform::list();
    }
    match args.iter().map(String::as_str).collect::<Vec<_>>().as_slice() {
        ["--can-grab"] => return grab::check(),
        ["--grab", "all"] => return grab::run(true),
        ["--grab", "keys"] => return grab::run(false),
        _ => {}
    }
    #[cfg(target_os = "linux")]
    if let [flag, output] = args.as_slice() {
        if flag == "--poke" {
            return platform::poke(output);
        }
    }
    let mut backend = platform::open(&args)?;
    println!("ready");

    let (mut keys, mut buttons) = (BTreeSet::new(), BTreeSet::new());
    for line in std::io::stdin().lock().lines() {
        let Ok(line) = line else { break };
        match parse(&line) {
            Some(Command::Move(x, y)) => backend.motion(x, y)?,
            Some(Command::Button(n, down)) => {
                let changed = if down { buttons.insert(n) } else { buttons.remove(&n) };
                if changed {
                    backend.button(n, down)?;
                }
            }
            Some(Command::Wheel(x, y)) => backend.wheel(x, y)?,
            Some(Command::Key(c, true)) => {
                let repeat = !keys.insert(c);
                backend.key(c, true, repeat)?;
            }
            Some(Command::Key(c, false)) => {
                if keys.remove(&c) {
                    backend.key(c, false, false)?;
                }
            }
            Some(Command::Release) => release_all(&mut backend, &mut keys, &mut buttons)?,
            None => eprintln!("ignored a malformed command"),
        }
    }
    release_all(&mut backend, &mut keys, &mut buttons)
}

fn main() {
    if let Err(e) = run() {
        eprintln!("{e}");
        std::process::exit(1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn escape_needs_all_four_keys() {
        let mut e = Escape::default();
        assert!(!e.key(1, true));
        e.key(1, false);
        assert!(![29, 56, 54].map(|k| e.key(k, true)).contains(&true));
        assert!(e.key(1, true));
        e.key(29, false);
        assert!(!e.key(1, true));
    }

    #[test]
    fn parses_and_rejects() {
        assert_eq!(parse("m 70000 -5"), Some(Command::Move(65535, 0)));
        assert_eq!(parse("k 30 1"), Some(Command::Key(30, true)));
        assert_eq!(parse("r"), Some(Command::Release));
        for bad in ["", "k 0 1", "k 9999 1", "b 5 1", "b 0 2", "m 1", "x 1 2", "m a b"] {
            assert_eq!(parse(bad), None, "{bad:?}");
        }
    }
}
