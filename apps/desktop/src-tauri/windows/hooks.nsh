; NSIS installer hooks (included by Tauri's installer.nsi template).
;
; cad.config.toml is not a resource tracked by the installer: uninstallation (including the one run before
; an update) removes files one by one and therefore does not touch it. It is created only once, from the
; cad.config.default.toml template (which is replaced in every version).
;
; Explorer thumbnails of the .vpart / .vasm files: solidus_thumbnail.dll (apps/desktop/thumbnail-win), a COM
; server registered for the current user (installMode currentUser: HKCU\Software\Classes). Explorer may keep the
; DLL loaded (dllhost.exe): before an update or an uninstallation it is renamed, which Windows allows for a loaded
; DLL, and the renamed copy is deleted at the next installation. The installer is a 32-bit program: the registry is
; written in its 64-bit view (as Tauri's SetContext already does for an x64 build), otherwise Windows redirects
; HKCU\Software\Classes\CLSID to Wow6432Node, where the 64-bit Explorer does not look.

!define SOLIDUS_THUMB_CLSID "{2d4edcf3-9d60-4b39-930d-a0afb5d77707}"
!define SOLIDUS_THUMB_SHELLEX "ShellEx\{e357fccd-a995-4576-b01f-234630154e96}"

; File associations (bundle.fileAssociations of tauri.conf.json): Tauri's APP_ASSOCIATE writes .vpart → Solidus.Part
; (icon = the exe's, open = `cad-desktop.exe "%1"`) and keeps the previous class in a `Solidus.Part_backup` value,
; which APP_UNASSOCIATE puts back but never deletes. After an actual uninstallation, the extension key is left
; empty when nothing was associated before, and then removed.
!macro SOLIDUS_ASSOC_CLEAN EXT CLASS
  ReadRegStr $R0 HKCU "Software\Classes\.${EXT}" "${CLASS}_backup"
  ${If} $R0 == ""
    DeleteRegValue HKCU "Software\Classes\.${EXT}" ""
  ${EndIf}
  DeleteRegValue HKCU "Software\Classes\.${EXT}" "${CLASS}_backup"
  DeleteRegKey /ifempty HKCU "Software\Classes\.${EXT}\ShellEx"
  DeleteRegKey /ifempty HKCU "Software\Classes\.${EXT}"
!macroend

!macro SOLIDUS_THUMB_MOVE_ASIDE
  Delete "$INSTDIR\solidus_thumbnail.dll.old"
  ${If} ${FileExists} "$INSTDIR\solidus_thumbnail.dll"
    Delete "$INSTDIR\solidus_thumbnail.dll"
    ${If} ${FileExists} "$INSTDIR\solidus_thumbnail.dll"
      Rename "$INSTDIR\solidus_thumbnail.dll" "$INSTDIR\solidus_thumbnail.dll.old"
    ${EndIf}
  ${EndIf}
!macroend

; Native kernel (cad-kernel.exe, one process per window, apps/desktop/src-tauri/src/kernel.rs): the updater ends the
; application with process::exit, which kills nothing, and Tauri's "application running" check only looks at
; cad-desktop.exe. A kernel still computing (or not yet stopped) keeps its exe locked and the copy fails with
; "Error opening file for writing: cad-kernel.exe". The kernels left are stopped, then the installer waits (5 s at
; most) until the file can be replaced.
!macro SOLIDUS_KERNEL_STOP
  ${If} ${FileExists} "$INSTDIR\cad-kernel.exe"
    nsExec::Exec '"$SYSDIR\taskkill.exe" /F /IM cad-kernel.exe'
    Pop $R0
    StrCpy $R1 0
    ${Do}
      ClearErrors
      FileOpen $R0 "$INSTDIR\cad-kernel.exe" a
      ${IfNot} ${Errors}
        FileClose $R0
        ${Break}
      ${EndIf}
      IntOp $R1 $R1 + 1
      ${If} $R1 > 25
        ${Break}
      ${EndIf}
      Sleep 200
    ${Loop}
  ${EndIf}
!macroend

; Installation of a former product name. The name of the installed application is the productName of tauri.conf.json
; ("cadycam" since 2026.3.1, "cadycam 2026.3" for its first build, "Solidus" before), and Tauri derives from it the installation folder
; (%LOCALAPPDATA%\<name>), the uninstall key (Programs and Features) and the shortcuts: without this step, the former
; installation would stay beside the new one. Its own uninstaller is run silently and in place (_?=), as a real
; uninstallation (its shortcuts, associations and uninstall key go away) but without /DELETEAPPDATA: the data folders
; (identifier com.solidus-cad.solidus: settings, recent files, licenses) do not depend on the name and are kept. The
; settings file of the former folder (cad.config.toml) is copied first. The associations, the thumbnail handler and
; the cadycam:// scheme it removes are written again by this installer after this hook. If the uninstaller fails,
; the former installation is left as it was (both stay usable). Add the next former name here at each rename.
!macro CADYCAM_REMOVE_FORMER NAME
  !if "${NAME}" != "${PRODUCTNAME}"
    StrCpy $R6 ""
    ReadRegStr $R6 HKCU "Software\${MANUFACTURER}\${NAME}" ""
    ${If} $R6 == ""
      ; InstallLocation is written with quotes.
      ReadRegStr $R6 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${NAME}" "InstallLocation"
      StrCpy $R7 $R6 1
      ${If} $R7 == '"'
        StrCpy $R6 $R6 -1 1
      ${EndIf}
    ${EndIf}
    ${If} $R6 != ""
    ${AndIf} ${FileExists} "$R6\uninstall.exe"
      ${If} $R6 != $INSTDIR
      ${AndIf} ${FileExists} "$R6\cad.config.toml"
      ${AndIfNot} ${FileExists} "$INSTDIR\cad.config.toml"
        CopyFiles /SILENT "$R6\cad.config.toml" "$INSTDIR\cad.config.toml"
      ${EndIf}
      ClearErrors
      ExecWait '"$R6\uninstall.exe" /S _?=$R6' $R8
      ${IfNot} ${Errors}
      ${AndIf} $R8 = 0
        ; Run in place, the uninstaller cannot delete itself.
        Delete "$R6\uninstall.exe"
        DeleteRegKey HKCU "Software\${MANUFACTURER}\${NAME}"
        ${If} $R6 != $INSTDIR
          Delete "$R6\cad.config.toml"
          RMDir /REBOOTOK "$R6"
        ${EndIf}
      ${EndIf}
    ${EndIf}
  !endif
!macroend

!macro NSIS_HOOK_PREINSTALL
  !insertmacro CADYCAM_REMOVE_FORMER "Solidus"
  !insertmacro CADYCAM_REMOVE_FORMER "cadycam 2026.3"
  !insertmacro SOLIDUS_KERNEL_STOP
  !insertmacro SOLIDUS_THUMB_MOVE_ASIDE
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ${IfNot} ${FileExists} "$INSTDIR\cad.config.toml"
    CopyFiles /SILENT "$INSTDIR\cad.config.default.toml" "$INSTDIR\cad.config.toml"
  ${EndIf}
  ${If} ${FileExists} "$INSTDIR\solidus_thumbnail.dll"
    SetRegView 64
    WriteRegStr HKCU "Software\Classes\CLSID\${SOLIDUS_THUMB_CLSID}" "" "Solidus thumbnails"
    WriteRegStr HKCU "Software\Classes\CLSID\${SOLIDUS_THUMB_CLSID}\InprocServer32" "" "$INSTDIR\solidus_thumbnail.dll"
    WriteRegStr HKCU "Software\Classes\CLSID\${SOLIDUS_THUMB_CLSID}\InprocServer32" "ThreadingModel" "Apartment"
    WriteRegStr HKCU "Software\Classes\.vpart\${SOLIDUS_THUMB_SHELLEX}" "" "${SOLIDUS_THUMB_CLSID}"
    WriteRegStr HKCU "Software\Classes\.vasm\${SOLIDUS_THUMB_SHELLEX}" "" "${SOLIDUS_THUMB_CLSID}"
    SetRegView lastused
  ${EndIf}
  ; URL scheme cadycam:// ("Open in the desktop app" on the community models of the website): the link is passed
  ; on the command line, like a double-clicked document (files.rs documents_in → model_link).
  WriteRegStr HKCU "Software\Classes\cadycam" "" "URL:cadycam"
  WriteRegStr HKCU "Software\Classes\cadycam" "URL Protocol" ""
  WriteRegStr HKCU "Software\Classes\cadycam\DefaultIcon" "" '"$INSTDIR\${MAINBINARYNAME}.exe",0'
  WriteRegStr HKCU "Software\Classes\cadycam\shell\open\command" "" '"$INSTDIR\${MAINBINARYNAME}.exe" "%1"'
  ; Explorer reads the associations and the thumbnail handler again (SHCNE_ASSOCCHANGED).
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  !insertmacro SOLIDUS_KERNEL_STOP
  !insertmacro SOLIDUS_THUMB_MOVE_ASIDE
!macroend

; Actual uninstallation with "Delete the application data" checked: also removes the settings.
!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode <> 1
    SetRegView 64
    DeleteRegKey HKCU "Software\Classes\CLSID\${SOLIDUS_THUMB_CLSID}"
    DeleteRegKey HKCU "Software\Classes\.vpart\${SOLIDUS_THUMB_SHELLEX}"
    DeleteRegKey HKCU "Software\Classes\.vasm\${SOLIDUS_THUMB_SHELLEX}"
    DeleteRegKey HKCU "Software\Classes\cadycam"
    !insertmacro SOLIDUS_ASSOC_CLEAN "vpart" "Solidus.Part"
    !insertmacro SOLIDUS_ASSOC_CLEAN "vasm" "Solidus.Assembly"
    !insertmacro SOLIDUS_ASSOC_CLEAN "vdrw" "Solidus.Drawing"
    SetRegView lastused
    Delete /REBOOTOK "$INSTDIR\solidus_thumbnail.dll.old"
    System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
  ${EndIf}
  ${If} $DeleteAppDataCheckboxState = 1
  ${AndIf} $UpdateMode <> 1
    Delete "$INSTDIR\cad.config.toml"
    RMDir "$INSTDIR"
  ${EndIf}
!macroend
