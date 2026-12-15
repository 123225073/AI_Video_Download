; Per-user discovery for agents, independent of the chosen install directory.
; Do not change PATH or register any protocol handler.
!define FENGSHA_CLI_KEY "Software\Fengsha\VideoDownloader"

!macro customInstall
  WriteRegStr HKCU "${FENGSHA_CLI_KEY}" "CliPath" "$INSTDIR\fengsha-cli.cmd"
!macroend

!macro customUnInstall
  Push $0
  ReadRegStr $0 HKCU "${FENGSHA_CLI_KEY}" "CliPath"
  StrCmp $0 "$INSTDIR\fengsha-cli.cmd" 0 +3
    DeleteRegValue HKCU "${FENGSHA_CLI_KEY}" "CliPath"
    DeleteRegKey /ifempty HKCU "${FENGSHA_CLI_KEY}"
  Pop $0
!macroend
