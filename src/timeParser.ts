// Matches "resets 5:50pm (Asia/Jerusalem)" anywhere in a string
const RESET_REGEX = /resets?\s+(\d{1,2}:\d{2}\s*(?:am|pm)?)\s*\(([^)]+)\)/i;

export interface RawLimitInfo {
  timeStr: string;
  timezone: string;
}

export function extractLimitInfo(text: string): RawLimitInfo | null {
  const match = RESET_REGEX.exec(text);
  if (!match) return null;
  return { timeStr: match[1].trim(), timezone: match[2].trim() };
}

/** Unix ms from a JSONL entry's quotaLimits.resetsAt (seconds or ms). */
export function extractQuotaResetsAt(data: unknown): number | undefined {
  const seen = new Set<unknown>();

  const walk = (node: unknown): number | undefined => {
    if (!node || typeof node !== 'object' || seen.has(node)) return;
    seen.add(node);
    const obj = node as Record<string, unknown>;
    const ql = obj['quotaLimits'];
    if (ql && typeof ql === 'object') {
      const resetsAt = (ql as Record<string, unknown>)['resetsAt'];
      if (typeof resetsAt === 'number' && Number.isFinite(resetsAt)) {
        return resetsAt < 1e12 ? resetsAt * 1000 : resetsAt;
      }
    }
    for (const value of Object.values(obj)) {
      if (value && typeof value === 'object') {
        const found = walk(value);
        if (found !== undefined) return found;
      }
    }
  };

  return walk(data);
}

export function parseResetTime(timeStr: string, timezone: string): Date | null {
  const match = timeStr.match(/(\d{1,2}):(\d{2})\s*(am|pm)?/i);
  if (!match) return null;

  let hours = parseInt(match[1], 10);
  const minutes = parseInt(match[2], 10);
  const ampm = match[3]?.toLowerCase();

  if (ampm === 'pm' && hours !== 12) hours += 12;
  if (ampm === 'am' && hours === 12) hours = 0;

  // Validate the IANA timezone string
  try {
    Intl.DateTimeFormat('en-US', { timeZone: timezone });
  } catch {
    return null;
  }

  const now = new Date();

  // Get today's date string in the target timezone (en-CA gives YYYY-MM-DD)
  const dateStr = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);

  // Build a UTC instant that is hours:minutes on dateStr, then correct for TZ offset.
  // Step 1: naively treat the target clock time as if it were UTC
  const naiveUTC = new Date(`${dateStr}T${pad(hours)}:${pad(minutes)}:00Z`);

  // Step 2: find what H:M naiveUTC maps to in the target timezone
  const tzParts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    hour: 'numeric',
    minute: 'numeric',
    hour12: false,
  }).formatToParts(naiveUTC);

  const tzH = parseInt(tzParts.find((p) => p.type === 'hour')!.value, 10);
  const tzM = parseInt(tzParts.find((p) => p.type === 'minute')!.value, 10);

  // Step 3: shift by the difference to land exactly on the target clock time
  const diffMs = ((hours - tzH) * 60 + (minutes - tzM)) * 60_000;
  let resetDate = new Date(naiveUTC.getTime() + diffMs);

  // If already in the past (can happen on midnight boundary), push to tomorrow
  if (resetDate.getTime() <= now.getTime()) {
    resetDate = new Date(resetDate.getTime() + 86_400_000);
  }

  return resetDate;
}

/** Returns the time at which "continue" should be sent: 1 minute after reset. */
export function computeSendTime(resetDate: Date): Date {
  return new Date(resetDate.getTime() + 60_000);
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}
