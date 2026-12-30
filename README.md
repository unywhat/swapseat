# SwapSeat

See and use a friend's computer over the internet, or let them use yours. For Arch Linux and Windows.

## Install

Both people need it. Files are on the [latest release](https://github.com/unywhat/swapseat/releases/latest).

**Windows:** run `SwapSeat-Setup-….exe`, or `SwapSeat-Portable-….exe` to skip installing. The files are not signed, so Windows may show "Windows protected your PC"; choose **More info → Run anyway**.

**Arch Linux:** download the `.pkg.tar.zst` file, then

```sh
sudo pacman -U swapseat-*.pkg.tar.zst
```

## Use

1. Your friend opens SwapSeat and sends you their code.
2. You type it under **Go on a friend's computer** and press **Connect**.
3. Your friend picks **See and control** or **Only see**.

- **F11** switches fullscreen.
- **Visiting from Windows:** while the SwapSeat window is active, the Windows key, Alt+Tab and the like go to the other computer. Click another window, or press **Ctrl+Alt+Shift+Esc**, to get them back. Windows never gives up Ctrl+Alt+Del and Win+L.
- **Visiting from Arch:** your desktop keeps its own shortcuts, such as Super, except in TrueSwap.
- The person being visited can switch control off at any time, or press **Stop sharing**.

## TrueSwap

Swaps the two computers completely: your screen, keyboard and mouse become your friend's computer, and theirs become yours, at the same time. Type their code and press **TrueSwap**; they press **Swap computers**.

**Ctrl+Alt+Shift+Esc** on either side swaps back. Closing the connection does too.

It works on Windows 10 (2004) or newer and on Arch with Hyprland, in any combination.

- **Hyprland:** your workspaces move to a virtual monitor named `SWAPSEAT` for your friend, and come back afterwards. When asked which screen to share, pick `SWAPSEAT`. Only the workspaces of the monitor SwapSeat is on are swapped.
- **Hyprland:** SwapSeat has to read the keyboard and mouse directly. If it says it may not, run `sudo usermod -aG input $USER` and log out and in. This lets every program you run read your keyboard, so undo it with `sudo gpasswd -d $USER input` if you stop using TrueSwap.
- **Windows:** you also see your own mouse pointer move as your friend uses it.
- A keyboard or mouse plugged in during a swap keeps working on the computer it is plugged into (Hyprland).

## What works where

| Being visited on | Seeing | Mouse and keyboard |
| --- | --- | --- |
| Windows 10 and 11 | yes | yes, except in windows running as administrator |
| Arch with Hyprland or Sway | yes | yes |
| Arch with GNOME or KDE | should work, not tested | no |

You can visit from any of them. Sound, files and the clipboard are not shared.

On Arch, your desktop asks which screen to share. This needs its portal, for example `xdg-desktop-portal-hyprland`. With more than one monitor, pick the same one there as in SwapSeat, or the mouse will land in the wrong place.

## Safety

- Nobody gets in without someone at the computer pressing a button, every time.
- With control, a visitor can do anything you can. Only allow people you trust, and keep your code private.
- A new code is made each time SwapSeat opens. **New code** replaces it right away.
- The picture and the input go directly between the two computers, encrypted. To find each other, the apps swap a few small messages through two public MQTT servers (EMQX and HiveMQ). Those messages are encrypted with a key made from the code, so the servers cannot read or change them. They do see your IP address, as do the Google and Cloudflare STUN servers, and so does your friend.

## Connection problems

There is no relay server. If both networks are strict (some mobile, school and work networks), the two computers cannot reach each other and SwapSeat says so. Try another network, or put both computers on a VPN such as Tailscale.

`SWAPSEAT_SERVERS` sets other meeting servers, as a comma-separated list of `wss://` MQTT addresses. Both people need the same list.

## Build

Needs Node.js, Rust and, on Linux, libxkbcommon.

```sh
npm ci
npx install-electron
npm run native
npm start
```

`npm run dist` makes the packages. `npm test` runs the unit tests. `npm run e2e` runs two copies against each other; it moves the real mouse, so use a virtual machine. So do `npm run e2e:swap` and `test/grab.py`.
