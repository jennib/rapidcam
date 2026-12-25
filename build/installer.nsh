; Additions to electron-builder's Windows installer, which includes this file by its name.

; "Who should this application be installed for?" is asked again on every update. It was
; answered when RapidCAM was first installed, so an update (`--updated`, electron/updater.ts)
; keeps that answer. With both kinds of install on the PC it still asks: only the user knows
; which one they mean.
!macro customInstallMode
  !ifndef BUILD_UNINSTALLER
    ${if} ${isUpdated}
      ${if} $hasPerUserInstallation == "1"
      ${andIf} $hasPerMachineInstallation == "0"
        StrCpy $isForceCurrentInstall "1"
      ${elseIf} $hasPerUserInstallation == "0"
      ${andIf} $hasPerMachineInstallation == "1"
        StrCpy $isForceMachineInstall "1"
      ${endIf}
    ${endIf}
  !endif
!macroend
