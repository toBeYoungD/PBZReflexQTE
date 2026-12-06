param(
    [string]$Version = "1.0.2"
)

$ErrorActionPreference = "Stop"

$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
$DistDir = Join-Path $Root "dist"
$ZipName = "PBZReflexQTE-$Version.zip"
$ZipPath = Join-Path $DistDir $ZipName
$StageDir = Join-Path $DistDir "_stage"

if (-not (Test-Path $DistDir)) {
    New-Item -ItemType Directory -Path $DistDir | Out-Null
}
if (Test-Path $StageDir) {
    Remove-Item -Recurse -Force $StageDir
}
if (Test-Path $ZipPath) {
    Remove-Item -Force $ZipPath
}

# Stage plug-and-play Mod script directory (settings auto-save under Saved\PBZModsMenu\Settings\PBZReflexQTE.ini)
$ModRelPath = "ProjectPBZ\Content\JavaScript\PBZModsMenu\Mods\PBZReflexQTE"
$StageModDir = Join-Path $StageDir $ModRelPath
New-Item -ItemType Directory -Path $StageModDir -Force | Out-Null
Copy-Item -Recurse -Force (Join-Path $Root "$ModRelPath\*") $StageModDir
Copy-Item -Force (Join-Path $Root "README.md") (Join-Path $StageDir "README.md")
Copy-Item -Force (Join-Path $Root "LICENSE") (Join-Path $StageDir "LICENSE")
Copy-Item -Force (Join-Path $Root "NOTICE") (Join-Path $StageDir "NOTICE")

Add-Type -AssemblyName System.IO.Compression.FileSystem
[System.IO.Compression.ZipFile]::CreateFromDirectory($StageDir, $ZipPath, [System.IO.Compression.CompressionLevel]::Optimal, $false)

Remove-Item -Recurse -Force $StageDir
Write-Host ("Built package: " + $ZipPath)
