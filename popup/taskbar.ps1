# Watches the taskbar and prints one JSON line whenever something changes, in physical pixels:
# the taskbar, Widgets button and other buttons, and whether a full-screen app is in front.
param([int]$ParentId)
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
Add-Type @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public class Desktop {
  [StructLayout(LayoutKind.Sequential)] public struct Rect { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out Rect rect);
  [DllImport("user32.dll")] static extern int GetClassName(IntPtr window, StringBuilder name, int size);
  [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);
  // Covers the whole main screen, which a maximised window does not, and isn't the desktop itself.
  public static bool FullScreen() {
    var window = GetForegroundWindow();
    Rect r;
    if (window == IntPtr.Zero || !GetWindowRect(window, out r)) return false;
    var name = new StringBuilder(200); GetClassName(window, name, 200);
    var shell = name.ToString();
    if (shell == "Progman" || shell == "WorkerW" || shell == "Shell_TrayWnd" || shell == "Windows.UI.Core.CoreWindow" || shell == "XamlExplorerHostIslandWindow") return false;
    return r.Left <= 0 && r.Top <= 0 && r.Right >= GetSystemMetrics(0) && r.Bottom >= GetSystemMetrics(1);
  }
}
'@
[void][Desktop]::SetProcessDPIAware()
$automation = [System.Windows.Automation.AutomationElement]
$byClass = New-Object System.Windows.Automation.PropertyCondition($automation::ClassNameProperty, 'Shell_TrayWnd')
$byButton = New-Object System.Windows.Automation.PropertyCondition($automation::ControlTypeProperty, [System.Windows.Automation.ControlType]::Button)

function ConvertTo-Bounds($element) {
  $r = $element.Current.BoundingRectangle
  if ($r.IsEmpty) { return $null }
  [ordered]@{ x = $r.X; y = $r.Y; width = $r.Width; height = $r.Height }
}
function Read-Taskbar {
  $bar = $automation::RootElement.FindFirst('Children', $byClass)
  if ($null -eq $bar) { return $null }
  $widgets = $null
  $buttons = @()
  foreach ($button in $bar.FindAll('Descendants', $byButton)) {
    $bounds = ConvertTo-Bounds $button
    if ($null -eq $bounds) { continue }
    if ($button.Current.AutomationId -eq 'WidgetsButton') { $widgets = $bounds } else { $buttons += $bounds }
  }
  [ordered]@{ bar = (ConvertTo-Bounds $bar); widgets = $widgets; buttons = $buttons }
}

$last = ''
$taskbar = $null
for ($tick = 0; Get-Process -Id $ParentId -ErrorAction SilentlyContinue; $tick++) {
  # Reading the buttons is the expensive part, so do it less often.
  if ($tick % 3 -eq 0) { try { $taskbar = Read-Taskbar } catch { } }
  $line = [ordered]@{ fullScreen = [Desktop]::FullScreen(); taskbar = $taskbar } | ConvertTo-Json -Depth 5 -Compress
  if ($line -ne $last) { [Console]::Out.WriteLine($line); [Console]::Out.Flush(); $last = $line }
  Start-Sleep -Milliseconds 1000
}
