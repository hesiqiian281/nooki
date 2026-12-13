param([string]$ReportPath = (Join-Path $PSScriptRoot '..\docs\evidence\electron-session-comparison_2026-10-26.json'))
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Windows.Forms.DataVisualization
Add-Type -AssemblyName System.Drawing
$report=Get-Content -LiteralPath $ReportPath -Raw | ConvertFrom-Json
if (@($report.comparisons).Count -ne 3 -or (@($report.comparisons.mode) -join ',') -ne 'session,window,page') { throw 'invalid_comparison_modes' }
$chart=[Windows.Forms.DataVisualization.Charting.Chart]::new()
try {
    $chart.Width=1300; $chart.Height=650; $chart.BackColor=[Drawing.Color]::White
    $title=$chart.Titles.Add('Owned Electron main: private-session cycle handle changes')
    $title.Font=[Drawing.Font]::new('Segoe UI',16,[Drawing.FontStyle]::Bold)
    $note=$chart.Titles.Add('Delta from each fresh app baseline; first 1-2 idle samples. Synthetic fixtures, not product latency or leak proof.')
    $note.Font=[Drawing.Font]::new('Segoe UI',9)
    $area=[Windows.Forms.DataVisualization.Charting.ChartArea]::new('comparison')
    $area.AxisX.Title='Created private sessions'; $area.AxisX.Minimum=0; $area.AxisX.Maximum=8; $area.AxisX.Interval=1
    $area.AxisY.Title='Main process handle delta'
    $allDeltas=@(foreach ($comparison in $report.comparisons) {
        $origin=[double]$comparison.points[0].handles
        foreach ($point in $comparison.points) { [double]$point.handles - $origin }
    })
    $lowestDelta=($allDeltas | Measure-Object -Minimum).Minimum
    $area.AxisY.Minimum=[Math]::Floor([Math]::Min(0,$lowestDelta)/10)*10
    $area.AxisX.MajorGrid.LineColor=[Drawing.Color]::FromArgb(230,230,230)
    $area.AxisY.MajorGrid.LineColor=[Drawing.Color]::FromArgb(230,230,230)
    $chart.ChartAreas.Add($area)
    $chart.Legends.Add([Windows.Forms.DataVisualization.Charting.Legend]::new('legend'))
    $colors=@('#2873A4','#8A5A29','#397B51')
    $index=0
    foreach ($comparison in $report.comparisons) {
        if (-not $comparison.passed -or @($comparison.points).Count -ne 9) { throw 'incomplete_comparison' }
        $series=[Windows.Forms.DataVisualization.Charting.Series]::new([string]$comparison.mode)
        $series.ChartType=[Windows.Forms.DataVisualization.Charting.SeriesChartType]::Line
        $series.BorderWidth=3; $series.MarkerStyle='Circle'; $series.MarkerSize=7; $series.Color=[Drawing.ColorTranslator]::FromHtml($colors[$index])
        $baseline=[double]$comparison.points[0].handles
        for ($pointIndex=0;$pointIndex -le 8;$pointIndex++) {
            $point=$comparison.points[$pointIndex]
            if ($point.profile -ne $pointIndex -or $null -eq $point.handles) { throw 'invalid_comparison_point' }
            [void]$series.Points.AddXY([double]$point.profile,([double]$point.handles - $baseline))
        }
        $chart.Series.Add($series); $index++
    }
    $output=Join-Path (Split-Path -Parent ([IO.Path]::GetFullPath($ReportPath))) 'electron-session-comparison_2026-10-26.png'
    $chart.SaveImage($output,[Windows.Forms.DataVisualization.Charting.ChartImageFormat]::Png)
    Write-Output $output
} finally { $chart.Dispose() }
