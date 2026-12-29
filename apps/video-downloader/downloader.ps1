param([string]$Url, [string]$OutputFile)
$ErrorActionPreference = 'Stop'
$ff = Join-Path $PSScriptRoot 'ffmpeg.exe'
if (!(Test-Path $ff)) { $ff = 'ffmpeg.exe' }

function Read-Page($address, $source) {
    (Invoke-WebRequest -UseBasicParsing -Uri $address -Headers @{Referer=$source} -TimeoutSec 25).Content
}

function Resolve-Video([string]$address) {
    $uri = [uri]$address
    if (!$uri.IsAbsoluteUri -or $uri.Scheme -notin 'http','https') { throw 'Enter an HTTP or HTTPS link.' }
    if ($uri.AbsolutePath -match '\.(m3u8|mp4)$') { return $uri.AbsoluteUri }
    $html = Read-Page $address $address
    if ($uri.Host -match '(^|\.)btv\.bg$' -and $html -match '(/lbin/[^"''\s]+/player_config\.php\?[^"''\s]+)') {
        $config = [uri]::new($uri,[Net.WebUtility]::HtmlDecode($Matches[1]))
        $html = (Read-Page $config.AbsoluteUri $address | ConvertFrom-Json).config
    }
    $html = [Net.WebUtility]::HtmlDecode($html.Replace('\/','/'))
    if ($html -match '(?:<source\b[^>]*?\bsrc\s*=|<video\b[^>]*?\bsrc\s*=|\bsrc["'']?\s*:|["'']contentUrl["'']\s*:)\s*["'']([^"''<>\s]+?\.(?:m3u8|mp4)(?:\?[^"''<>\s]*)?)["'']') {
        $media = [uri]::new($uri,$Matches[1])
        if ($media.Scheme -in 'https','http') { return $media.AbsoluteUri }
    }
    throw 'No supported video found. Try a direct MP4 or HLS link.'
}

function Start-Video($address,$file) {
    if (Test-Path -LiteralPath $file) { throw 'Choose a new filename to avoid overwriting an existing file.' }
    $media = Resolve-Video $address
    $info = New-Object Diagnostics.ProcessStartInfo
    $info.FileName = $ff
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.RedirectStandardError = $true
    $ref = ([uri]$address).AbsoluteUri
    $info.Arguments = "-nostdin -n -loglevel error -xerror -protocol_whitelist http,https,tcp,tls -rw_timeout 30000000 -referer `"$ref`" -i `"$media`" -map 0:v:0 -map 0:a:0? -c copy -movflags +faststart -f mp4 `"$file`""
    $process = [Diagnostics.Process]::Start($info)
    return @{Process=$process; Errors=$process.StandardError.ReadToEndAsync()}
}

if ($Url) {
    $job = Start-Video $Url $OutputFile
    $job.Process.WaitForExit()
    if ($job.Process.ExitCode) { throw $job.Errors.Result }
    return
}

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[Windows.Forms.Application]::EnableVisualStyles()
$form = New-Object Windows.Forms.Form
$form.Text = 'Video downloader'
$form.ClientSize = '620,242'
$form.StartPosition = 'CenterScreen'
$form.FormBorderStyle = 'FixedDialog'
$form.MaximizeBox = $false
$form.BackColor = 'White'
$form.Font = New-Object Drawing.Font('Segoe UI',10)

function Add-Widget($kind,$caption,$bounds) {
    $widget = New-Object "Windows.Forms.$kind"
    $widget.Text = $caption
    $widget.Bounds = $bounds
    $form.Controls.Add($widget)
    return $widget
}
$heading = Add-Widget Label 'Save a video' '24,18,560,40'
$heading.Font = New-Object Drawing.Font('Segoe UI Semibold',17)
$hint = Add-Widget Label 'Paste a bTV page or a direct MP4 or HLS link' '26,65,565,25'
$link = Add-Widget TextBox 'https://www.btv.bg/shows/predi-obed/videos/chestito-rozhdestvo-hristovo.html' '28,94,564,30'
$save = Add-Widget Button 'Save MP4...' '440,142,152,42'
$save.BackColor = '#1659AC'
$save.ForeColor = 'White'
$save.FlatStyle = 'Flat'
$status = Add-Widget Label 'Choose where to save your video.' '28,152,402,30'
$bar = Add-Widget ProgressBar '' '28,204,564,8'
$form.AcceptButton = $save
$dialog = New-Object Windows.Forms.SaveFileDialog
$dialog.Filter = 'MP4 video|*.mp4'
$dialog.InitialDirectory = [Environment]::GetFolderPath('MyVideos')
$timer = New-Object Windows.Forms.Timer
$timer.Interval = 400

function Reset-Window($message) {
    $timer.Stop()
    $bar.Style = 'Blocks'
    $bar.Value = 0
    $save.Enabled = $link.Enabled = $true
    $status.Text = $message
    $script:active = $null
}

$save.Add_Click({
    try {
        $address = $link.Text.Trim()
        $name = [IO.Path]::GetFileNameWithoutExtension(([uri]$address).AbsolutePath)
        if (!$name) { $name = 'video' }
        $dialog.FileName = "$name.mp4"
        if ($dialog.ShowDialog($form) -ne 'OK') { return }
        $script:target = $dialog.FileName
        $link.Enabled = $save.Enabled = $false
        $status.Text = 'Finding video...'
        $form.Refresh()
        $script:active = Start-Video $address $target
        $bar.Style = 'Marquee'
        $status.Text = 'Downloading...'
        $timer.Start()
    } catch {
        Reset-Window 'Could not start download.'
        [void][Windows.Forms.MessageBox]::Show($form,$_.Exception.Message,'Video downloader')
    }
})
$timer.Add_Tick({
    if ($active.Process.HasExited) {
        if ($active.Process.ExitCode) {
            $details = $active.Errors.Result
            Reset-Window 'Download failed. A partial file may remain.'
            [void][Windows.Forms.MessageBox]::Show($form,$details,'Download failed')
        } else {
            Reset-Window 'Saved successfully.'
            $bar.Value = 100
        }
    } elseif (Test-Path -LiteralPath $target) {
        $status.Text = 'Downloading... {0:N1} MB' -f ((Get-Item -LiteralPath $target).Length / 1MB)
    }
})
$form.Add_FormClosing({
    if ($active -and !$active.Process.HasExited) {
        if ([Windows.Forms.MessageBox]::Show('Stop downloading? A partial file may remain.','Video downloader','YesNo') -eq 'Yes') {
            $timer.Stop()
            if (!$active.Process.HasExited) { $active.Process.Kill() }
        } else { $_.Cancel = $true }
    }
})
[void]$form.ShowDialog()
