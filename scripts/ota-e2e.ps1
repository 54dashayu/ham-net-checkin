param([switch]$Overlay)
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true') { throw 'Disposable runner only' }
$old = (Get-ChildItem baseline/*.exe).FullName
if ((Get-FileHash $old).Hash -ne '62fa6e18cd07c392e34e71c761fdeed46bfa5c77dfc5dfe8b6972f7a70e566f9') { throw 'Wrong baseline' }
$p = Start-Process $old -ArgumentList '/S' -PassThru -Wait
if ($p.ExitCode) { throw 'Installation failed' }
$app = Get-ChildItem $env:LOCALAPPDATA -Filter ham-checkin-webview.exe -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1
if (!$app.VersionInfo.ProductVersion.StartsWith('1.4.4')) { throw 'Wrong installed version' }
node scripts/ota-e2e.mjs before
if ($LASTEXITCODE) { throw 'Seed failed' }
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
function Find-HamControl($name) {
  $condition = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::NameProperty,$name)
  for ($i=0; $i -lt 30; $i++) {
    $window = [System.Windows.Automation.AutomationElement]::FromHandle($script:proc.MainWindowHandle)
    $item = $window.FindFirst([System.Windows.Automation.TreeScope]::Descendants,$condition)
    if ($item) { return $item }
    Start-Sleep 1
  }
  $window.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition) | ForEach-Object { $_.Current.Name } | Select-Object -First 50 | Write-Host
  throw "Missing control $name"
}
function Invoke-HamControl($name) {
  $item = Find-HamControl $name
  $item.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
  Write-Host "Activated $name"
}
$proc = Start-Process $app.FullName -PassThru
Start-Sleep 7
$proc.Refresh()
$null=Find-HamControl 'VR2ABC'
$null=$proc.CloseMainWindow()
if (!$proc.WaitForExit(15000)) { throw 'Baseline still running' }
Start-Sleep 3
node scripts/ota-e2e.mjs baseline
if ($LASTEXITCODE) { throw 'Baseline snapshot failed' }
if ($Overlay) {
  $setup = (Get-ChildItem release/windows-win64/*.exe).FullName
  $installer = Start-Process $setup -ArgumentList '/S /UPDATE' -PassThru -Wait
  if ($installer.ExitCode) { throw 'Installer failed' }
  $next = Start-Process $app.FullName -PassThru
  $env:HAM_OVERLAY_TEST = '1'
} else {
$proc = Start-Process $app.FullName -PassThru
Start-Sleep 7
$proc.Refresh()
Invoke-HamControl '下载并安装'
Invoke-HamControl '确认下载并安装'
Write-Host 'Started native OTA'
if (!$proc.WaitForExit(180000)) { throw 'Updater did not exit' }
for ($i=0; $i -lt 90; $i++) {
  $next = Get-Process ham-checkin-webview -ErrorAction SilentlyContinue | Where-Object { $_.Id -ne $proc.Id -and $_.Path -eq $app.FullName }
  if ($next) { break }
  Start-Sleep 1
}
}
if (!$next -or !(Get-Item $next.Path).VersionInfo.ProductVersion.StartsWith('1.4.5')) { throw 'Missing automatic restart or wrong version' }
if (!$Overlay) { Write-Host "Auto-restarted $($proc.Id) -> $($next.Id) $((Get-Item $next.Path).VersionInfo.ProductVersion)" }
$proc=$next
Start-Sleep 8
$proc.Refresh()
$null=Find-HamControl 'VR2ABC'
Write-Host 'Record visible after OTA'
$null=$proc.CloseMainWindow()
if (!$proc.WaitForExit(15000)) { throw 'App still running' }
Start-Sleep 3
node scripts/ota-e2e.mjs after
if ($LASTEXITCODE) { throw 'Storage verification failed' }

node scripts/ota-e2e.mjs before
if ($LASTEXITCODE) { throw 'Refresh fixture failed' }
foreach ($n in 1,2) {
  $proc = Start-Process $app.FullName -PassThru
  Start-Sleep 6
  $proc.Refresh()
  $null=Find-HamControl 'VR2ABC'
  $null=$proc.CloseMainWindow()
  if (!$proc.WaitForExit(15000)) { throw 'Restart test still running' }
  Start-Sleep 3
  node scripts/ota-e2e.mjs refresh
  if ($LASTEXITCODE) { throw 'Refresh setting lost' }
}
