# Prints the taskbar, Widgets button and other button rectangles as JSON, in physical pixels.
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
Add-Type 'using System.Runtime.InteropServices; public class Dpi { [DllImport("user32.dll")] public static extern bool SetProcessDPIAware(); }'
[void][Dpi]::SetProcessDPIAware()

function ConvertTo-Bounds($element) {
  $r = $element.Current.BoundingRectangle
  if ($r.IsEmpty) { return $null }
  @{ x = $r.X; y = $r.Y; width = $r.Width; height = $r.Height }
}
$automation = [System.Windows.Automation.AutomationElement]
$byClass = New-Object System.Windows.Automation.PropertyCondition($automation::ClassNameProperty, 'Shell_TrayWnd')
$bar = $automation::RootElement.FindFirst('Children', $byClass)
if ($null -eq $bar) { 'null'; exit }

$byButton = New-Object System.Windows.Automation.PropertyCondition($automation::ControlTypeProperty, [System.Windows.Automation.ControlType]::Button)
$widgets = $null
$buttons = @()
foreach ($button in $bar.FindAll('Descendants', $byButton)) {
  $bounds = ConvertTo-Bounds $button
  if ($null -eq $bounds) { continue }
  if ($button.Current.AutomationId -eq 'WidgetsButton') { $widgets = $bounds } else { $buttons += $bounds }
}
@{ bar = (ConvertTo-Bounds $bar); widgets = $widgets; buttons = $buttons } | ConvertTo-Json -Depth 4 -Compress
