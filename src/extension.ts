import * as vscode from 'vscode';
import { SessionWatcher } from './sessionWatcher';
import { StatusBarManager } from './statusBar';
import { Scheduler } from './scheduler';

export function activate(context: vscode.ExtensionContext) {
  const statusBar = new StatusBarManager();
  const scheduler = new Scheduler(statusBar);
  const watcher = new SessionWatcher((info) => scheduler.schedule(info));

  context.subscriptions.push(
    vscode.commands.registerCommand('claude-continue.showStatus', () =>
      scheduler.showInfo()
    ),
    vscode.commands.registerCommand('claude-continue.cancel', () =>
      scheduler.cancel()
    ),
    watcher,
    scheduler,
    statusBar
  );

  watcher.start();
}

export function deactivate() {}
