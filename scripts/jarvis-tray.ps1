# JARVIS on the Windows taskbar: a ring in the notification area (bright while the eye is shown) and Ctrl+Shift+Alt+J to
# show or hide the eye of JARVIS over the screen, which listens and transcribes with Whisper. The code is in
# jarvis-tray.cs and jarvis-voice.cs; started hidden by jarvis-tray.vbs.
$ErrorActionPreference = 'Stop'

# A single copy at a time
$created = $false
$mutex = New-Object System.Threading.Mutex($true, 'Local\MyDashboard-JarvisTray', [ref]$created)
if (-not $created) { exit }

$assemblies = 'PresentationFramework', 'PresentationCore', 'WindowsBase', 'System.Xaml', 'System.Windows.Forms', 'System.Drawing'
$assemblies | ForEach-Object { Add-Type -AssemblyName $_ }

# Both files compiled as one source, read as UTF-8 (jarvis-voice.cs keeps its "using" lines inside its namespace)
$source = ('jarvis-tray.cs', 'jarvis-voice.cs', 'jarvis-answer.cs' | ForEach-Object { Get-Content -Raw -Encoding UTF8 (Join-Path $PSScriptRoot $_) }) -join "`n"
Add-Type -TypeDefinition $source -ReferencedAssemblies ($assemblies + 'System.Core', 'System')

# Journal of every action of JARVIS, next to the dashboard's other logs
[Jarvis.JarvisLog]::Path = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\logs\jarvis.log'))

try { [JarvisTray]::Run() }
catch { [Jarvis.JarvisLog]::Write('ERREUR', "JARVIS stoppe par une erreur : $($_.Exception.Message)"); throw }
finally { $mutex.ReleaseMutex() }
