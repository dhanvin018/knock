# Clicks the real mouse at a physical screen position, then puts the cursor back.
# Prints what was under the cursor, to explain a click that went astray.
param([int]$X, [int]$Y)
Add-Type @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public class Mouse {
  [StructLayout(LayoutKind.Sequential)] public struct Point { public int X, Y; }
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out Point p);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point p);
  [DllImport("user32.dll")] static extern int GetClassName(IntPtr window, StringBuilder name, int size);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
  public static string Under() {
    Point p; GetCursorPos(out p);
    var window = WindowFromPoint(p);
    var name = new StringBuilder(200); GetClassName(window, name, 200);
    uint process; GetWindowThreadProcessId(window, out process);
    return "cursor " + p.X + "," + p.Y + " over " + name + " of process " + process;
  }
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint x, uint y, uint data, UIntPtr extra);
}
'@
[void][Mouse]::SetProcessDPIAware()
$before = New-Object Mouse+Point
[void][Mouse]::GetCursorPos([ref]$before)
[void][Mouse]::SetCursorPos($X, $Y)
Start-Sleep -Milliseconds 100
[Mouse]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero) # left down
$pressed = [Mouse]::Under()
Start-Sleep -Milliseconds 50
[Mouse]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero) # left up
"aimed at $X,$Y; pressed: $pressed; released: $([Mouse]::Under())"
Start-Sleep -Milliseconds 100
[void][Mouse]::SetCursorPos($before.X, $before.Y)
