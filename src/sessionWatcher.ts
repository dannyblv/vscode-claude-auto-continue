import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import * as vscode from 'vscode';
import { extractLimitInfo, parseResetTime } from './timeParser';

export interface LimitInfo {
  sessionId: string;
  resetDate: Date;
  resetTimeDisplay: string;
  preview: string;
}

type OnLimitDetected = (info: LimitInfo) => void;

const PROJECTS_DIR = path.join(os.homedir(), '.claude', 'projects');

// Debounce map: sessionId -> last processed line count, to avoid re-triggering
const processed = new Set<string>();

export class SessionWatcher implements vscode.Disposable {
  private watcher: fs.FSWatcher | undefined;

  constructor(private onLimitDetected: OnLimitDetected) {}

  start() {
    if (!fs.existsSync(PROJECTS_DIR)) return;
    this.watch();
  }

  private watch() {
    try {
      // recursive: true works on macOS and Windows (not Linux, but Claude Code
      // is only officially supported on macOS and Windows anyway)
      this.watcher = fs.watch(
        PROJECTS_DIR,
        { recursive: true },
        (_event, filename) => {
          if (!filename || !filename.endsWith('.jsonl')) return;
          const fullPath = path.join(PROJECTS_DIR, filename);
          this.checkFile(fullPath);
        }
      );
    } catch {
      // PROJECTS_DIR may not exist yet if Claude Code was never run
    }
  }

  private checkFile(filePath: string) {
    let content: string;
    try {
      content = fs.readFileSync(filePath, 'utf-8');
    } catch {
      return;
    }

    const lines = content.trim().split('\n').filter(Boolean);
    if (lines.length === 0) return;

    // Only inspect the last few lines — the limit message is always appended last
    const recentLines = lines.slice(-5);

    for (const line of recentLines) {
      let data: unknown;
      try {
        data = JSON.parse(line);
      } catch {
        continue;
      }

      // Stringify the whole entry so we catch the message regardless of nesting
      const raw = JSON.stringify(data);
      const limitInfo = extractLimitInfo(raw);
      if (!limitInfo) continue;

      // Deduplicate: key on file path + reset time string
      const key = `${filePath}:${limitInfo.timeStr}`;
      if (processed.has(key)) return;
      processed.add(key);
      // Expire the dedup key after 6 hours so it can re-trigger tomorrow
      setTimeout(() => processed.delete(key), 6 * 60 * 60 * 1000);

      const resetDate = parseResetTime(limitInfo.timeStr, limitInfo.timezone);
      if (!resetDate) return;

      const sessionId = extractSessionId(data) ?? path.basename(filePath, '.jsonl');
      const preview = findLastUserMessage(lines);

      this.onLimitDetected({
        sessionId,
        resetDate,
        resetTimeDisplay: `${limitInfo.timeStr} (${limitInfo.timezone})`,
        preview,
      });
      return;
    }
  }

  dispose() {
    this.watcher?.close();
  }
}

// ---------- helpers ----------

function extractSessionId(data: unknown): string | undefined {
  if (data && typeof data === 'object') {
    const obj = data as Record<string, unknown>;
    if (typeof obj['sessionId'] === 'string') return obj['sessionId'];
    if (typeof obj['uuid'] === 'string') return obj['uuid'];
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
