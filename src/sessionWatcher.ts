import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import * as vscode from 'vscode';
import {
  extractLimitInfo,
  extractQuotaResetsAt,
  parseResetTime,
} from './timeParser';

export interface LimitInfo {
  sessionId: string;
  resetDate: Date;
  resetTimeDisplay: string;
  preview: string;
}

type OnLimitDetected = (info: LimitInfo) => void;

const PROJECTS_DIR = path.join(os.homedir(), '.claude', 'projects');
const SESSION_JSONL =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jsonl$/i;
const SCAN_WINDOW = 300;
const STALE_MS = 2 * 60 * 1000;

const processed = new Set<string>();

export class SessionWatcher implements vscode.Disposable {
  private watcher: fs.FSWatcher | undefined;

  constructor(private onLimitDetected: OnLimitDetected) {}

  start() {
    if (!fs.existsSync(PROJECTS_DIR)) return;
    this.scanExisting();
    this.watch();
  }

  private scanExisting() {
    let best: { info: LimitInfo; mtime: number } | undefined;

    let projectDirs: fs.Dirent[];
    try {
      projectDirs = fs.readdirSync(PROJECTS_DIR, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of projectDirs) {
      if (!entry.isDirectory()) continue;
      const dir = path.join(PROJECTS_DIR, entry.name);
      let names: string[];
      try {
        names = fs.readdirSync(dir);
      } catch {
        continue;
      }
      for (const name of names) {
        if (!SESSION_JSONL.test(name)) continue;
        const fullPath = path.join(dir, name);
        const info = this.findLimit(fullPath);
        if (!info) continue;
        let mtime = 0;
        try {
          mtime = fs.statSync(fullPath).mtimeMs;
        } catch {
          /* keep 0 */
        }
        if (!best || mtime > best.mtime) best = { info, mtime };
      }
    }

    if (best) this.onLimitDetected(best.info);
  }

  private watch() {
    try {
      this.watcher = fs.watch(
        PROJECTS_DIR,
        { recursive: true },
        (_event, filename) => {
          if (!filename || !SESSION_JSONL.test(path.basename(filename))) return;
          const fullPath = path.join(PROJECTS_DIR, filename);
          if (path.dirname(path.dirname(fullPath)) !== PROJECTS_DIR) return;
          this.checkFile(fullPath);
        }
      );
    } catch {
      // PROJECTS_DIR may not exist yet if Claude Code was never run
    }
  }

  private checkFile(filePath: string) {
    const info = this.findLimit(filePath);
    if (info) this.onLimitDetected(info);
  }

  private findLimit(filePath: string): LimitInfo | undefined {
    let content: string;
    try {
      content = fs.readFileSync(filePath, 'utf-8');
    } catch {
      return;
    }

    const lines = content.trim().split('\n').filter(Boolean);
    if (lines.length === 0) return;

    const sessionId = path.basename(filePath, '.jsonl');
    const window = lines.slice(-SCAN_WINDOW);

    for (let i = window.length - 1; i >= 0; i--) {
      let data: unknown;
      try {
        data = JSON.parse(window[i]);
      } catch {
        continue;
      }

      const reset = resolveReset(data);
      if (!reset) continue;
      if (reset.date.getTime() + STALE_MS < Date.now()) continue;

      const key = `${filePath}:${reset.date.getTime()}`;
      if (processed.has(key)) return;
      processed.add(key);
      setTimeout(() => processed.delete(key), 6 * 60 * 60 * 1000);

      return {
        sessionId: extractSessionId(data) ?? sessionId,
        resetDate: reset.date,
        resetTimeDisplay: reset.display,
        preview: findLastUserMessage(lines),
      };
    }
  }

  dispose() {
    this.watcher?.close();
  }
}

function resolveReset(
  data: unknown
): { date: Date; display: string } | undefined {
  const resetsAt = extractQuotaResetsAt(data);
  const limitInfo = extractLimitInfo(JSON.stringify(data));

  if (resetsAt !== undefined) {
    const date = new Date(resetsAt);
    if (Number.isNaN(date.getTime())) return;
    const display = limitInfo
      ? `${limitInfo.timeStr} (${limitInfo.timezone})`
      : date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    return { date, display };
  }

  if (!limitInfo) return;
  const entryMs = entryTimestamp(data);
  if (entryMs !== undefined && Date.now() - entryMs > 6 * 60 * 60 * 1000) {
    return;
  }
  const date = parseResetTime(limitInfo.timeStr, limitInfo.timezone);
  if (!date) return;
  return {
    date,
    display: `${limitInfo.timeStr} (${limitInfo.timezone})`,
  };
}

function entryTimestamp(data: unknown): number | undefined {
  if (!data || typeof data !== 'object') return;
  const ts = (data as Record<string, unknown>)['timestamp'];
  if (typeof ts !== 'string') return;
  const ms = Date.parse(ts);
  return Number.isNaN(ms) ? undefined : ms;
}

// ---------- helpers ----------

function extractSessionId(data: unknown): string | undefined {
  if (data && typeof data === 'object') {
    const obj = data as Record<string, unknown>;
    if (typeof obj['sessionId'] === 'string') return obj['sessionId'];
  }
  return undefined;
}

function getTextFromEntry(data: unknown): string {
  if (!data || typeof data !== 'object') return '';
  const obj = data as Record<string, unknown>;

  // Walk common content shapes
  for (const key of ['content', 'text', 'error', 'result']) {
    const val = obj[key];
    if (typeof val === 'string') return val;
    if (Array.isArray(val)) {
      return val
        .map((c) => (c && typeof c === 'object' ? (c as any).text ?? '' : ''))
        .join(' ');
    }
  }

  // Recurse into 'message' field (Claude Code wraps in { message: { role, content } })
  if (obj['message']) return getTextFromEntry(obj['message']);

  return '';
}

function findLastUserMessage(lines: string[]): string {
  for (let i = lines.length - 2; i >= 0; i--) {
    try {
      const data = JSON.parse(lines[i]) as Record<string, unknown>;
      const isUser =
        data['type'] === 'user' ||
        data['role'] === 'user' ||
        (data['message'] &&
          typeof data['message'] === 'object' &&
          (data['message'] as any)['role'] === 'user');

      if (isUser) {
        const text = getTextFromEntry(data).trim();
        if (text) return text.length > 60 ? text.slice(0, 57) + '...' : text;
      }
    } catch {
      /* skip malformed lines */
    }
  }
  return 'your last conversation';
}
