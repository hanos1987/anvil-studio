# Windows: start the Anvil Studio backend agent. Edit the values, then run:
#   powershell -ExecutionPolicy Bypass -File start-backend.ps1
# To start it at login, make a Task Scheduler task that runs this script.
$env:AGENT_TOKEN = "paste-the-same-value-as-BACKEND_TOKEN"
# 127.0.0.1 if Studio runs on this PC; otherwise your Tailscale IP: (tailscale ip -4).Trim()
$env:HOST = "127.0.0.1"
$env:PORT = "4747"
$env:ALLOW_SCRIPTS = "0"
# $env:BLENDER_PATH = "C:\Program Files\Blender Foundation\Blender 4.5\blender.exe"
Set-Location (Join-Path $PSScriptRoot "..\backend")
node agent.js
