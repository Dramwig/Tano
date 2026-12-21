# SPDX-License-Identifier: Apache-2.0
# Watch only the disposable external file. A conflicting open breaks the
# level-one oplock. Close immediately so the opener can finish normally.
import ctypes as c
import sys
from threading import Event, Thread

api = c.WinDLL('kernel32', use_last_error=True)
api.CreateFileW.restype = api.CreateEventW.restype = c.c_void_p
path = sys.argv[1]
handle = c.c_void_p(api.CreateFileW(path, 0x80000000, 7, None, 3, 0x40000000, None))
event = c.c_void_p(api.CreateEventW(None, True, False, None))
if handle.value == c.c_void_p(-1).value or not event:
    raise c.WinError(c.get_last_error())


class Overlapped(c.Structure):
    _fields_ = [('internal', c.c_size_t), ('high', c.c_size_t),
                ('offset', c.c_uint64), ('event', c.c_void_p)]


done = Event()


def control():
    if sys.stdin.readline().strip() == 'control':
        done.set()
        with open(path, 'rb') as stream:
            if stream.read() == b'private fixture':
                print('verified', flush=True)


try:
    op = Overlapped(event=event.value)
    count = c.c_ulong()
    ok = api.DeviceIoControl(handle, 0x90000, None, 0, None, 0, c.byref(count), c.byref(op))
    if ok or c.get_last_error() != 997:
        raise c.WinError(c.get_last_error())
    print('armed', flush=True)
    thread = Thread(target=control, daemon=True)
    thread.start()
    if api.WaitForSingleObject(event, 120000) != 0:
        raise RuntimeError('oplock observation timeout')
    if not api.GetOverlappedResult(handle, c.byref(op), c.byref(count), False):
        raise c.WinError(c.get_last_error())
    if not done.is_set():
        raise RuntimeError('unexpected external file open')
finally:
    api.CloseHandle(handle)
    api.CloseHandle(event)
thread.join(5)
