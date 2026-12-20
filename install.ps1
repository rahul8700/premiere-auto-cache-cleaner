$ErrorActionPreference = 'Stop'
$dest = Join-Path $env:APPDATA 'Adobe\CEP\extensions\com.rahul.autocachecleaner'
if (Test-Path -LiteralPath $dest) { throw "Existing extension found. Back it up and move it before installing." }
New-Item -ItemType Directory -Path $dest | Out-Null
foreach ($item in 'CSXS','host','js','css','index.html') {
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot $item) -Destination $dest -Recurse
}
Write-Host "Installed in $dest"
