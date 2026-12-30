# Clicks the real mouse at a physical screen position, then puts the cursor back.
param([int]$X, [int]$Y)
Add-Type @'
using System;
using System.Runtime.InteropServices;
public class Mouse {
  [StructLayout(LayoutKind.Sequential)] public struct Point { public int X, Y; }
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out Point p);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint x, uint y, uint data, UIntPtr extra);
}
'@
[void][Mouse]::SetProcessDPIAware()
$before = New-Object Mouse+Point
[void][Mouse]::GetCursorPos([ref]$before)
[void][Mouse]::SetCursorPos($X, $Y)
Start-Sleep -Milliseconds 100
[Mouse]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero) # left down
Start-Sleep -Milliseconds 50
[Mouse]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero) # left up
Start-Sleep -Milliseconds 100
[void][Mouse]::SetCursorPos($before.X, $before.Y)
