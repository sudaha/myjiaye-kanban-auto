$ErrorActionPreference = "Stop"
$base = "C:\Users\48372\AccioWork\2026-10-23-14-02-13-871-69a259d0\zycg_board"
$build = Join-Path $base "ocr_build"
New-Item -ItemType Directory -Force $build | Out-Null
Push-Location $build
if (-not (Test-Path "package.json")) { npm init -y --silent | Out-Null }
npm install tesseract.js@5 tesseract.js-core@5 --no-audit --no-fund
$dst = Join-Path $base "web\ocr"
New-Item -ItemType Directory -Force $dst | Out-Null
Copy-Item "node_modules\tesseract.js\dist\tesseract.min.js" $dst -Force
if (Test-Path "node_modules\tesseract.js\dist\worker.min.js") { Copy-Item "node_modules\tesseract.js\dist\worker.min.js" $dst -Force }
Get-ChildItem "node_modules\tesseract.js-core" -File | Where-Object { $_.Name -like "tesseract-core-simd-lstm*" } | ForEach-Object {
  Copy-Item $_.FullName $dst -Force
}
Write-Output "--- downloading models ---"
# 该源返回的是 gzip 内容，必须保留 .gz 后缀：worker 按 langPath/<lang>.traineddata.gz 请求，
# 少了后缀会 404 且只停在 loading 状态不报错。
curl.exe -sL -o "$dst\chi_sim.traineddata.gz" "https://tessdata.projectnaptha.com/4.0.0/chi_sim.traineddata"
curl.exe -sL -o "$dst\eng.traineddata.gz" "https://tessdata.projectnaptha.com/4.0.0/eng.traineddata"
Pop-Location
Get-ChildItem $dst | Select-Object Name, Length | Format-Table -AutoSize
Write-Output "OCR VENDOR DONE"
