' Starts the dashboard server without any console window (used at Windows logon) and keeps it running.
' Output goes to logs\server.log in the project folder (the previous run's log is kept as server.previous.log),
' and every restart done by this script is noted in logs\supervisor.log.
'
' Watch mode restarts the server when its source or .env changes, like "npm run start" does.
' Only server.js, src\, public\ and .env are watched: watching the whole folder would include logs\server.log,
' which the server itself writes, and restart it endlessly. For the same reason .env is loaded by server.js, not by
' node's --env-file option (in watch mode, it makes node watch the whole project folder).
'
' After a crash, node --watch does not exit: it waits for a file change. So this script stays in the
' background and checks every 30 seconds that the server answers on /health; after two failed checks in a row
' it stops the watcher and starts a fresh one.
Option Explicit

Const HEALTH_URL = "http://localhost:3100/health"
Const CHECK_MS = 30000
' Marker found only on the dashboard watcher's command line
Const WATCHER_MARK = "--watch-path=public"

Dim fso, shell, wmi, projectDir, logsDir, failures, jarvisStarted

Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
Set wmi = GetObject("winmgmts:\\.\root\cimv2")
projectDir = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))
logsDir = projectDir & "\logs"
If Not fso.FolderExists(logsDir) Then fso.CreateFolder(logsDir)
shell.CurrentDirectory = projectDir

' A single supervisor at a time: leave if another copy of this script is already running
If wmi.ExecQuery("SELECT ProcessId FROM Win32_Process WHERE Name = 'wscript.exe' AND CommandLine LIKE '%start-hidden.vbs%'").Count > 1 Then
  WScript.Quit
End If

Function ServerIsUp()
  Dim http
  ServerIsUp = False
  On Error Resume Next
  Set http = CreateObject("MSXML2.ServerXMLHTTP.6.0")
  http.setTimeouts 5000, 5000, 5000, 5000
  http.open "GET", HEALTH_URL, False
  http.send
  If Err.Number = 0 Then ServerIsUp = (http.status >= 200 And http.status < 300)
  On Error GoTo 0
End Function

Sub LogLine(text)
  Dim file
  Set file = fso.OpenTextFile(logsDir & "\supervisor.log", 8, True)
  file.WriteLine Now & "  " & text
  file.Close
End Sub

' Stops the dashboard watcher and the server it runs (killing a parent does not stop its children on Windows)
Sub StopServer()
  Dim watcher, child
  On Error Resume Next
  For Each watcher In wmi.ExecQuery("SELECT ProcessId FROM Win32_Process WHERE Name = 'node.exe' AND CommandLine LIKE '%" & WATCHER_MARK & "%'")
    For Each child In wmi.ExecQuery("SELECT ProcessId FROM Win32_Process WHERE ParentProcessId = " & watcher.ProcessId)
      child.Terminate
    Next
    watcher.Terminate
  Next
  On Error GoTo 0
End Sub

Sub StartServer()
  On Error Resume Next
  If fso.FileExists(logsDir & "\server.log") Then fso.CopyFile logsDir & "\server.log", logsDir & "\server.previous.log", True
  On Error GoTo 0
  shell.Run "cmd /c set NO_OPEN=1&& node --watch-path=server.js --watch-path=src --watch-path=public --watch-path=.env server.js > logs\server.log 2>&1", 0, False
End Sub

' No watcher running yet (e.g. at logon): start the server right away. A health check would first wait about
' 4 seconds for Windows to refuse the connection to the closed port (2 seconds for each of ::1 and 127.0.0.1).
If wmi.ExecQuery("SELECT ProcessId FROM Win32_Process WHERE Name = 'node.exe' AND CommandLine LIKE '%" & WATCHER_MARK & "%'").Count = 0 Then
  LogLine "Server not running: starting it"
  StartServer
  failures = 0
Else
  ' Starts with one failure counted, so that a watcher that does not answer is restarted at the first failed check
  failures = 1
End If
Do
  If ServerIsUp() Then
    failures = 0
  Else
    failures = failures + 1
    If failures >= 2 Then
      LogLine "Server not answering on /health: (re)starting it"
      StopServer
      StartServer
      failures = 0
    End If
  End If
  ' JARVIS icon in the notification area (it keeps a single copy running by itself), started once the server is
  ' launched: compiling its C# code at the same time would slow the server start down
  If Not jarvisStarted Then
    shell.Run "wscript.exe """ & projectDir & "\scripts\jarvis-tray.vbs""", 0, False
    jarvisStarted = True
  End If
  WScript.Sleep CHECK_MS
Loop
