; Per-user discovery for agents, independent of the chosen install directory.
; Do not change PATH or register any protocol handler.
!define FENGSHA_CLI_KEY "Software\Fengsha\VideoDownloader"

; Never let an unattended upgrade interrupt a running downloader.
!macro customCheckAppRunning
  ${nsProcess::FindProcess} "${APP_EXECUTABLE_FILENAME}" $R0
  ${nsProcess::Unload}
  ${If} $R0 == 0
    MessageBox MB_OK|MB_ICONEXCLAMATION "请先保存工作并退出风沙全平台视频下载器，然后重新安装。" /SD IDOK
    SetErrorLevel 2
    Quit
  ${EndIf}
!macroend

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
