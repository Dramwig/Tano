# SPDX-License-Identifier: Apache-2.0
# Exclusive to the disposable desktop fixture. No account, network, task,
# gateway port, file write or generated module dialogs are accepted.
param([int]$HostPid)
$ErrorActionPreference = 'Stop'
$expected = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../../../artifacts/adr5-c6/withdrawal.exe')).Path
$proc = Get-Process -Id $HostPid
if ($proc.Path -ne $expected) { throw 'Unexpected desktop binary' }
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;public class ModuleGrant { [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint msg, int w, int l); }'
$desktop = [Windows.Automation.AutomationElement]::RootElement
$mine = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ProcessIdProperty,$HostPid)
$end = [DateTime]::UtcNow.AddMinutes(5)
while (!$proc.HasExited -and [DateTime]::UtcNow -lt $end) {
    foreach ($win in $desktop.FindAll([Windows.Automation.TreeScope]::Children,$mine)) {
        if ($win.Current.Name -ne '同页 · 原生模块授权') { continue }
        $parts = $win.FindAll([Windows.Automation.TreeScope]::Descendants,[Windows.Automation.Condition]::TrueCondition)
        $text = ($parts | ForEach-Object { $_.Current.Name }) -join ' '
        if ($text -notmatch '是否重新启用以下模块？\s+(tano\.(?:plans|mail|models|workspace|agent-harness|agent-gateway|model-gateway|models-extensions|execution|git|ssh|import))\s+' -or
            !$text.Contains('作用域：tano.document-workbench:device')) { throw 'Unexpected fixture permission' }
        $id = $Matches[1]
        foreach ($part in $parts) {
            if ($part.Current.Name -eq '重新启用' -and $part.Current.ClassName -eq 'CCPushButton') {
                $handle = $part.Current.NativeWindowHandle
                if (!$handle -or $part.Current.ProcessId -ne $HostPid -or $proc.HasExited) { throw 'Unexpected button' }
                if (![ModuleGrant]::PostMessage([IntPtr]$handle,0x00F5,0,0)) { throw 'Cannot click' }
                Write-Output "Native re-enable $id"
                break
            }
        }
    }
    Start-Sleep -Milliseconds 150
}
