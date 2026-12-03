# This file is published as a static asset at:
#   https://machine-memory.jfa.dev/init-mcp.ps1
#
# MCP-only counterpart to `machine-memory init --mcp`.
# Creates or replaces the managed machine-memory block in ./AGENTS.md so agents
# that only have the remote MCP server (no CLI) follow the same workflow.
#
# Usage:
#   irm https://machine-memory.jfa.dev/init-mcp.ps1 | iex
#
# Environment:
#   MACHINE_MEMORY_AGENTS_MD  Path to write (default AGENTS.md).
#                             Absolute or relative to the current directory.

$ErrorActionPreference = "Stop"

$target = if ($env:MACHINE_MEMORY_AGENTS_MD) { $env:MACHINE_MEMORY_AGENTS_MD } else { "AGENTS.md" }
if ([System.IO.Path]::IsPathRooted($target)) {
  $agentsMd = $target
} else {
  $agentsMd = Join-Path (Get-Location) $target
}

# Managed block must stay in sync with agentsMdContent("mcp") in
# cli/src/cli/commands/agents-md-content.ts (base64 payload below).
$memoryBlockB64 = @'
PCEtLSBtYWNoaW5lLW1lbW9yeTpzdGFydCAtLT4KPCEtLSBtYWNoaW5lLW1lbW9yeTp2ZXJzaW9u
IDcgbWNwIC0tPgojIyBQcm9qZWN0IG1lbW9yeQoKVGhpcyByZXBvc2l0b3J5IGtlZXBzIGR1cmFi
bGUgcHJvamVjdCBrbm93bGVkZ2UgaW4gYG1hY2hpbmUtbWVtb3J5YCwgcmVhY2hlZCB0aHJvdWdo
IGl0cyBNQ1AgdG9vbHMsIG5vdCBhIENMSS4gRXZlcnkgdG9vbCB0YWtlcyBgcmVwb3NpdG9yeWA6
IHRoZSBzbHVnIGluIGAuYWdlbnRzL21hY2hpbmUtbWVtb3J5Lmpzb25gLCBvciB3aXRob3V0IHRo
YXQgZmlsZSB0aGUgb3JpZ2luIHJlbW90ZSdzIHBhdGgsIHN1Y2ggYXMgYG93bmVyL25hbWVgLiBD
aGVjayBpdCB3aXRoIGBsaXN0X3JlcG9zaXRvcmllc2AgYmVmb3JlIHRoZSBmaXJzdCB3cml0ZTog
YSB3cm9uZyBzbHVnIHJlYWRzIGFzIGVtcHR5IGFuZCB3cml0ZXMgdG8gYSBuZXcgcmVwb3NpdG9y
eS4KCi0gQmVmb3JlIGNoYW5naW5nIGNvZGUsIHNjYW4gb25jZSBhbmQgcmVhZCB0aGUgcmVjb3Jk
cyB0aGF0IGJlYXIgb24gdGhlIHRhc2s6IGBtZW1vcnlfc3VnZ2VzdGAgd2l0aCBgeyByZXBvc2l0
b3J5LCBmaWxlcyB9YCBmb3Iga25vd24gZmlsZXMsIG9yIGBtZW1vcnlfcXVlcnlgIHdpdGggYHsg
cmVwb3NpdG9yeSwgcXVlcnkgfWAgZm9yIGEgdG9waWMgb3IgYSB0YXNrIHRoYXQgdG91Y2hlcyBu
byBmaWxlczsgdGhlbiBgbWVtb3J5X2dldGAgd2l0aCB0aGVpciBgaWRzYC4gUmVzdWx0cyBhcmUg
Y2FuZGlkYXRlczoganVkZ2UgdGhlbSBieSBgbWF0Y2hfc3RyZW5ndGhgLCBhbmQgIm5vdGhpbmcg
cmVsZXZhbnQiIGlzIGEgdmFsaWQgb3V0Y29tZS4KLSBXaGVuIHRoZSB1c2VyJ3MgaW5zdHJ1Y3Rp
b24gY29udHJhZGljdHMgYSBzdG9yZWQgcmVjb3JkLCBmb2xsb3cgdGhlIHVzZXIgYW5kIHVwZGF0
ZSB0aGUgcmVjb3JkLgotIFdyaXRlIG9uZSBmYWN0IHBlciByZWNvcmQsIHN0YXJ0IGl0IHdpdGgg
dGhlIGNvbW1hbmQsIHBhdGggb3IgaWRlbnRpZmllciBpdCBpcyBhYm91dCwgYW5kIG5hbWUgaXRz
IHNvdXJjZXMgaW4gYHJlZnNgLiBTdG9yZSBkZWNpc2lvbnMsIGNvbnN0cmFpbnRzLCBwcmVmZXJl
bmNlcywgcmVmZXJlbmNlcyBhbmQgZ290Y2hhcy4gUHV0IGRlbGl2ZXJ5IHN0YXRlIGluIG9uZSBg
c3RhdHVzYCByZWNvcmQgd2l0aCBgZXhwaXJlc19hZnRlcl9kYXlzYC4gTGVhdmUgb3V0IHBpeGVs
IHZhbHVlcywgVUkgc3RhdGUgYW5kIGRlcGxveSBvdXRjb21lcywgYW5kIHB1dCBmYWN0cyBhYm91
dCBvbmUgbWFjaGluZSBpbiB0aGF0IG1hY2hpbmUncyBndWlkYW5jZSBmaWxlLgotIENoZWNrIHNp
emUgYmVmb3JlIHdyaXRpbmc6IGBtZW1vcnlfc2l6ZWAgd2l0aCB0aGUgY29udGVudCwgdGFncyBh
bmQgY29udGV4dC4KLSBDaGFuZ2UgYSByZWNvcmQgd2l0aCBgbWVtb3J5X3VwZGF0ZWAgKGBpZGAg
YW5kIHRoZSB3aG9sZSBuZXcgYGNvbnRlbnRgKS4gSXQgcmVwbGFjZXMgdGhlIGNvbnRlbnQsIHNv
IHJlYWQgdGhlIHJlY29yZCBmaXJzdCBhbmQga2VlcCB0aGUgZGV0YWlscyB0aGF0IHN0aWxsIGhv
bGQuIE9taXQgYGNvbnRlbnRgIHRvIGNoYW5nZSBvbmx5IHRhZ3MsIHR5cGUgb3IgY2VydGFpbnR5
LiBDcmVhdGUgb25lIHdpdGggYG1lbW9yeV9hZGRgIGFuZCBgdXBzZXJ0X21hdGNoYCwgd2hpY2gg
dXBkYXRlcyBhIHN0cm9uZyBtYXRjaCBpbnN0ZWFkIG9mIGFkZGluZyBhIGR1cGxpY2F0ZS4KLSBX
aGVuIGEgd3JpdGUgcmVwb3J0cyBgZHJvcHBlZGAgb3IgYHJldmlld19jYW5kaWRhdGVzYCwgcmVz
dG9yZSBkZXRhaWxzIGRyb3BwZWQgYnkgbWlzdGFrZSwgYW5kIHVwZGF0ZSBvciBkZXByZWNhdGUg
dGhlIGxpc3RlZCByZWNvcmRzIHRoYXQgcmVseSBvbiB3aGF0IHlvdSBjaGFuZ2VkLgotIGBjZXJ0
YWludHk6IHZlcmlmaWVkYCByZXF1aXJlcyBgZXZpZGVuY2VgOiBgdXNlcl9yZXF1aXJlbWVudGAs
IGBvYnNlcnZlZF9pbXBsZW1lbnRhdGlvbmAsIGB2ZXJpZmllZF9tZWNoYW5pc21gIG9yIGB0ZXN0
ZWRfYmVoYXZpb3JgLiBSZWFkaW5nIHRoZSBjb2RlIHByb3ZlcyBvbmx5IGBvYnNlcnZlZF9pbXBs
ZW1lbnRhdGlvbmAuCi0gV2hlbiBkZWxlZ2F0aW5nLCBzY2FuIG9uY2UgYW5kIHBhc3MgdGhlIHJl
Y29yZCBpZHMgdG8gY2hpbGQgYWdlbnRzLiBDaGlsZHJlbiByZXR1cm4gZmluZGluZ3Mgd2l0aCB0
aGVpciBldmlkZW5jZTsgdGhlIHBhcmVudCB3cml0ZXMgdGhlbS4KLSBCZWZvcmUgdGhlIGZpbmFs
IHJlc3BvbnNlLCBsaXN0IHRoaXMgdGFzaydzIHdyaXRlcyB3aXRoIGBtZW1vcnlfbGlzdGAgYW5k
IHRoZSByZWNvcmRzIGZvciB0aGUgdG91Y2hlZCBmaWxlcyB3aXRoIGBtZW1vcnlfc3VnZ2VzdGAs
IHRoZW4gYWRkLCB1cGRhdGUgb3IgZGVwcmVjYXRlIHJlY29yZHMgZm9yIHdoYXQgdGhlIHRhc2sg
ZXN0YWJsaXNoZWQuCgpQcm9qZWN0IHByZWZlcmVuY2U6IHJlcGxhY2Ugb2Jzb2xldGUgc3lzdGVt
cyB3aGVuIHByYWN0aWNhbDsgcHJlc2VydmUgYmFja3dhcmRzIGNvbXBhdGliaWxpdHkgb25seSB3
aGVuIGl0IGlzIGV4cGxpY2l0bHkgcmVxdWlyZWQuCjwhLS0gbWFjaGluZS1tZW1vcnk6ZW5kIC0t
Pg==

'@

$cleanB64 = $memoryBlockB64 -replace '\s', ''
try {
  $managedBlock = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($cleanB64))
} catch {
  throw "machine-memory init-mcp: could not decode managed AGENTS.md block. $_"
}
if (-not $managedBlock.EndsWith("`n")) {
  $managedBlock += "`n"
}

$startMarker = '<!-- machine-memory:start -->'
$endMarker = '<!-- machine-memory:end -->'

if (Test-Path -LiteralPath $agentsMd -PathType Leaf) {
  $existing = [System.IO.File]::ReadAllText($agentsMd)
  $action = 'Updated'
} else {
  $existing = ''
  $action = 'Created'
  $parentDir = Split-Path -Parent $agentsMd
  if ($parentDir -and -not (Test-Path -LiteralPath $parentDir)) {
    New-Item -ItemType Directory -Force -Path $parentDir | Out-Null
  }
}

$s = $existing.IndexOf($startMarker)
$e = if ($s -ge 0) { $existing.IndexOf($endMarker, $s) } else { -1 }
if ($s -ge 0 -and $e -ge 0) {
  $after = $existing.Substring($e + $endMarker.Length)
  $out = $existing.Substring(0, $s) + $managedBlock.TrimEnd("`r", "`n") + "`n"
  if ($after) {
    $out += $after.TrimStart("`r", "`n")
    if (-not $out.EndsWith("`n")) {
      $out += "`n"
    }
  }
} else {
  $body = $existing.TrimEnd()
  $managedTrimmed = $managedBlock.TrimEnd("`r", "`n")
  if ($body) {
    $out = "$body`n`n$managedTrimmed`n"
  } else {
    $out = "$managedTrimmed`n"
  }
}

$utf8NoBom = New-Object System.Text.UTF8Encoding $false
[System.IO.File]::WriteAllText($agentsMd, $out, $utf8NoBom)

Write-Host "$action $agentsMd"
Write-Host "Backend  mcp (MCP tools; no CLI)"
Write-Host "Next     connect an OAuth MCP client to https://<worker-url>/mcp"
Write-Host "Docs     https://machine-memory.jfa.dev/docs/mcp/init"
