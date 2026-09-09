import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  extractLimitInfo,
  extractQuotaResetsAt,
  parseResetTime,
  computeSendTime,
} from '../timeParser';

// ---------------------------------------------------------------------------
// extractLimitInfo
// ---------------------------------------------------------------------------
describe('extractLimitInfo', () => {
  it('parses the canonical limit message', () => {
    const msg = "You've hit your limit · resets 5:50pm (Asia/Jerusalem)";
    const result = extractLimitInfo(msg);
    assert.ok(result, 'should return a result');
    assert.equal(result.timeStr, '5:50pm');
    assert.equal(result.timezone, 'Asia/Jerusalem');
  });

  it('parses when embedded in a JSON-stringified JSONL entry', () => {
    const raw = JSON.stringify({
      type: 'assistant',
      message: { content: "You've hit your limit · resets 5:50pm (Asia/Jerusalem)" },
    });
    const result = extractLimitInfo(raw);
    assert.ok(result, 'should find the limit info inside JSON');
    assert.equal(result.timeStr, '5:50pm');
    assert.equal(result.timezone, 'Asia/Jerusalem');
  });

  it('returns null for unrelated text', () => {
    assert.equal(extractLimitInfo('hello world'), null);
  });

  it('returns null for empty string', () => {
    assert.equal(extractLimitInfo(''), null);
  });

  it('parses session-limit wording with a middle dot', () => {
    const msg = "You've hit your session limit · resets 4:10am (America/Toronto)";
    const result = extractLimitInfo(msg);
    assert.ok(result);
    assert.equal(result.timeStr, '4:10am');
    assert.equal(result.timezone, 'America/Toronto');
  });

  it('handles "reset" (no s) variant', () => {
    const result = extractLimitInfo("limit reset 9:00am (America/New_York)");
    assert.ok(result);
    assert.equal(result.timeStr, '9:00am');
    assert.equal(result.timezone, 'America/New_York');
  });
});

describe('extractQuotaResetsAt', () => {
  it('reads unix seconds from a nested quotaLimits object', () => {
    const ms = extractQuotaResetsAt({
      type: 'assistant',
      quotaLimits: { status: 'rejected', resetsAt: 1788941400 },
    });
    assert.equal(ms, 1788941400 * 1000);
  });

  it('reads already-millisecond timestamps as-is', () => {
    const ms = extractQuotaResetsAt({
      message: { quotaLimits: { resetsAt: 1788941400000 } },
    });
    assert.equal(ms, 1788941400000);
  });

  it('returns undefined when quotaLimits is absent', () => {
    assert.equal(extractQuotaResetsAt({ type: 'assistant' }), undefined);
  });
});

// ---------------------------------------------------------------------------
// parseResetTime
// ---------------------------------------------------------------------------
describe('parseResetTime', () => {
  it('returns a valid Date for 5:50pm Asia/Jerusalem', () => {
    const result = parseResetTime('5:50pm', 'Asia/Jerusalem');
    assert.ok(result instanceof Date, 'should be a Date');
    assert.ok(!isNaN(result.getTime()), 'Date should be valid');
  });

  it('resolves to 17:50 in Asia/Jerusalem when formatted back', () => {
    const result = parseResetTime('5:50pm', 'Asia/Jerusalem');
    assert.ok(result);
    const fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Jerusalem',
      hour: 'numeric',
      minute: 'numeric',
      hour12: false,
    }).format(result);
    assert.equal(fmt, '17:50', 'clock time in Jerusalem should be 17:50');
  });

  it('returns a future date (not in the past)', () => {
    const result = parseResetTime('5:50pm', 'Asia/Jerusalem');
    assert.ok(result);
    assert.ok(result.getTime() > Date.now(), 'reset date should be in the future');
  });

  it('returns null for an invalid IANA timezone', () => {
    assert.equal(parseResetTime('5:50pm', 'Not/ATimezone'), null);
  });

  it('returns null for malformed time string', () => {
    assert.equal(parseResetTime('quarter past five', 'Asia/Jerusalem'), null);
  });

  it('handles midnight edge: 12:00am → 00:00', () => {
    const result = parseResetTime('12:00am', 'UTC');
    assert.ok(result);
    const fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: 'UTC',
      hour: 'numeric',
      minute: 'numeric',
      hour12: false,
    }).format(result);
    assert.equal(fmt, '00:00');
  });

  it('handles noon edge: 12:00pm → 12:00', () => {
    const result = parseResetTime('12:00pm', 'UTC');
    assert.ok(result);
    const fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: 'UTC',
      hour: 'numeric',
      minute: 'numeric',
      hour12: false,
    }).format(result);
    assert.equal(fmt, '12:00');
  });
});

// ---------------------------------------------------------------------------
// computeSendTime
// ---------------------------------------------------------------------------
describe('computeSendTime', () => {
  it('returns exactly 60 000 ms after the reset date', () => {
    const reset = new Date('2025-01-01T15:50:00.000Z');
    const send = computeSendTime(reset);
    assert.equal(send.getTime() - reset.getTime(), 60_000);
  });

  it('does not mutate the input date', () => {
    const reset = new Date('2025-01-01T15:50:00.000Z');
    const originalMs = reset.getTime();
    computeSendTime(reset);
    assert.equal(reset.getTime(), originalMs);
  });
});

// ---------------------------------------------------------------------------
// End-to-end: example limit message → send at 5:51 pm Jerusalem
// ---------------------------------------------------------------------------
describe('end-to-end: "resets 5:50pm (Asia/Jerusalem)" → send at 5:51 pm', () => {
  it('full pipeline produces a send time at 17:51 Jerusalem', () => {
    const msg = "You've hit your limit · resets 5:50pm (Asia/Jerusalem)";

    const limitInfo = extractLimitInfo(msg);
    assert.ok(limitInfo, 'step 1: limit info must be extracted');

    const resetDate = parseResetTime(limitInfo.timeStr, limitInfo.timezone);
    assert.ok(resetDate, 'step 2: reset date must be parsed');

    const sendDate = computeSendTime(resetDate);

    // The send date should be exactly 1 minute after the reset date
    assert.equal(
      sendDate.getTime() - resetDate.getTime(),
      60_000,
      'send time must be exactly 1 minute after reset time'
    );

    // When formatted in Jerusalem time the clock should read 17:51
    const formattedSend = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Jerusalem',
      hour: 'numeric',
      minute: 'numeric',
      hour12: false,
    }).format(sendDate);

    assert.equal(
      formattedSend,
      '17:51',
      'send time in Jerusalem timezone should be 17:51 (one minute after 17:50 reset)'
    );
  });
});
