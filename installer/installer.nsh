; Normalise a stale per-user install path left by an older installer.
;
; electron-builder derives the install folder name differently per mode:
;   one-click  -> sanitised package name  ("arc-osc-client")
;   assisted   -> product file name       ("ARC-OSC Client")
; multiUser.nsh reads the previous InstallLocation from the registry and
; reuses it verbatim, then assistedInstaller.nsh appends APP_FILENAME when
; that name is absent from the path. Switching a user from a one-click build
; to this assisted build therefore produced:
;   %LOCALAPPDATA%\Programs\arc-osc-client\ARC-OSC Client
; — an empty wrapper folder around the real install.
;
; customInit runs after initMultiUser (which sets $INSTDIR from the registry)
; and before the directory page, so collapsing the legacy wrapper here gives
; the user a correct default and keeps upgrades in one place.
!macro customInit
  ; Only act on the exact legacy shape: ...\Programs\arc-osc-client\ARC-OSC Client
  ${If} $INSTDIR == "$LocalAppData\Programs\arc-osc-client\${APP_FILENAME}"
    StrCpy $INSTDIR "$LocalAppData\Programs\${APP_FILENAME}"
  ${EndIf}
!macroend

; Skip the "install for all users / just me" page.
;
; The build is per-user (`perMachine: false`), so that page only ever offered
; one real choice and then continued — a static prompt that looked like a
; decision but was not. `setInstallModePerUser` followed by `Abort` selects the
; mode and cancels the page, so the wizard goes straight to the directory page.
;
; An existing per-machine install must be upgraded in place, not abandoned.
; `initMultiUser` already picked per-machine for it, but forcing per-user here
; would install a second copy under %LOCALAPPDATA% and leave the HKLM uninstall
; entry behind — two entries in Apps & Features for one app. Setting
; `$isForceMachineInstall` hands the decision to the elevation block below,
; which elevates and calls `setInstallModePerAllUsers`. That also makes
; installSection.nsh run `uninstallOldVersion HKEY_CURRENT_USER`, so a machine
; that already has both halves of a split install is collapsed back to one.
;
; This is safe for existing installs: an upgrade reuses the path recorded in
; the registry via multiUser.nsh before this macro runs, and `customInit` above
; still collapses the legacy one-click wrapper folder.
!macro customInstallMode
  ${if} $hasPerMachineInstallation == "1"
    StrCpy $isForceMachineInstall "1"
  ${else}
    !insertmacro setInstallModePerUser
    Abort
  ${endif}
!macroend

; Start the client automatically instead of asking.
;
; electron-builder's default finish page renders a "Run ARC-OSC Client" checkbox
; that the user has to tick. After an update that is pure friction: they already
; clicked "Download and install", the install has finished, and the only thing
; left is the app they were using a moment ago. This replaces the finish page
; with one that launches on leave, so the flow is install -> app, no prompt.
;
; Defining customFinishPage suppresses electron-builder's own StartApp function
; and its MUI_FINISHPAGE_RUN checkbox, so both are recreated here. The launch
; itself still goes through StdUtils.ExecShellAsUser so the app starts as the
; logged-in user rather than elevated — the installer may be running with
; elevation, and an elevated client cannot talk to the user's VRChat.
;
; The silent path (auto-update) never reaches this page; installSection.nsh
; launches the app itself when ${isForceRun} and ${Silent} are both set.
!macro customFinishPage
  Function StartApp
    ${if} ${isUpdated}
      StrCpy $1 "--updated"
    ${else}
      StrCpy $1 ""
    ${endif}
    ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "$1"
  FunctionEnd

  Function FinishPageLeave
    Call StartApp
  FunctionEnd

  !define MUI_PAGE_CUSTOMFUNCTION_LEAVE FinishPageLeave
  !insertmacro MUI_PAGE_FINISH
!macroend
