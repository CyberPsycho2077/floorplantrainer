param(
  [Parameter(Mandatory = $true)]
  [string]$ImagePath,

  [string]$ScribbleMaskPath,

  [switch]$NoScribble,

  [string]$OutRoot = "artifacts_runs",

  # wallgen
  [string]$WallgenDevice = "cpu",
  [switch]$WallgenNoPreprocess,

  # roles
  [switch]$CubiCasaAsValidator,

  # engine knobs
  [int]$AlignSearch = 8,
  [int]$ScribbleClose = 5,
  [int]$ScribbleOpen = 0,

  [switch]$ScanSplit,
  [double]$ScanSplitSampleStep = 2.5,

  # openings (doors/windows)
  [switch]$RunOpenings,
  [string]$OpeningsWeights,
  [string]$OpeningsHintMaskPath,
  [switch]$OpeningsHintRoi,
  [string]$OpeningsDevice = "cpu",
  [double]$OpeningsConf = 0.10,
  [int]$OpeningsHintDilate = 8,
  [double]$OpeningsHintMinOverlap = 0.01,

  # VLM (text-only report)
  [switch]$RunVlmReport
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

function Assert-FileExists([string]$Path, [string]$Label) {
  if (-not (Test-Path -LiteralPath $Path)) {
    throw "$Label not found: $Path"
  }
}

$repoRoot = Split-Path -Parent $MyInvocation.MyCommand.Path

$pythonExe = Join-Path $repoRoot ".venv\Scripts\python.exe"
Assert-FileExists $pythonExe "Python (.venv)"

$imageAbs = (Resolve-Path -LiteralPath $ImagePath).Path
Assert-FileExists $imageAbs "Image"

$useNoScribble = [bool]$NoScribble
$useScribbleMask = -not [string]::IsNullOrWhiteSpace($ScribbleMaskPath)

if ($useNoScribble -and $useScribbleMask) {
  throw "Provide either -NoScribble OR -ScribbleMaskPath (not both)."
}
if (-not $useNoScribble -and -not $useScribbleMask) {
  throw "Provide -ScribbleMaskPath, or pass -NoScribble to run without a scribble mask."
}

$scribbleAbs = $null
if ($useScribbleMask) {
  $scribbleAbs = (Resolve-Path -LiteralPath $ScribbleMaskPath).Path
  Assert-FileExists $scribbleAbs "Scribble mask"
}

$scribbleJsonAbs = $null
if ($useScribbleMask) {
  $scribbleDir = Split-Path -Parent $scribbleAbs
  $scribbleBase = [System.IO.Path]::GetFileNameWithoutExtension($scribbleAbs)

  # Electron now saves a companion vector file:
  #   <base>_scribble_mask.png  ->  <base>_scribble.json
  $jsonBase = $scribbleBase -replace "_scribble_mask$", "_scribble"
  $jsonCandidate = Join-Path $scribbleDir ($jsonBase + ".json")
  if (Test-Path -LiteralPath $jsonCandidate) {
    $scribbleJsonAbs = (Resolve-Path -LiteralPath $jsonCandidate).Path
  }
}

$weightsAbs = Join-Path $repoRoot "wallgen_cubicasa_standalone\models\cubicasa\model_best_val_loss_var.pkl"
Assert-FileExists $weightsAbs "CubiCasa weights"

$openingsWeightsAbs = $null
if ($RunOpenings) {
  if ([string]::IsNullOrWhiteSpace($OpeningsWeights)) {
    $OpeningsWeights = (Join-Path $repoRoot "openings model\artifacts\weights\best.pt")
  }
  $openingsWeightsAbs = (Resolve-Path -LiteralPath $OpeningsWeights).Path
  Assert-FileExists $openingsWeightsAbs "Openings weights"
}

$ts = Get-Date -Format "yyyyMMdd_HHmmss"
$runDir = Join-Path $repoRoot (Join-Path $OutRoot "run_$ts")
$wallOut = Join-Path $runDir "wallgen"
$engineOut = Join-Path $runDir "engine"
$openingsOut = Join-Path $runDir "openings"

New-Item -ItemType Directory -Force -Path $wallOut | Out-Null
New-Item -ItemType Directory -Force -Path $engineOut | Out-Null
if ($RunOpenings) {
  New-Item -ItemType Directory -Force -Path $openingsOut | Out-Null
}

Write-Host "[1/2] Generating walls mask (CubiCasa)..."
$wallgenCwd = Join-Path $repoRoot "wallgen_cubicasa_standalone"

$wallArgs = @(
  "-m", "wallgen_cubicasa.cli",
  "--input", $imageAbs,
  "--out", $wallOut,
  "--weights", $weightsAbs,
  "--device", $WallgenDevice
)
if ($WallgenNoPreprocess) {
  $wallArgs += "--no-preprocess"
}

Push-Location -LiteralPath $wallgenCwd
try {
  & $pythonExe @wallArgs
} finally {
  Pop-Location
}

$wallsMask = Join-Path $wallOut "cubicasa_walls_mask.png"
Assert-FileExists $wallsMask "CubiCasa walls mask"

Write-Host "[2/2] Running floorplan_engine..."
$engineArgs = @(
  "-m", "floorplan_engine.cli",
  "--image", $imageAbs,
  "--walls-mask", $wallsMask,
  "--out", $engineOut,
  "--align-search", $AlignSearch,
  "--scribble-close", $ScribbleClose,
  "--scribble-open", $ScribbleOpen
)

if ($ScanSplit) {
  $engineArgs += @(
    "--scan-split",
    "--scan-split-sample-step", "$ScanSplitSampleStep"
  )
}

if ($useNoScribble) {
  $engineArgs += "--no-scribble"
} else {
  if ($scribbleJsonAbs) {
    $engineArgs += @("--scribble", $scribbleJsonAbs)
  } else {
    $engineArgs += @("--scribble-mask", $scribbleAbs)
  }
}

if ($CubiCasaAsValidator) {
  if ($useNoScribble) {
    Write-Warning "-CubiCasaAsValidator ignored because -NoScribble was set (no scribble mask to drive the engine)."
  } else {
    # Reverse roles: use the scribble mask as the engine's wall mask so geometry follows scribble.
    # Use CubiCasa only as a validator/scoring mask.
    $engineArgs = @(
      "-m", "floorplan_engine.cli",
      "--image", $imageAbs,
      "--walls-mask", $scribbleAbs,
      "--validator-walls-mask", $wallsMask,
      "--out", $engineOut,
      "--align-search", $AlignSearch,
      "--scribble-close", $ScribbleClose,
      "--scribble-open", $ScribbleOpen
    )

    if ($ScanSplit) {
      $engineArgs += @(
        "--scan-split",
        "--scan-split-sample-step", "$ScanSplitSampleStep"
      )
    }

    if ($scribbleJsonAbs) {
      $engineArgs += @("--scribble", $scribbleJsonAbs)
    } else {
      $engineArgs += @("--scribble-mask", $scribbleAbs)
    }
  }
}

Push-Location -LiteralPath $repoRoot
try {
  & $pythonExe @engineArgs
} finally {
  Pop-Location
}

Write-Host "OK"
Write-Host "runDir:     $runDir"
if ($CubiCasaAsValidator) {
  Write-Host "validatorMask: $wallsMask"
} else {
  Write-Host "wallsMask:  $wallsMask"
}
Write-Host "overlay:    $(Join-Path $engineOut 'overlay.png')"
Write-Host "wallsGeo:   $(Join-Path $engineOut 'walls.geojson')"
Write-Host "centerGeo:  $(Join-Path $engineOut 'centerlines.geojson')"
Write-Host "finalMask:  $(Join-Path $engineOut 'final_walls_mask.png')"

$reportPath = Join-Path $engineOut "report.json"
if (Test-Path -LiteralPath $reportPath) {
  try {
    $rep = Get-Content -Raw -LiteralPath $reportPath | ConvertFrom-Json
    if ($null -ne $rep.validator -and [bool]$rep.validator.enabled) {
      $status = if ($null -ne $rep.validator.status) { [string]$rep.validator.status } else { "(no status)" }
      $iou = [double]$rep.validator.iou
      $eInAi = [double]$rep.validator.engine_covered_by_validator
      $aiInE = [double]$rep.validator.validator_covered_by_engine
      Write-Host ("AI Validation: {0} (IoU={1:N3}, engine_in_ai={2:N3}, ai_in_engine={3:N3})" -f $status, $iou, $eInAi, $aiInE)
      $diffPath = Join-Path $engineOut "overlay_validator_diff.png"
      if (Test-Path -LiteralPath $diffPath) {
        Write-Host "validatorDiff: $diffPath"
      }
    }
  } catch {
    Write-Warning "Failed to parse report.json for AI validation summary: $($_.Exception.Message)"
  }
}

if ($RunVlmReport) {
  Write-Host "[VLM] Running FloorPlanVisionAIAdaptor report..."
  $vlmScript = Join-Path $repoRoot "tools\floorplan_vlm_report.py"
  Assert-FileExists $vlmScript "tools\\floorplan_vlm_report.py"

  $vlmArgs = @(
    $vlmScript,
    "--image", $imageAbs,
    "--out-dir", $engineOut,
    "--max-new-tokens", "256",
    "--temperature", "0.2"
  )

  Push-Location -LiteralPath $repoRoot
  try {
    & $pythonExe @vlmArgs
  } catch {
    # VLM is optional; do not fail the whole MVP run.
    Write-Warning "VLM report failed (optional): $($_.Exception.Message)"
  } finally {
    Pop-Location
  }
}

if ($RunOpenings) {
  Write-Host "[3/3] Running openings model (YOLO)..."
  $predictScript = Join-Path $repoRoot "predict_yolo.py"
  Assert-FileExists $predictScript "predict_yolo.py"

  $openArgs = @(
    $predictScript,
    "--weights", $openingsWeightsAbs,
    "--source", $imageAbs,
    "--device", $OpeningsDevice,
    "--conf", "$OpeningsConf",
    "--save",
    "--project", $openingsOut,
    "--name", "predict"
  )

  if (-not [string]::IsNullOrWhiteSpace($OpeningsHintMaskPath)) {
    $hintAbs = (Resolve-Path -LiteralPath $OpeningsHintMaskPath).Path
    Assert-FileExists $hintAbs "Openings hint mask"
    $openArgs += @(
      "--hint-mask", $hintAbs,
      "--hint-dilate", "$OpeningsHintDilate",
      "--hint-min-overlap", "$OpeningsHintMinOverlap",
      "--save-hint-overlay"
    )

    if ($OpeningsHintRoi) {
      $openArgs += "--hint-roi"
    }
  } else {
    Write-Warning "RunOpenings set but no -OpeningsHintMaskPath provided; running unguided YOLO."
  }

  Push-Location -LiteralPath $repoRoot
  try {
    & $pythonExe @openArgs
  } finally {
    Pop-Location
  }

  $openingsJson = Join-Path $openingsOut "predict\openings_filtered.json"
  if (Test-Path -LiteralPath $openingsJson) {
    Write-Host "openingsJson: $openingsJson"
  }
  $openingsOverlay = Join-Path $openingsOut "predict\openings_hint_overlay.png"
  if (Test-Path -LiteralPath $openingsOverlay) {
    Write-Host "openingsOverlay: $openingsOverlay"
  }
}
