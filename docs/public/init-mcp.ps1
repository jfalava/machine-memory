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
IDcgbWNwIC0tPgoKIyMgUHJvamVjdCBtZW1vcnkKClRoaXMgcmVwb3NpdG9yeSBrZWVwcyBkdXJh
YmxlIHByb2plY3Qga25vd2xlZGdlIGluIGBtYWNoaW5lLW1lbW9yeWAsIHJlYWNoZWQgdGhyb3Vn
aCBpdHMgTUNQIHRvb2xzLCBub3QgYSBDTEkuIEV2ZXJ5IHRvb2wgdGFrZXMgYHJlcG9zaXRvcnlg
OiB0aGUgc2x1ZyBpbiBgLmFnZW50cy9tYWNoaW5lLW1lbW9yeS5qc29uYCwgb3Igd2l0aG91dCB0
aGF0IGZpbGUgdGhlIG9yaWdpbiByZW1vdGUncyBwYXRoLCBzdWNoIGFzIGBvd25lci9uYW1lYC4g
Q2hlY2sgaXQgd2l0aCBgbGlzdF9yZXBvc2l0b3JpZXNgIGJlZm9yZSB0aGUgZmlyc3Qgd3JpdGU6
IGEgd3Jvbmcgc2x1ZyByZWFkcyBhcyBlbXB0eSBhbmQgd3JpdGVzIHRvIGEgbmV3IHJlcG9zaXRv
cnkuCgotIEJlZm9yZSBjaGFuZ2luZyBjb2RlLCBzY2FuIG9uY2UgYW5kIHJlYWQgdGhlIHJlY29y
ZHMgdGhhdCBiZWFyIG9uIHRoZSB0YXNrOiBgbWVtb3J5X3N1Z2dlc3RgIHdpdGggYHsgcmVwb3Np
dG9yeSwgZmlsZXMgfWAgZm9yIGtub3duIGZpbGVzLCBvciBgbWVtb3J5X3F1ZXJ5YCB3aXRoIGB7
IHJlcG9zaXRvcnksIHF1ZXJ5IH1gIGZvciBhIHRvcGljIG9yIGEgdGFzayB0aGF0IHRvdWNoZXMg
bm8gZmlsZXM7IHRoZW4gYG1lbW9yeV9nZXRgIHdpdGggdGhlaXIgYGlkc2AuIFJlc3VsdHMgYXJl
IGNhbmRpZGF0ZXM6IGp1ZGdlIHRoZW0gYnkgYG1hdGNoX3N0cmVuZ3RoYCwgYW5kICJub3RoaW5n
IHJlbGV2YW50IiBpcyBhIHZhbGlkIG91dGNvbWUuCi0gV2hlbiB0aGUgdXNlcidzIGluc3RydWN0
aW9uIGNvbnRyYWRpY3RzIGEgc3RvcmVkIHJlY29yZCwgZm9sbG93IHRoZSB1c2VyIGFuZCB1cGRh
dGUgdGhlIHJlY29yZC4KLSBXcml0ZSBvbmUgZmFjdCBwZXIgcmVjb3JkLCBzdGFydCBpdCB3aXRo
IHRoZSBjb21tYW5kLCBwYXRoIG9yIGlkZW50aWZpZXIgaXQgaXMgYWJvdXQsIGFuZCBuYW1lIGl0
cyBzb3VyY2VzIGluIGByZWZzYC4gU3RvcmUgZGVjaXNpb25zLCBjb25zdHJhaW50cywgcHJlZmVy
ZW5jZXMsIHJlZmVyZW5jZXMgYW5kIGdvdGNoYXMuIFB1dCBkZWxpdmVyeSBzdGF0ZSBpbiBvbmUg
YHN0YXR1c2AgcmVjb3JkIHdpdGggYGV4cGlyZXNfYWZ0ZXJfZGF5c2AuIExlYXZlIG91dCBwaXhl
bCB2YWx1ZXMsIFVJIHN0YXRlIGFuZCBkZXBsb3kgb3V0Y29tZXMsIGFuZCBwdXQgZmFjdHMgYWJv
dXQgb25lIG1hY2hpbmUgaW4gdGhhdCBtYWNoaW5lJ3MgZ3VpZGFuY2UgZmlsZS4KLSBDaGVjayBz
aXplIGJlZm9yZSB3cml0aW5nOiBgbWVtb3J5X3NpemVgIHdpdGggdGhlIGNvbnRlbnQsIHRhZ3Mg
YW5kIGNvbnRleHQuCi0gQ2hhbmdlIGEgcmVjb3JkIHdpdGggYG1lbW9yeV91cGRhdGVgIChgaWRg
IGFuZCB0aGUgd2hvbGUgbmV3IGBjb250ZW50YCkuIEl0IHJlcGxhY2VzIHRoZSBjb250ZW50LCBz
byByZWFkIHRoZSByZWNvcmQgZmlyc3QgYW5kIGtlZXAgdGhlIGRldGFpbHMgdGhhdCBzdGlsbCBo
b2xkLiBPbWl0IGBjb250ZW50YCB0byBjaGFuZ2Ugb25seSB0YWdzLCB0eXBlIG9yIGNlcnRhaW50
eS4gQ3JlYXRlIG9uZSB3aXRoIGBtZW1vcnlfYWRkYCBhbmQgYHVwc2VydF9tYXRjaGAsIHdoaWNo
IHVwZGF0ZXMgYSBzdHJvbmcgbWF0Y2ggaW5zdGVhZCBvZiBhZGRpbmcgYSBkdXBsaWNhdGUuCi0g
V2hlbiBhIHdyaXRlIHJlcG9ydHMgYGRyb3BwZWRgIG9yIGByZXZpZXdfY2FuZGlkYXRlc2AsIHJl
c3RvcmUgZGV0YWlscyBkcm9wcGVkIGJ5IG1pc3Rha2UsIGFuZCB1cGRhdGUgb3IgZGVwcmVjYXRl
IHRoZSBsaXN0ZWQgcmVjb3JkcyB0aGF0IHJlbHkgb24gd2hhdCB5b3UgY2hhbmdlZC4KLSBgY2Vy
dGFpbnR5OiB2ZXJpZmllZGAgcmVxdWlyZXMgYGV2aWRlbmNlYDogYHVzZXJfcmVxdWlyZW1lbnRg
LCBgb2JzZXJ2ZWRfaW1wbGVtZW50YXRpb25gLCBgdmVyaWZpZWRfbWVjaGFuaXNtYCBvciBgdGVz
dGVkX2JlaGF2aW9yYC4gUmVhZGluZyB0aGUgY29kZSBwcm92ZXMgb25seSBgb2JzZXJ2ZWRfaW1w
bGVtZW50YXRpb25gLgotIFdoZW4gZGVsZWdhdGluZywgc2NhbiBvbmNlIGFuZCBwYXNzIHRoZSBy
ZWNvcmQgaWRzIHRvIGNoaWxkIGFnZW50cy4gQ2hpbGRyZW4gcmV0dXJuIGZpbmRpbmdzIHdpdGgg
dGhlaXIgZXZpZGVuY2U7IHRoZSBwYXJlbnQgd3JpdGVzIHRoZW0uCi0gQmVmb3JlIHRoZSBmaW5h
bCByZXNwb25zZSwgbGlzdCB0aGlzIHRhc2sncyB3cml0ZXMgd2l0aCBgbWVtb3J5X2xpc3RgIGFu
ZCB0aGUgcmVjb3JkcyBmb3IgdGhlIHRvdWNoZWQgZmlsZXMgd2l0aCBgbWVtb3J5X3N1Z2dlc3Rg
LCB0aGVuIGFkZCwgdXBkYXRlIG9yIGRlcHJlY2F0ZSByZWNvcmRzIGZvciB3aGF0IHRoZSB0YXNr
IGVzdGFibGlzaGVkLgoKUHJvamVjdCBwcmVmZXJlbmNlOiByZXBsYWNlIG9ic29sZXRlIHN5c3Rl
bXMgd2hlbiBwcmFjdGljYWw7IHByZXNlcnZlIGJhY2t3YXJkcyBjb21wYXRpYmlsaXR5IG9ubHkg
d2hlbiBpdCBpcyBleHBsaWNpdGx5IHJlcXVpcmVkLgo8IS0tIG1hY2hpbmUtbWVtb3J5OmVuZCAt
LT4=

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
