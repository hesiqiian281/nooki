"""Wait handles for exact Native PIDs registered on the private owned pipe only."""
import ctypes
from ctypes import wintypes as w


class OwnedExitWitness:
    def __init__(self, pid):
        if type(pid) is not int or not 1 <= pid <= 0xffffffff:
            raise ValueError('owned_pid_invalid')
        dll = ctypes.WinDLL('kernel32', use_last_error=True, winmode=0x800)
        self._open = dll.OpenProcess
        self._open.argtypes, self._open.restype = [w.DWORD, w.BOOL, w.DWORD], w.HANDLE
        self._wait = dll.WaitForSingleObject
        self._wait.argtypes, self._wait.restype = [w.HANDLE, w.DWORD], w.DWORD
        self._close = dll.CloseHandle
        self._close.argtypes, self._close.restype = [w.HANDLE], w.BOOL
        self._handle = self._open(0x100000, False, pid)
        if not self._handle:
            raise ValueError('owned_pid_unavailable')
        self.pid, self.exited = pid, False

    def poll(self):
        if self._handle:
            state = self._wait(self._handle, 0)
            if state == 0:
                self.exited = True
                if not self._close(self._handle):
                    raise ValueError('owned_pid_close_failed')
                self._handle = None
            elif state != 0x102:
                raise ValueError('owned_pid_wait_failed')
        return self.exited
