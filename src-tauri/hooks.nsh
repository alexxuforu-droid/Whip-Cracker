; NSIS installer hooks for Whip Cracker (referenced via
; bundle.windows.nsis.installerHooks). Guarantees the desktop shortcut even if
; the user skips the optional checkbox in the installer wizard, and removes it
; again on uninstall. Isolated from every other product — own app name, own
; registry key, own uninstaller.
; References the installed exe by productName: "$INSTDIR\Whip Cracker.exe"

!macro NSIS_HOOK_POSTINSTALL
  CreateShortcut "$DESKTOP\Whip Cracker.lnk" "$INSTDIR\Whip Cracker.exe"
  WriteRegStr HKCU "Software\Whip Cracker" "Installed" "1"
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  Delete "$DESKTOP\Whip Cracker.lnk"
  DeleteRegKey HKCU "Software\Whip Cracker"
!macroend
