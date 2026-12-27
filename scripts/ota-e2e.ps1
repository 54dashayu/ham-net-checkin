$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true') { throw 'Disposable runner only' }
$old = (Get-ChildItem baseline/*.exe).FullName
if ((Get-FileHash $old).Hash -ne 'c877300d998673188f49fbbf8c7313dfa228d92089290a0b5eaa9e847747bf65') { throw 'Wrong baseline' }
$p = Start-Process $old -ArgumentList '/S' -PassThru -Wait
if ($p.ExitCode) { throw 'Installation failed' }
$app = Get-ChildItem $env:LOCALAPPDATA -Filter ham-checkin-webview.exe -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1
if (!$app.VersionInfo.ProductVersion.StartsWith('1.4.3')) { throw 'Wrong installed version' }
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = '--remote-debugging-port=9228'
$startInfo = [System.Diagnostics.ProcessStartInfo]::new($app.FullName)
$startInfo.UseShellExecute = $false
$startInfo.Environment['WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS'] = '--remote-debugging-port=9228'
$proc = [System.Diagnostics.Process]::Start($startInfo)
Start-Sleep 8
Get-Process ham-checkin-webview,msedgewebview2 -ErrorAction SilentlyContinue | Select-Object Name,Id,MainWindowTitle
try {
  Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe'" | ForEach-Object {
    Write-Host "WebView args" ([regex]::Matches($_.CommandLine,'--remote-debugging-[^ ]+|--user-data-dir="[^"]+"|--webview-exe-name=[^ ]+').Value -join ' ')
  }
  Get-NetTCPConnection -State Listen | Where-Object LocalPort -eq 9228 | Select-Object LocalAddress,LocalPort
  node scripts/ota-e2e.mjs before
  if ($LASTEXITCODE) { throw 'Baseline UI test failed' }
  if (!$proc.WaitForExit(180000)) { throw 'Updater did not exit' }
  for ($i=0; $i -lt 90; $i++) {
    $next = Get-Process ham-checkin-webview -ErrorAction SilentlyContinue | Where-Object { $_.Id -ne $proc.Id -and $_.Path -eq $app.FullName }
    if ($next) { break }
    Start-Sleep 1
  }
  if (!$next -or !$next.FileVersionInfo.ProductVersion.StartsWith('1.4.4')) { throw 'Missing automatic restart or wrong version' }
  Write-Host "Auto-restarted $($proc.Id) -> $($next.Id) $($next.FileVersionInfo.ProductVersion)"
  Start-Sleep 8
  node scripts/ota-e2e.mjs after
  if ($LASTEXITCODE) { throw 'New version UI test failed' }
} finally {
  Get-Process ham-checkin-webview,msedgewebview2 -ErrorAction SilentlyContinue | Select-Object Name,Id,MainWindowTitle
}
