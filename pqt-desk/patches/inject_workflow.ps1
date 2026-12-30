<#
.SYNOPSIS
    Tu dong tich hop buoc patch PQT Desk vao .github/workflows/flutter-build.yml trong repo fork (khong can cai Python tren Windows).
.EXAMPLE
    powershell -ExecutionPolicy Bypass -File .\pqt-desk\patches\inject_workflow.ps1 -RepoPath "."
#>

param(
    [Parameter(Mandatory = $false)]
    [string]$RepoPath = "."
)

$ErrorActionPreference = "Stop"
$wfPath = Join-Path (Resolve-Path $RepoPath) ".github\workflows\flutter-build.yml"

if (-not (Test-Path $wfPath)) {
    Write-Host "[LOI] Khong tim thay $wfPath" -ForegroundColor Red
    exit 1
}

$text = Get-Content -Path $wfPath -Raw -Encoding UTF8
if ($text -match "apply_pqt_desk\.py") {
    Write-Host "[OK] flutter-build.yml da duoc tich hop PQT Desk tu truoc." -ForegroundColor Green
    exit 0
}

# 1. Bo sung input pqt_version vao workflow_dispatch
if (($text -notmatch "pqt_version:") -and ($text -match "workflow_dispatch:")) {
    $inputBlock = "workflow_dispatch:`n    inputs:`n      pqt_version:`n        description: 'Phien ban PQT Desk (vd: 1.0.0, 1.0.1)'`n        required: false`n        default: '1.0.0'`n"
    $text = [regex]::Replace($text, "workflow_dispatch:\s*\r?\n", $inputBlock, 1)
}

# 2. Chen buoc Apply PQT Desk ngay sau moi buoc actions/checkout
$injectStep = @'
      - name: Apply PQT Desk Branding, Theme, Hide-CM & Auto-Updater
        shell: bash
        env:
          PQT_VERSION: ${{ github.event.inputs.pqt_version || '1.0.0' }}
          RENDEZVOUS_SERVER: ${{ secrets.RENDEZVOUS_SERVER }}
          RELAY_SERVER: ${{ secrets.RELAY_SERVER }}
          RS_PUB_KEY: ${{ secrets.RS_PUB_KEY }}
        run: |
          if [ -f "pqt-desk/patches/apply_pqt_desk.py" ]; then
            python3 pqt-desk/patches/apply_pqt_desk.py \
              --repo "." \
              --pqt-dir "pqt-desk" \
              --version "$PQT_VERSION" \
              --github-repo "${{ github.repository }}"
          fi

'@

$pattern = '(-\s+uses:\s+actions/checkout@[^\r\n]+\r?\n(?:\s+with:\r?\n(?:\s+[^\r\n]+\r?\n)*)?)'
$matchesCount = ([regex]::Matches($text, $pattern)).Count
if ($matchesCount -eq 0) {
    Write-Host "[LOI] Khong tim thay buoc actions/checkout trong flutter-build.yml" -ForegroundColor Red
    exit 1
}

$newText = [regex]::Replace($text, $pattern, { param($m) $m.Value + $injectStep })
[System.IO.File]::WriteAllText($wfPath, $newText, (New-Object System.Text.UTF8Encoding($false)))
Write-Host "[OK] Da chen buoc Apply PQT Desk vao $matchesCount job trong flutter-build.yml!" -ForegroundColor Green
