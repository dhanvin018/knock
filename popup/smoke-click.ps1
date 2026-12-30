# Clicks the real mouse at a physical screen position, then puts the cursor back.
# Prints what was under the cursor, to explain a click that went astray.
param([int]$X, [int]$Y, [int]$Times = 1)
Add-Type @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public class Mouse {
  [StructLayout(LayoutKind.Sequential)] public struct Point { public int X, Y; }
  [StructLayout(LayoutKind.Sequential)] struct MouseInput { public int X, Y; public uint Data, Flags, Time; public IntPtr Extra; }
  [StructLayout(LayoutKind.Sequential)] struct Input { public uint Type; public MouseInput Mouse; }
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out Point p);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);
  [DllImport("user32.dll")] static extern uint SendInput(uint count, Input[] inputs, int size);
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point p);
  [DllImport("user32.dll")] static extern int GetClassName(IntPtr window, StringBuilder name, int size);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
  public static string Under(int x, int y) {
    var window = WindowFromPoint(new Point { X = x, Y = y });
    var name = new StringBuilder(200); GetClassName(window, name, 200);
    uint process; GetWindowThreadProcessId(window, out process);
    return name + " of process " + process;
  }
  // Move, press and release in one call: Windows lets no other mouse input in between,
  // so a hand on the mouse can't make the click miss.
  public static uint Click(int x, int y) {
    const uint Move = 1, Down = 2, Up = 4, Absolute = 0x8000;
    int ax = (int)((x * 65536L + 32768) / GetSystemMetrics(0)), ay = (int)((y * 65536L + 32768) / GetSystemMetrics(1));
    var inputs = new Input[3];
    uint[] flags = { Move, Down, Up };
    for (int i = 0; i < 3; i++) inputs[i] = new Input { Mouse = new MouseInput { X = ax, Y = ay, Flags = flags[i] | Absolute | Move } };
    return SendInput(3, inputs, Marshal.SizeOf(typeof(Input)));
  }
}
'@
[void][Mouse]::SetProcessDPIAware()
for ($i = 0; $i -lt $Times; $i++) {
  $before = New-Object Mouse+Point
  [void][Mouse]::GetCursorPos([ref]$before)
  $sent = [Mouse]::Click($X, $Y)
  "aimed at $X,$Y over $([Mouse]::Under($X, $Y)), sent $sent of 3"
  Start-Sleep -Milliseconds 50
  [void][Mouse]::SetCursorPos($before.X, $before.Y)
  if ($Times -gt 1) { Start-Sleep -Milliseconds 650 }
}
