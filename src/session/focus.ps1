# Brings the window that hosts a Claude Code session to the front.
# Prints "focused", or "none" when no open window belongs to the session.
param([int]$ProcessId, [string]$Name, [string]$Folder)
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
Add-Type @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public class Window {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr window);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr window, int command);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr window);
  [DllImport("user32.dll")] public static extern void keybd_event(byte key, byte scan, uint flags, UIntPtr extra);
  [DllImport("kernel32.dll")] static extern bool FreeConsole();
  [DllImport("kernel32.dll")] static extern bool AttachConsole(int process);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern int GetConsoleTitle(StringBuilder title, int size);
  // The title a terminal shows for the tab this process runs in.
  public static string ConsoleTitle(int process) {
    var title = new StringBuilder(1024);
    FreeConsole();
    if (process > 0 && AttachConsole(process)) { GetConsoleTitle(title, title.Capacity); FreeConsole(); }
    return title.ToString();
  }
}
'@
$automation = [System.Windows.Automation.AutomationElement]
$children = [System.Windows.Automation.TreeScope]::Children
$descendants = [System.Windows.Automation.TreeScope]::Descendants
$isTab = New-Object System.Windows.Automation.PropertyCondition($automation::ControlTypeProperty, [System.Windows.Automation.ControlType]::TabItem)

function Get-AppWindow([int]$Owner) {
  $owned = New-Object System.Windows.Automation.PropertyCondition($automation::ProcessIdProperty, $Owner)
  @($automation::RootElement.FindAll($children, $owned) | Where-Object { $_.Current.Name -and $_.Current.NativeWindowHandle })
}
# Claude Code starts its title with a status symbol that keeps changing.
function Remove-Status([string]$Title) { ($Title -replace '^[^\p{L}\p{N}]+', '').Trim() }
$titles = @((Remove-Status ([Window]::ConsoleTitle($ProcessId))), $Name) | Where-Object { $_ }

function Find-Tab($Window) {
  $tabs = @($Window.FindAll($descendants, $isTab))
  foreach ($title in $titles) {
    $match = $tabs | Where-Object { (Remove-Status $_.Current.Name) -eq $title } | Select-Object -First 1
    if ($match) { return $match }
  }
}
function Show-Window($Window, $Tab) {
  if ($Tab) { $Tab.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern).Select() }
  $handle = [IntPtr]$Window.Current.NativeWindowHandle
  if ([Window]::IsIconic($handle)) { [void][Window]::ShowWindow($handle, 9) }
  # Windows only lets a program change the active window right after input, so tap an unused key.
  [Window]::keybd_event(0xE8, 0, 0, [UIntPtr]::Zero)
  [Window]::keybd_event(0xE8, 0, 2, [UIntPtr]::Zero)
  [void][Window]::SetForegroundWindow($handle)
  Start-Sleep -Milliseconds 150
  if ([Window]::GetForegroundWindow() -eq $handle) { 'focused' } else { 'blocked' }
}

# 1. The terminal, editor or app that the session's process runs inside.
$processes = @{}
Get-CimInstance Win32_Process | ForEach-Object { $processes[[int]$_.ProcessId] = $_ }
$current = $processes[$ProcessId]
for ($depth = 0; $current -and $depth -lt 12; $depth++) {
  if ($current.Name -in 'explorer.exe', 'sihost.exe', 'svchost.exe') { break }
  $windows = Get-AppWindow $current.ProcessId
  if ($windows) {
    foreach ($window in $windows) {
      $tab = Find-Tab $window
      if ($tab) { Show-Window $window $tab; exit }
    }
    # Editors have one window per folder, named in the title.
    $named = $windows | Where-Object { $Folder -and $_.Current.Name.Contains($Folder) } | Select-Object -First 1
    Show-Window $(if ($named) { $named } else { $windows[0] }) $null
    exit
  }
  $parent = $processes[[int]$current.ParentProcessId]
  # Windows reuses process ids, so a "parent" that started later is a stranger.
  if ($parent -and $parent.CreationDate -gt $current.CreationDate) { break }
  $current = $parent
}

# 2. A background session has no window of its own, but may be open in a terminal tab.
foreach ($terminal in Get-Process WindowsTerminal -ErrorAction SilentlyContinue) {
  foreach ($window in Get-AppWindow $terminal.Id) {
    $tab = Find-Tab $window
    if ($tab) { Show-Window $window $tab; exit }
  }
}
'none'
