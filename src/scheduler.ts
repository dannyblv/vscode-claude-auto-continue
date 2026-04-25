import * as vscode from 'vscode';
import * as cp from 'child_process';
import { LimitInfo } from './sessionWatcher';
import { StatusBarManager } from './statusBar';
import { computeSendTime } from './timeParser';

export class Scheduler implements vscode.Disposable {
  private timer: NodeJS.Timeout | undefined;
  private current: LimitInfo | undefined;

  constructor(private statusBar: StatusBarManager) {}

  schedule(info: LimitInfo) {
    // A newer limit event replaces any existing one
    this.cancel(false);
    this.current = info;

    // Send 1 minute after the reset time so the session is definitely active
    const sendDate = computeSendTime(info.resetDate);
    this.statusBar.showCountdown(sendDate, info.preview);

    const delay = sendDate.getTime() - Date.now();
    if (delay <= 0) {
      void this.send(info);
      return;
    }

    this.timer = setTimeout(() => void this.send(info), delay);
  }

  showInfo() {
    if (!this.current) return;
    const { resetTimeDisplay, preview } = this.current;
    vscode.window
      .showInformationMessage(
        `I'm on it! I will send "continue" in the chat at ${resetTimeDisplay}`,
        { detail: `Continuing: "${preview}"`, modal: false },
        'Cancel'
      )
      .then((choice) => {
        if (choice === 'Cancel') this.cancel();
      });
  }

  cancel(clearBar = true) {
    clearTimeout(this.timer);
    this.current = undefined;
    if (clearBar) this.statusBar.clear();
  }

  private async send(info: LimitInfo) {
    this.statusBar.showSending();

    // Open the Claude Code chat for this session with "continue" pre-filled
    const uri = vscode.Uri.parse(
      `vscode://anthropic.claude-code/open?prompt=continue&session=${encodeURIComponent(info.sessionId)}`
    );

    try {
      await vscode.env.openExternal(uri);
    } catch {
      // openExternal may fail silently on some platforms; fall back to shell open
      openViaShell(uri.toString());
    }

    // Give VS Code time to come to the foreground and focus the chat input
    await sleep(1500);

    // Simulate Enter to submit the pre-filled "continue"
    await pressEnter();

    this.statusBar.clear();
    this.current = undefined;
  }

  dispose() {
    this.cancel();
  }
}

// ---------- platform helpers ----------

function openViaShell(uri: string) {
  if (process.platform === 'win32') {
    cp.exec(`start "" "${uri}"`);
  } else {
    cp.exec(`open "${uri}"`);
  }
}

async function pressEnter(): Promise<void> {
  return new Promise((resolve) => {
    let cmd: string;

    if (process.platform === 'darwin') {
      // Target VS Code specifically so we don't press Enter in the wrong app
      cmd = `osascript -e '
        tell application "Visual Studio Code" to activate
        delay 0.3
        tell application "System Events"
          tell process "Code"
            keystroke return
          end tell
        end tell'`;
    } else if (process.platform === 'win32') {
      // Bring VS Code to front, then send Enter
      cmd = `powershell -NoProfile -Command "
        $proc = Get-Process -Name 'Code' -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($proc) {
          Add-Type -TypeDefinition @'
            using System;
            using System.Runtime.InteropServices;
            public class W32 {
              [DllImport(\"user32.dll\")] public static extern bool SetForegroundWindow(IntPtr h);
            }
'@
          [W32]::SetForegroundWindow($proc.MainWindowHandle) | Out-Null
          Start-Sleep -Milliseconds 400
        }
        Add-Type -AssemblyName System.Windows.Forms
        [System.Windows.Forms.SendKeys]::SendWait('{ENTER}')"`;
    } else {
      // Linux fallback: xdotool (user must have it installed)
      cmd = `xdotool key Return`;
    }

    cp.exec(cmd, () => resolve());
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
