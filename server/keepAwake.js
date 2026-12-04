// Keeps a Windows PC awake while a check runs. A laptop (or any PC with a sleep timer) that falls asleep mid-check drops its
// network: portals then look slow or "unreachable" and the browser reports ERR_NETWORK_IO_SUSPENDED when taking photos.
// A real server does not sleep, so there this does nothing visible. Switch off with "keepAwake": false in config.json.
// Windows only; it starts a small PowerShell that asks Windows (SetThreadExecutionState) to stay awake until it is stopped,
// and it stops by itself if the tracker ends.
'use strict';
const { spawn } = require('child_process');

const NOTHING = { pid: 0, stop() {} };

function start() {
  if (process.platform !== 'win32') return NOTHING;
  const script = [
    "$sig = '[DllImport(\"kernel32.dll\")] public static extern uint SetThreadExecutionState(uint flags);'",
    'Add-Type -MemberDefinition $sig -Name Power -Namespace Win',
    '[void][Win.Power]::SetThreadExecutionState(2147483649)', // ES_CONTINUOUS (0x80000000) + ES_SYSTEM_REQUIRED (0x00000001)
    'while ($true) { Start-Sleep 20 }',
  ].join('; ');
  try {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { stdio: 'ignore', windowsHide: true });
    child.on('error', () => {}); // no PowerShell: the check simply runs without it
    return { pid: child.pid || 0, stop() { try { child.kill(); } catch { /* already gone */ } } };
  } catch { return NOTHING; }
}

module.exports = { start };
