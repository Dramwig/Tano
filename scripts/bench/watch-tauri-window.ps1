# SPDX-License-Identifier: Apache-2.0
# Observe HWND creation while the window is still hidden.
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class TauriWindowObserver {
    delegate void Callback(IntPtr hook, uint evt, IntPtr hwnd, int obj, int child, uint thread, uint time);
    [DllImport("user32.dll")] static extern IntPtr SetWinEventHook(uint first, uint last, IntPtr module,
        Callback callback, uint pid, uint thread, uint flags);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)]
    static extern int GetClassName(IntPtr hwnd, StringBuilder text, int length);
    [DllImport("user32.dll")] static extern int GetMessage(IntPtr msg, IntPtr window, uint min, uint max);

    static void Created(IntPtr hook, uint evt, IntPtr hwnd, int obj, int child, uint thread, uint time) {
        if (obj != 0 || child != 0) return;
        var name = new StringBuilder(128);
        GetClassName(hwnd, name, name.Capacity);
        if (name.ToString() != "Tauri Window") return;
        uint pid;
        GetWindowThreadProcessId(hwnd, out pid);
        long now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        uint delay = unchecked((uint)Environment.TickCount - time);
        Console.WriteLine("{0} {1}", pid, now - delay);
    }

    public static void Run() {
        Callback callback = Created;
        // EVENT_OBJECT_CREATE, WINEVENT_OUTOFCONTEXT
        if (SetWinEventHook(0x8000, 0x8000, IntPtr.Zero, callback, 0, 0, 0) == IntPtr.Zero)
            throw new InvalidOperationException("Cannot monitor window creation");
        Console.WriteLine("ready");
        var msg = Marshal.AllocHGlobal(64);
        while (GetMessage(msg, IntPtr.Zero, 0, 0) > 0) {}
        GC.KeepAlive(callback);
    }
}
'@
[TauriWindowObserver]::Run()
