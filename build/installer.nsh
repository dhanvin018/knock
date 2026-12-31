; Runs before the files are deleted. Without this, every Claude Code session would keep
; calling a program that is gone. Updates run the uninstaller too, and must stay connected.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    nsExec::Exec '"$INSTDIR\resources\node.exe" "$INSTDIR\resources\app\scripts\install-hook.js" --all --remove'
    Pop $0
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Knock"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "Knock"
  ${endIf}
!macroend
