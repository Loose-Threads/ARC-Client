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
