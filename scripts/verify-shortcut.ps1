# Verifies the Whip Cracker desktop shortcut + exe launch, then cleans up.
$ErrorActionPreference = "Continue"

$lnk = Join-Path ([Environment]::GetFolderPath("Desktop")) "Whip Cracker.lnk"
if (-not $lnk -or -not (Test-Path $lnk)) {
    $lnk = "C:\Users\Admin\Desktop\Whip Cracker.lnk"
}

if (Test-Path $lnk) {
    $s = (New-Object -ComObject WScript.Shell).CreateShortcut($lnk)
    Write-Output "TARGET : $($s.TargetPath)"
    Write-Output "WORKDIR: $($s.WorkingDirectory)"
    Write-Output "EXISTS : $(Test-Path $s.TargetPath)"
} else {
    Write-Output "SHORTCUT MISSING: $lnk"
}

# Smoke test: launch, confirm alive, kill.
Start-Process "Z:\Roblox HACKER\NEW PROJECT\whip_widget\src-tauri\target\release\whip-cracker.exe"
Start-Sleep -Seconds 4
$p = Get-Process whip-cracker -ErrorAction SilentlyContinue
if ($p) {
    Write-Output "LAUNCH : ALIVE (pid $($p.Id))"
    Stop-Process -Name whip-cracker -Force -ErrorAction SilentlyContinue
    Write-Output "CLEANUP: stopped"
} else {
    Write-Output "LAUNCH : DIED"
}
