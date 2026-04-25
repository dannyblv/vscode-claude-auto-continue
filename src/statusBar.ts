import * as vscode from 'vscode';

export class StatusBarManager implements vscode.Disposable {
  private item: vscode.StatusBarItem;
  private ticker: NodeJS.Timeout | undefined;

  constructor() {
    this.item = vscode.window.createStatusBarItem(
      vscode.StatusBarAlignment.Right,
      100
    );
    this.item.command = 'claude-continue.showStatus';
  }

  showCountdown(resetDate: Date, preview: string) {
    clearInterval(this.ticker);
    this.ticker = setInterval(() => this.tick(resetDate, preview), 1000);
    this.tick(resetDate, preview);
    this.item.show();
  }

  private tick(resetDate: Date, preview: string) {
    const ms = resetDate.getTime() - Date.now();
    if (ms <= 0) {
      this.showSending();
      return;
    }

    const totalSecs = Math.floor(ms / 1000);
    const mins = Math.floor(totalSecs / 60);
    const secs = totalSecs % 60;
    const countdown =
      mins > 0 ? `${mins}m ${String(secs).padStart(2, '0')}s` : `${secs}s`;

    this.item.text = `$(clock) Claude resumes in ${countdown}`;
    this.item.tooltip = new vscode.MarkdownString(
      `**Claude Continue**\n\nWill send \`continue\` at ${resetDate.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}\n\nContinuing: _${preview}_\n\nClick for details`
    );
    this.item.backgroundColor = new vscode.ThemeColor(
      'statusBarItem.warningBackground'
    );
  }

  showSending() {
    clearInterval(this.ticker);
    this.item.text = '$(sync~spin) Sending continue…';
    this.item.backgroundColor = undefined;
    this.item.tooltip = 'Claude Continue: opening chat and sending "continue"';
    this.item.show();
  }

  clear() {
    clearInterval(this.ticker);
    this.item.hide();
  }

  dispose() {
    clearInterval(this.ticker);
    this.item.dispose();
  }
}
