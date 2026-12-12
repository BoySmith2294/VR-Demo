# Rebuild public/models/anatomy/skeleton.glb + skeleton.json from Z-Anatomy.
# Usage (from the app folder, Windows PowerShell):
#   powershell -ExecutionPolicy Bypass -File tools/anatomy/export-anatomy.ps1 [-Cache <dir>] [-Ratio 0.25] [-MinTris 120] [-Blender <blender.exe>]
# -Cache is a folder OUTSIDE the app for the download (default: %LOCALAPPDATA%\zanatomy-cache).
# Downloaded files are data only: we never run the .py files inside Z-Anatomy.zip, and Blender
# opens the .blend with --disable-autoexec so its embedded scripts stay off.
param(
  [string]$Cache = (Join-Path $env:LOCALAPPDATA 'zanatomy-cache'),
  [double]$Ratio = 0.25,
  [int]$MinTris = 120,
  [string]$Blender = 'C:\Program Files\Blender Foundation\Blender 4.5\blender.exe',
  [string]$Preview = ''
)
$ErrorActionPreference = 'Stop'
$Repo = 'https://raw.githubusercontent.com/Z-Anatomy/Models-of-human-anatomy/master'
$ZipUrl = 'https://github.com/Z-Anatomy/Models-of-human-anatomy/raw/master/Z-Anatomy.zip'
$ZipSha256 = 'E029688545627BD0214B269E1063143ABB580AAD72B2C2445D6D8A9A0D9DA736'  # zip used for the committed export (2026-12-12)

$Tools = $PSScriptRoot
$App = (Resolve-Path (Join-Path $Tools '..\..')).Path
$Out = Join-Path $App 'public\models\anatomy'

if (-not (Test-Path $Blender)) { throw "Blender not found at $Blender. Install: winget install --id BlenderFoundation.Blender.LTS.4.5 -e" }
New-Item -ItemType Directory -Force $Cache | Out-Null
New-Item -ItemType Directory -Force $Out | Out-Null

$Zip = Join-Path $Cache 'Z-Anatomy.zip'
$Ta2 = Join-Path $Cache 'TA2.csv'
if (-not (Test-Path $Zip)) { Invoke-WebRequest -UseBasicParsing $ZipUrl -OutFile $Zip }
if (-not (Test-Path $Ta2)) { Invoke-WebRequest -UseBasicParsing "$Repo/TA2.csv" -OutFile $Ta2 }
$hash = (Get-FileHash $Zip -Algorithm SHA256).Hash
if ($hash -ne $ZipSha256) { Write-Warning "Z-Anatomy.zip changed upstream (sha256 $hash). Check the bone list and license again before shipping." }

$Blend = Join-Path $Cache 'Z-Anatomy\Startup.blend'
if (-not (Test-Path $Blend)) {
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $z = [System.IO.Compression.ZipFile]::OpenRead($Zip)
  try {
    $entry = $z.GetEntry('Z-Anatomy/Startup.blend')
    New-Item -ItemType Directory -Force (Split-Path $Blend) | Out-Null
    [System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $Blend, $true)
  } finally { $z.Dispose() }
}

& $Blender -b --factory-startup --disable-autoexec --python-exit-code 1 $Blend --python (Join-Path $Tools 'export_skeleton.py') -- --out $Out --ta2 $Ta2 --ratio $Ratio --min-tris $MinTris
if ($LASTEXITCODE -ne 0) { throw 'export failed' }

Push-Location $App
try {
  node tools/anatomy/verify_glb.mjs public/models/anatomy
  if ($LASTEXITCODE -ne 0) { throw 'verify failed' }
} finally { Pop-Location }

if ($Preview) {
  & $Blender -b --factory-startup --python-exit-code 1 --python (Join-Path $Tools 'render_preview.py') -- (Join-Path $Out 'skeleton.glb') $Preview
  if ($LASTEXITCODE -ne 0) { throw 'render failed' }
}
