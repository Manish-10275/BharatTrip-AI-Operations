param(
  [int]$Port = 8787
)

$ErrorActionPreference = "Stop"
$ProjectRoot = Split-Path -Parent $PSScriptRoot

# Load .env if present
$envFile = Join-Path $ProjectRoot ".env"
if (Test-Path $envFile) {
  Get-Content $envFile | ForEach-Object {
    $line = $_.Trim()
    if ($line -and -not $line.StartsWith("#") -and $line.Contains("=")) {
      $parts = $line.Split("=", 2)
      $k = $parts[0].Trim()
      $v = $parts[1].Trim().Trim('"').Trim("'")
      if ($k -and $v -and -not (Get-Item "Env:$k" -ErrorAction SilentlyContinue)) {
        Set-Item "Env:$k" $v
      }
    }
  }
}

[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$listener = New-Object System.Net.HttpListener
$listener.Prefixes.Add("http://127.0.0.1:$Port/")
$listener.Prefixes.Add("http://localhost:$Port/")
$listener.Start()

Write-Host "BharatTrip RefundOps Local Backend running at http://localhost:$Port/"
Write-Host ("GROQ_API_KEY configured: " + [bool]$env:GROQ_API_KEY)

$mimeTypes = @{
  ".html" = "text/html; charset=utf-8"
  ".js"   = "application/javascript; charset=utf-8"
  ".css"  = "text/css; charset=utf-8"
  ".json" = "application/json; charset=utf-8"
  ".pdf"  = "application/pdf"
  ".xlsx" = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
  ".png"  = "image/png"
  ".svg"  = "image/svg+xml"
}

function Send-Json($res, [int]$status, $obj) {
  $res.StatusCode = $status
  $res.ContentType = "application/json; charset=utf-8"
  $res.Headers.Add("Access-Control-Allow-Origin", "*")
  $res.Headers.Add("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
  $res.Headers.Add("Access-Control-Allow-Headers", "Content-Type")
  $bytes = [System.Text.Encoding]::UTF8.GetBytes(($obj | ConvertTo-Json -Depth 8 -Compress))
  $res.ContentLength64 = $bytes.Length
  $res.OutputStream.Write($bytes, 0, $bytes.Length)
  $res.OutputStream.Close()
}

try {
  while ($listener.IsListening) {
    $ctx = $listener.GetContext()
    $req = $ctx.Request
    $res = $ctx.Response
    $path = $req.Url.AbsolutePath

    if ($req.HttpMethod -eq "OPTIONS") {
      $res.StatusCode = 204
      $res.Headers.Add("Access-Control-Allow-Origin", "*")
      $res.Headers.Add("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
      $res.Headers.Add("Access-Control-Allow-Headers", "Content-Type")
      $res.OutputStream.Close()
      continue
    }

    if ($path -eq "/api/ai") {
      $model = if ($env:GROQ_MODEL) { $env:GROQ_MODEL } else { "openai/gpt-oss-120b" }
      if ($req.HttpMethod -eq "GET") {
        Send-Json $res 200 @{ ok = $true; provider = "groq"; model = $model; configured = [bool]$env:GROQ_API_KEY }
        continue
      }
      if ($req.HttpMethod -eq "POST") {
        if (-not $env:GROQ_API_KEY) {
          Send-Json $res 503 @{ error = "GROQ_API_KEY is not set in .env or environment variables." }
          continue
        }
        try {
          $sr = New-Object System.IO.StreamReader($req.InputStream, [System.Text.Encoding]::UTF8)
          $rawBody = $sr.ReadToEnd()
          $sr.Close()
          $body = $rawBody | ConvertFrom-Json
          $prompt = [string]$body.prompt
          $wantJson = [bool]$body.wantJson
          $sysPrompt = if ($body.systemPrompt) { [string]$body.systemPrompt } elseif ($wantJson) {
            "You are BharatTrip B2B Refund Operations AI. Respond strictly with a valid JSON object matching the requested keys. Never invent rupee amounts or ticket IDs."
          } else {
            "You are BharatTrip B2B Refund Operations AI. Be concise, accurate, human, and strictly preserve every verified rupee figure, ticket ID, and date."
          }

          $groqPayload = @{
            model = $model
            temperature = 0.2
            max_tokens = 1200
            messages = @(
              @{ role = "system"; content = $sysPrompt },
              @{ role = "user"; content = $prompt }
            )
          }
          if ($wantJson) { $groqPayload["response_format"] = @{ type = "json_object" } }
          $jsonBody = $groqPayload | ConvertTo-Json -Depth 6

          $headers = @{ "Authorization" = "Bearer $($env:GROQ_API_KEY)" }
          $rawResp = Invoke-WebRequest -Uri "https://api.groq.com/openai/v1/chat/completions" -Method Post -Headers $headers -ContentType "application/json; charset=utf-8" -Body ([System.Text.Encoding]::UTF8.GetBytes($jsonBody)) -UseBasicParsing
          $utf8Text = [System.Text.Encoding]::UTF8.GetString($rawResp.RawContentStream.ToArray())
          $groqResp = $utf8Text | ConvertFrom-Json
          $content = $groqResp.choices[0].message.content
          Send-Json $res 200 @{ ok = $true; provider = "groq"; model = $model; content = $content }
        } catch {
          Send-Json $res 500 @{ error = $_.Exception.Message }
        }
        continue
      }
    }

    # Static file serving
    if ($path -eq "/" -or $path -eq "") { $path = "/prototype/index.html" }
    $rel = $path.TrimStart("/") -replace "/", "\"
    $full = [System.IO.Path]::GetFullPath((Join-Path $ProjectRoot $rel))
    if (-not $full.StartsWith($ProjectRoot) -or -not (Test-Path $full -PathType Leaf)) {
      $res.StatusCode = 404
      $res.OutputStream.Close()
      continue
    }
    $ext = [System.IO.Path]::GetExtension($full).ToLowerInvariant()
    $res.ContentType = if ($mimeTypes.ContainsKey($ext)) { $mimeTypes[$ext] } else { "application/octet-stream" }
    $bytes = [System.IO.File]::ReadAllBytes($full)
    $res.ContentLength64 = $bytes.Length
    $res.OutputStream.Write($bytes, 0, $bytes.Length)
    $res.OutputStream.Close()
  }
} finally {
  $listener.Stop()
}
