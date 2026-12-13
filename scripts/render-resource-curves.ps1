param([string]$ReportPath = (Join-Path $PSScriptRoot '..\docs\evidence\process-resource-curves_2026-10-26.json'))
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Windows.Forms.DataVisualization
Add-Type -AssemblyName System.Drawing
$file=[IO.Path]::GetFullPath($ReportPath)
$report=Get-Content -LiteralPath $file -Raw | ConvertFrom-Json
$lanes=@($report.lanes.PSObject.Properties.Name)
if (-not $lanes.Count -or @($lanes | Where-Object { $_ -notin @('browser','native','electron') }).Count) { throw 'invalid_curve_lane' }
foreach ($lane in $lanes) {
    $chart=[Windows.Forms.DataVisualization.Charting.Chart]::new()
    try {
        $chart.Width=1300; $chart.Height=1050; $chart.BackColor=[Drawing.Color]::White
        $title=$chart.Titles.Add("Owned process recovery: $lane")
        $title.Font=[Drawing.Font]::new('Segoe UI',16,[Drawing.FontStyle]::Bold)
        $note=$chart.Titles.Add('Owned Windows counters; component fixture only; holds included. CPU is cumulative, lower bound, not percent.')
        $note.Font=[Drawing.Font]::new('Segoe UI',9)
        $labels=@('Working set (MiB)','Handles','GDI objects','Observed CPU (s)')
        $columns=@(2,3,4,5)
        $colors=@('#2873A4','#8A5A29','#397B51','#8451A2')
        for ($i=0;$i -lt 4;$i++) {
            $area=[Windows.Forms.DataVisualization.Charting.ChartArea]::new("area$i")
            $area.Position=[Windows.Forms.DataVisualization.Charting.ElementPosition]::new(3,[single](11+$i*21),94,20)
            $area.AxisX.Title='Elapsed seconds (includes baseline and cooldown)'
            $area.AxisX.Minimum=0
            $area.AxisY.Title=$labels[$i]; $area.AxisY.Minimum=0
            $area.AxisX.MajorGrid.LineColor=[Drawing.Color]::FromArgb(230,230,230)
            $area.AxisY.MajorGrid.LineColor=[Drawing.Color]::FromArgb(230,230,230)
            $chart.ChartAreas.Add($area)
            $series=[Windows.Forms.DataVisualization.Charting.Series]::new("series$i")
            $series.ChartArea=$area.Name
            $series.ChartType=[Windows.Forms.DataVisualization.Charting.SeriesChartType]::Line
            $series.BorderWidth=2; $series.Color=[Drawing.ColorTranslator]::FromHtml($colors[$i])
            foreach ($row in $report.lanes.$lane.curves) {
                if ($null -eq $row[$columns[$i]]) { continue }
                $null=$series.Points.AddXY([double]$row[0],[double]$row[$columns[$i]])
            }
            $chart.Series.Add($series)
        }
        $output=Join-Path (Split-Path -Parent $file) ("process-resource-curves_2026-10-26-$lane.png")
        $chart.SaveImage($output,[Windows.Forms.DataVisualization.Charting.ChartImageFormat]::Png)
        Write-Output $output
    } finally { $chart.Dispose() }
}
