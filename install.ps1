# Installs Arena 18 on Windows, or updates it if it is already here. In PowerShell:
#
#   irm https://arena18.app/install.ps1 | iex
#
# (that address hands on to this file: https://raw.githubusercontent.com/arena-18/arena18/main/install.ps1)
#
# It needs no administrator and puts everything in one folder, arena18 in your user folder ($env:ARENA18_DIR for
# another). If this computer has no Node.js 20.9 or later it gets its own copy from nodejs.org, checked, into that folder.
# "Arena 18" in the Start menu starts the app and opens it.
#
# Running it again updates the app and keeps your data (.data), your keys (.env.local) and your settings. The app was
# called Sinktrades until 19 Dec 2026: a copy installed then (the sinktrades folder) is found and updated where it is,
# and the SINKTRADES_ settings still work.

& {
  $ErrorActionPreference = "Stop"
  # The progress bar makes downloads many times slower in Windows PowerShell
  $ProgressPreference = "SilentlyContinue"
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

  $repo = "arena-18/arena18"
  $nodeLine = "latest-v24.x"
  # Whether a folder holds this app, under its name now or the one before
  function Test-App($folder) {
    $file = Join-Path $folder "package.json"
    return (Test-Path $file) -and (Select-String -Path $file -Pattern '"name": "(arena18|sinktrades-public)"' -Quiet)
  }
  function Get-Setting($name) {
    $new = [Environment]::GetEnvironmentVariable("ARENA18_$name")
    if ($new) { return $new }
    return [Environment]::GetEnvironmentVariable("SINKTRADES_$name")
  }
  $dir = Get-Setting "DIR"
  if (-not $dir) {
    $dir = Join-Path $HOME "arena18"
    $before = Join-Path $HOME "sinktrades"
    # Already here from before the app was renamed: that one is updated
    if ((-not (Test-Path $dir)) -and (Test-App $before) -and (-not (Test-Path (Join-Path $before ".git")))) { $dir = $before }
  }
  $source = Get-Setting "SOURCE"
  $ownNode = Get-Setting "OWN_NODE"
  $quiet = Get-Setting "QUIET"
  $tmp = $null

  function Test-Node($exe) {
    try { $v = (& $exe -p "process.versions.node" 2>$null).Split("."); return ([int]$v[0] -gt 20) -or (([int]$v[0] -eq 20) -and ([int]$v[1] -ge 9)) } catch { return $false }
  }
  # What is listening on a port, when it is this app from this folder
  function Get-Running {
    Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine.Contains((Join-Path $dir "node_modules\next\dist\bin\next")) }
  }
  function Invoke-Logged($exe, [string[]]$arguments) {
    # Native programs write notes to the error stream, which is not a failure: the exit code is
    $ErrorActionPreference = "Continue"
    & $exe @arguments 2>&1 | ForEach-Object { "$_" } | Out-File -FilePath $log -Append -Encoding utf8
    if ($LASTEXITCODE -ne 0) {
      Get-Content $log -Tail 25 | Write-Host
      throw "Setting up did not finish. The whole log is $log. Running this again often fixes a dropped download."
    }
  }

  try {
    $manifest = Join-Path $dir "package.json"
    $updating = $false
    if ((Test-Path $dir) -and (Get-ChildItem $dir -Force | Select-Object -First 1)) {
      if (-not (Test-App $dir)) {
        throw "There is already a folder at $dir with something else in it. Choose another: `$env:ARENA18_DIR = `"`$HOME\arena18-app`", then run this again."
      }
      if (Test-Path (Join-Path $dir ".git")) { throw "Arena 18 at $dir was installed with git. Update it there with: git pull; npm install; npm run build" }
      $updating = $true
    }
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
    $dir = (Resolve-Path $dir).Path
    $tmp = Join-Path $dir (".install." + [IO.Path]::GetRandomFileName())
    New-Item -ItemType Directory -Path $tmp | Out-Null
    $log = Join-Path $dir "install.log"
    Set-Content -Path $log -Value "Arena 18 install $(Get-Date -Format o)" -Encoding utf8

    Write-Host ""
    Write-Host $(if ($updating) { "Updating Arena 18 in $dir" } else { "Installing Arena 18 in $dir" })
    Write-Host "1 of 3  Getting the app"
    $zip = Join-Path $tmp "app.zip"
    if ($source) { Copy-Item $source $zip }
    else { Invoke-WebRequest -UseBasicParsing "https://codeload.github.com/$repo/zip/refs/heads/main" -OutFile $zip }
    Expand-Archive -Path $zip -DestinationPath (Join-Path $tmp "app")
    $new = Get-ChildItem (Join-Path $tmp "app") -Directory | Select-Object -First 1
    if (-not ($new -and (Select-String -Path (Join-Path $new.FullName "package.json") -Pattern '"name": "arena18"' -Quiet))) {
      throw "What came down is not Arena 18, so nothing was changed. Run this again."
    }

    $own = Join-Path $dir ".node"
    $found = Get-Command node.exe -ErrorAction SilentlyContinue | Select-Object -First 1
    if ((Test-Path "$own\node.exe") -and (Test-Node "$own\node.exe")) { $nodeDir = $own }
    elseif ((-not $ownNode) -and $found -and (Test-Node $found.Source) -and (Test-Path (Join-Path (Split-Path $found.Source) "npm.cmd"))) { $nodeDir = Split-Path $found.Source }
    else {
      Write-Host "        Getting Node.js, which it runs on"
      $arch = if (($env:PROCESSOR_ARCHITECTURE -eq "ARM64") -or ($env:PROCESSOR_ARCHITEW6432 -eq "ARM64")) { "arm64" } else { "x64" }
      $sums = (Invoke-WebRequest -UseBasicParsing "https://nodejs.org/dist/$nodeLine/SHASUMS256.txt").Content
      if ($sums -is [byte[]]) { $sums = [Text.Encoding]::UTF8.GetString($sums) }
      $line = $sums -split "`n" | Where-Object { $_ -match " node-v[0-9.]+-win-$arch\.zip\s*$" } | Select-Object -First 1
      if (-not $line) { throw "nodejs.org has no Node.js for this computer. Install it from https://nodejs.org, then run this again." }
      $sum, $file = $line.Trim() -split "\s+"
      $nodeZip = Join-Path $tmp "node.zip"
      Invoke-WebRequest -UseBasicParsing "https://nodejs.org/dist/$nodeLine/$file" -OutFile $nodeZip
      if ((Get-FileHash $nodeZip -Algorithm SHA256).Hash -ne $sum) { throw "The Node.js download does not match nodejs.org's checksum, so it was not used. Run this again." }
      Expand-Archive -Path $nodeZip -DestinationPath (Join-Path $tmp "node")
      if (Test-Path $own) { Remove-Item $own -Recurse -Force }
      Move-Item (Get-ChildItem (Join-Path $tmp "node") -Directory | Select-Object -First 1).FullName $own
      $nodeDir = $own
    }
    $env:Path = "$nodeDir;$env:Path"
    $env:NEXT_TELEMETRY_DISABLED = "1"

    # Windows will not replace files in use: the app is closed while it updates
    $running = @(Get-Running)
    if ($running.Count) {
      Write-Host "        Closing Arena 18 while it updates"
      $running | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
      Start-Sleep -Seconds 2
    }

    # The app's own folders are replaced whole; everything else in the folder (your data, your keys) is left alone
    foreach ($part in "src", "scripts", "tests", "licenses", "public", "site") {
      $old = Join-Path $dir $part
      if (Test-Path $old) { Remove-Item $old -Recurse -Force }
    }
    Get-ChildItem $new.FullName -Force | ForEach-Object { Copy-Item $_.FullName -Destination $dir -Recurse -Force }

    Write-Host "2 of 3  Setting it up (a few minutes the first time)"
    Push-Location $dir
    try {
      Invoke-Logged (Join-Path $nodeDir "npm.cmd") @("ci", "--no-audit", "--no-fund")
      Invoke-Logged (Join-Path $nodeDir "npm.cmd") @("run", "build")
    } finally { Pop-Location }

    Write-Host "3 of 3  Starting it"
    $port = 3000
    $portFile = Join-Path $dir ".port"
    if (Test-Path $portFile) { $port = [int](Get-Content $portFile -Raw).Trim() }
    else {
      $busy = @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty LocalPort)
      while (($busy -contains $port) -and ($port -lt 3020)) { $port++ }
      Set-Content -Path $portFile -Value $port -Encoding ascii
    }
    $starter = Join-Path $dir "scripts\windows\Arena18.cmd"
    $shell = New-Object -ComObject WScript.Shell
    $programs = [Environment]::GetFolderPath("Programs")
    # The shortcut it had under its old name, when that one starts this copy
    $oldLink = Join-Path $programs "Sinktrades.lnk"
    if ((Test-Path $oldLink) -and ($shell.CreateShortcut($oldLink).WorkingDirectory -eq $dir)) { Remove-Item $oldLink -Force }
    $link = $shell.CreateShortcut((Join-Path $programs "Arena 18.lnk"))
    $link.TargetPath = $starter
    $link.WorkingDirectory = $dir
    $link.IconLocation = Join-Path $dir "scripts\windows\Arena18.ico"
    $link.WindowStyle = 7
    $link.Description = "Start Arena 18 and open it in the browser"
    $link.Save()
    if (-not $quiet) { Start-Process -FilePath $starter -WorkingDirectory $dir -WindowStyle Minimized }

    Write-Host ""
    Write-Host "Arena 18 is ready: http://127.0.0.1:$port"
    Write-Host "Later, open `"Arena 18`" from the Start menu. It runs in a small window: closing that window stops the app."
  } catch {
    Write-Host ""
    Write-Host $_.Exception.Message -ForegroundColor Red
    # The check on GitHub needs to know; a person's window stays open
    if ($env:CI) { exit 1 }
  } finally {
    if ($tmp -and (Test-Path $tmp)) { Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue }
  }
}
