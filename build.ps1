$ErrorActionPreference = 'Stop'
$out = Join-Path $PSScriptRoot 'dist'
New-Item -ItemType Directory -Path $out -Force | Out-Null
$page = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'index.html') -Encoding utf8 -Raw
$license = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'LICENSE') -Encoding utf8 -Raw
$page = $page.Replace('<!doctype html>', "<!doctype html>`n<!--`n$license`n-->")
$style = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'styles.css') -Encoding utf8 -Raw
$page = $page.Replace('<link rel="stylesheet" href="styles.css">', "<style>`n$style`n</style>")
foreach ($name in @('parser.js', 'raw-parser.js', 'plot.js', 'measure.js', 'fft.js', 'fft-panel.js', 'app.js')) {
    $source = Get-Content -LiteralPath (Join-Path $PSScriptRoot $name) -Encoding utf8 -Raw
    $source = $source -replace '(?i)</script', '<\/script'
    $page = $page.Replace("<script src=`"$name`"></script>", "<script>`n$source`n</script>")
}
$target = Join-Path $out 'N6-IQ-Analyzer.html'
[System.IO.File]::WriteAllText($target, $page, [System.Text.UTF8Encoding]::new($false))
$package = Join-Path $out 'N6-IQ-Analyzer.zip'
Compress-Archive -LiteralPath $target, (Join-Path $PSScriptRoot 'README.md'), (Join-Path $PSScriptRoot 'LICENSE') -DestinationPath $package -Force
Write-Output $target
Write-Output $package
