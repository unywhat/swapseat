#!/usr/bin/env python3
"""Checks on Linux that --grab really takes a keyboard and mouse from the system.

Makes a pretend keyboard and mouse, so it needs root. It takes over every real one
too while it runs: use a virtual machine.
"""
import fcntl, os, select, struct, subprocess, sys, time

EV_SYN, EV_KEY, EV_REL = 0, 1, 2
SET_EVBIT, SET_KEYBIT, SET_RELBIT = 0x40045564, 0x40045565, 0x40045566
DEV_SETUP, DEV_CREATE, GET_SYSNAME = 0x405C5503, 0x5501, 0x8040552C


def make(name, keys, rels=()):
    fd = os.open("/dev/uinput", os.O_RDWR | os.O_NONBLOCK)
    for ev in (EV_KEY, EV_REL) if rels else (EV_KEY,):
        fcntl.ioctl(fd, SET_EVBIT, ev)
    for k in keys:
        fcntl.ioctl(fd, SET_KEYBIT, k)
    for r in rels:
        fcntl.ioctl(fd, SET_RELBIT, r)
    fcntl.ioctl(fd, DEV_SETUP, struct.pack("HHHH80sI", 3, 1, 1, 1, name.encode(), 0))
    fcntl.ioctl(fd, DEV_CREATE)
    sysname = fcntl.ioctl(fd, GET_SYSNAME, b"\0" * 64).rstrip(b"\0").decode()
    base = f"/sys/devices/virtual/input/{sysname}"
    node = next(n for n in os.listdir(base) if n.startswith("event"))
    return fd, f"/dev/input/{node}"


def emit(fd, *events):
    for t, c, v in (*events, (EV_SYN, 0, 0)):
        os.write(fd, struct.pack("llHHi", 0, 0, t, c, v))
    time.sleep(0.02)


def tap(fd, code):
    emit(fd, (EV_KEY, code, 1))
    emit(fd, (EV_KEY, code, 0))


def readable(fd):
    return bool(select.select([fd], [], [], 0.3)[0])


helper = sys.argv[1]
kb, kb_node = make("test keyboard", range(1, 128))
mouse, _ = make("test mouse", (0x110, 0x111, 0x112), (0, 1, 8, 11))
time.sleep(2)  # udev labels the devices
system = os.open(kb_node, os.O_RDONLY | os.O_NONBLOCK)  # stands in for the desktop

tap(kb, 30)
assert readable(system), "the desktop sees keys before the grab"
os.read(system, 4096)

emit(kb, (EV_KEY, 28, 1))  # Enter is still held when the grab begins
p = subprocess.Popen([helper, "--grab", "all"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
time.sleep(0.5)
emit(kb, (EV_KEY, 28, 0))
assert p.stdout.readline() == "ready\n"
time.sleep(0.3)
seen = os.read(system, 4096)
assert struct.pack("HHi", EV_KEY, 28, 0) in seen, "the desktop sees Enter go up"

tap(kb, 125)
emit(mouse, (EV_REL, 0, 40), (EV_REL, 1, -20))
emit(mouse, (EV_KEY, 0x111, 1))
emit(mouse, (EV_KEY, 0x111, 0))
emit(mouse, (EV_REL, 8, -1), (EV_REL, 11, -120))
assert not readable(system), "the desktop sees nothing during the grab"
for k in (29, 56, 42, 1):
    emit(kb, (EV_KEY, k, 1))
lines = p.stdout.read().split("\n")
print(lines)
assert p.wait(5) == 0
for want in ("k 125 1", "k 125 0", "b 2 1", "b 2 0", "w 0 120", "escape"):
    assert want in lines, want
dx, dy = next(map(float, l.split()[1:]) for l in lines if l.startswith("d "))
assert dx > 0 > dy

for k in (29, 56, 42, 1):
    emit(kb, (EV_KEY, k, 0))
if readable(system):
    os.read(system, 4096)
tap(kb, 30)
assert readable(system), "the desktop has its keyboard back"

# The app going away must also give everything back.
p = subprocess.Popen([helper, "--grab", "all"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
assert p.stdout.readline() == "ready\n"
p.stdin.close()
assert p.wait(5) == 0
print("grab: all passed")
