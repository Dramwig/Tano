# SPDX-License-Identifier: Apache-2.0
# Offline operator command. Amounts are cumulative micro-CNY. Never rewrite history.
param(
  [Parameter(Mandatory)][ValidatePattern('^[a-fA-F0-9]{64}$')][string]$ExpectedHash,
  [Parameter(Mandatory)][long]$Previous,
  [Parameter(Mandatory)][long]$Approved
)
$ErrorActionPreference = 'Stop'
if ($Previous -le 0 -or $Approved -le $Previous) { throw 'Expected a cumulative increase' }
$base = Join-Path $env:LOCALAPPDATA 'app.tano.seed.review/deepseek-budget-v1'
foreach ($ext in 'head','jsonl') {
  $item = Get-Item -LiteralPath "$base.$ext"
  if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Unexpected link' }
}
$hash = [Security.Cryptography.SHA256]::Create()
try {
  $head = [IO.File]::Open("$base.head", 'Open', 'ReadWrite', 'None')
  $log = [IO.File]::Open("$base.jsonl", 'Open', 'ReadWrite', 'None')
  if ($log.Length -gt 1048400 -or $head.Length -ne 32) { throw 'Invalid size' }
  foreach ($digest in ($hash.ComputeHash($log), ([IO.BinaryReader]::new($head)).ReadBytes(32))) {
    if ([BitConverter]::ToString($digest).Replace('-', '') -ne $ExpectedHash) { throw 'Unexpected history' }
  }
  $log.Position = 0
  $text = [Text.Encoding]::UTF8.GetString(([IO.BinaryReader]::new($log)).ReadBytes($log.Length))
  if (!$text.EndsWith("`n")) { throw 'Truncated history' }
  $rows = @($text.TrimEnd("`n").Split("`n") | ForEach-Object { ConvertFrom-Json $_ })
  $limit = ($rows | Where-Object { $_.event -in 'Open','RaiseLimit' } | Select-Object -Last 1).cap
  if ($limit -ne $Previous) { throw 'Unexpected previous limit' }
  $seq = @($rows | Where-Object event -eq 'Reserve').Count
  $event = [ordered]@{ event = 'RaiseLimit'; seq = $seq; previous = $Previous; cap = $Approved }
  $bytes = [Text.Encoding]::UTF8.GetBytes((ConvertTo-Json $event -Compress) + "`n")
  $log.Write($bytes,0,$bytes.Length)
  $log.Flush($true)
  $log.Position = 0
  $head.Position = 0
  $head.Write($hash.ComputeHash($log),0,32)
  $head.Flush($true)
  ConvertTo-Json $event -Compress
} finally {
  if ($log) { $log.Dispose() }
  if ($head) { $head.Dispose() }
  $hash.Dispose()
}
