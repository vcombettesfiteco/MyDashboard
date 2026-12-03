' Starts the JARVIS notification-area icon (jarvis-tray.ps1) without any console window.
' Started at logon by start-hidden.vbs; jarvis-tray.ps1 keeps a single copy running.
Option Explicit
Dim fso, shell, scriptDir
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
shell.Run "powershell.exe -NoProfile -STA -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & scriptDir & "\jarvis-tray.ps1""", 0, False
