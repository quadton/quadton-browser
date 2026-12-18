; Quadton Browser 4.0.0-alpha.1 per-user installer (unsigned).
; Built on Linux with makensis; no Mozilla installer or maintenance service.

Unicode true

!include "MUI2.nsh"
!include "FileFunc.nsh"
!include "LogicLib.nsh"

!ifndef PAYLOAD_DIR
  !define PAYLOAD_DIR "payload"
!endif
!ifndef OUTFILE
  !define OUTFILE "QuadtonBrowser-4.0.0-alpha.1-win64-setup.exe"
!endif
!ifndef ICON
  !define ICON "..\branding\quadton\installer.ico"
!endif

!define APP_NAME "Quadton Browser"
!define APP_VERSION "4.0.0-alpha.1"
!define APP_PUBLISHER "Quadton"
!define APP_EXE "firefox.exe"
!define APP_REG_KEY "Software\Quadton\QuadtonBrowser"
!define UNINST_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\QuadtonBrowser"

Name "${APP_NAME} ${APP_VERSION}"
OutFile "${OUTFILE}"
InstallDir "$LOCALAPPDATA\Programs\Quadton Browser"
InstallDirRegKey HKCU "${APP_REG_KEY}" "InstallDir"
RequestExecutionLevel user
SetCompressor /SOLID lzma

Icon "${ICON}"
UninstallIcon "${ICON}"
BrandingText "${APP_NAME} ${APP_VERSION} (unsigned alpha)"
ShowInstDetails show
ShowUninstDetails show

VIProductVersion "4.0.0.0"
VIAddVersionKey /LANG=1033 "ProductName" "${APP_NAME}"
VIAddVersionKey /LANG=1033 "ProductVersion" "${APP_VERSION}"
VIAddVersionKey /LANG=1033 "FileVersion" "4.0.0.0"
VIAddVersionKey /LANG=1033 "CompanyName" "${APP_PUBLISHER}"
VIAddVersionKey /LANG=1033 "FileDescription" "Quadton Browser installer"
VIAddVersionKey /LANG=1033 "LegalCopyright" "Quadton Browser is based on Firefox ESR. Firefox is a trademark of the Mozilla Foundation."

!define MUI_ABORTWARNING
!define MUI_ICON "${ICON}"
!define MUI_UNICON "${ICON}"

!define MUI_WELCOMEPAGE_TITLE "Install ${APP_NAME} ${APP_VERSION}"
!define MUI_WELCOMEPAGE_TEXT "This installs ${APP_NAME} for your Windows user only, with no administrator rights needed. The app installs into your local Programs folder (LocalAppData\Programs\Quadton Browser).$\r$\n$\r$\nThis is an unsigned alpha build. Windows SmartScreen may warn you.$\r$\n$\r$\nUninstalling removes the app, its shortcuts and its registration. Your browser profile is not removed.$\r$\n$\r$\nClick Next to continue."
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_COMPONENTS
!insertmacro MUI_PAGE_INSTFILES

!define MUI_FINISHPAGE_RUN "$INSTDIR\${APP_EXE}"
!define MUI_FINISHPAGE_RUN_TEXT "Start ${APP_NAME}"
!define MUI_FINISHPAGE_LINK "Quadton Browser on GitHub"
!define MUI_FINISHPAGE_LINK_LOCATION "https://github.com/quadton/quadton-browser"
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

!insertmacro MUI_LANGUAGE "English"

Section "${APP_NAME} (required)" SEC_MAIN
  SectionIn RO
  SetShellVarContext current
  SetOutPath "$INSTDIR"
  SetOverwrite on
  File /r "${PAYLOAD_DIR}/*"

  WriteUninstaller "$INSTDIR\uninstall.exe"

  ; Start Menu shortcut, per user.
  CreateDirectory "$SMPROGRAMS\Quadton Browser"
  CreateShortcut "$SMPROGRAMS\Quadton Browser\Quadton Browser.lnk" \
    "$INSTDIR\${APP_EXE}" "" "$INSTDIR\${APP_EXE}" 0 SW_SHOWNORMAL "" "Quadton Browser"

  ; Add/Remove Programs entry under HKCU.
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayName" "${APP_NAME} ${APP_VERSION}"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayVersion" "${APP_VERSION}"
  WriteRegStr HKCU "${UNINST_KEY}" "Publisher" "${APP_PUBLISHER}"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayIcon" "$INSTDIR\${APP_EXE}"
  WriteRegStr HKCU "${UNINST_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINST_KEY}" "UninstallString" '"$INSTDIR\uninstall.exe"'
  WriteRegStr HKCU "${UNINST_KEY}" "QuietUninstallString" '"$INSTDIR\uninstall.exe" /S'
  WriteRegStr HKCU "${UNINST_KEY}" "URLInfoAbout" "https://github.com/quadton/quadton-browser"
  WriteRegDWORD HKCU "${UNINST_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINST_KEY}" "NoRepair" 1

  ${GetSize} "$INSTDIR" "/S=0K" $0 $1 $2
  IntOp $0 $0 + 1
  ${If} $0 < 0x80000000
    WriteRegDWORD HKCU "${UNINST_KEY}" "EstimatedSize" $0
  ${EndIf}

  WriteRegStr HKCU "${APP_REG_KEY}" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "${APP_REG_KEY}" "Version" "${APP_VERSION}"
SectionEnd

Section "Desktop shortcut" SEC_DESKTOP
  SetShellVarContext current
  CreateShortcut "$DESKTOP\Quadton Browser.lnk" \
    "$INSTDIR\${APP_EXE}" "" "$INSTDIR\${APP_EXE}" 0 SW_SHOWNORMAL "" "Quadton Browser"
SectionEnd

!insertmacro MUI_FUNCTION_DESCRIPTION_BEGIN
  !insertmacro MUI_DESCRIPTION_TEXT ${SEC_MAIN} "The browser files, Start Menu shortcut and uninstaller."
  !insertmacro MUI_DESCRIPTION_TEXT ${SEC_DESKTOP} "Add a shortcut on the desktop."
!insertmacro MUI_FUNCTION_DESCRIPTION_END

Section "Uninstall"
  SetShellVarContext current
  Delete "$DESKTOP\Quadton Browser.lnk"
  Delete "$SMPROGRAMS\Quadton Browser\Quadton Browser.lnk"
  RMDir "$SMPROGRAMS\Quadton Browser"

  ; Remove any upstream helper files if they were present in the payload.
  RMDir /r "$INSTDIR\uninstall"

  ; Remove the installed browser. The browser profile in the user's AppData
  ; Roaming\Mozilla\Firefox folder is deliberately left untouched.
  RMDir /r "$INSTDIR"

  DeleteRegKey HKCU "${UNINST_KEY}"
  DeleteRegKey HKCU "${APP_REG_KEY}"
  DeleteRegKey /ifempty HKCU "Software\Quadton"
SectionEnd
