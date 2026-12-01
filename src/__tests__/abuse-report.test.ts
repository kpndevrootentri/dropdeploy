jest.mock('@/lib/utils', () => ({ ...jest.requireActual('@/lib/utils'), sleep: async () => {} }));
const mockWarn = jest.fn();
jest.mock('@/lib/logger', () => ({
  createLogger: () => ({ info: jest.fn(), warn: (...args: unknown[]) => mockWarn(...args), error: jest.fn(), debug: jest.fn() }),
}));
const mockReport = jest.fn<Promise<boolean>, [unknown]>(async () => true);
jest.mock('@/services/abuse-report', () => ({ abuseReportService: { report: (r: unknown) => mockReport(r) } }));

import { NextRequest } from 'next/server';
import { POST } from '@/app/api/abuse-reports/route';
import { AbuseReportService } from '@/services/abuse-report/abuse-report.service';
import type { OutgoingEmail } from '@/services/email';

let ip = 0;
function post(body: unknown, sourceIp = `10.2.0.${++ip}`): NextRequest {
  return new NextRequest('http://localhost:3001/api/abuse-reports', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-real-ip': sourceIp },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}
const valid = { url: 'https://evil.entrify.site/login', reason: 'phishing', details: 'Asks for Gmail passwords' };

beforeEach(() => mockReport.mockClear());

describe('POST /api/abuse-reports', () => {
  it('sends a valid report to the service', async () => {
    const res = await POST(post(valid));
    expect(res.status).toBe(200);
    expect(mockReport).toHaveBeenCalledWith(valid);
  });

  it.each([
    ['a non-http URL', { ...valid, url: 'javascript:alert(1)' }, 'Enter the full URL'],
    ['an unknown reason', { ...valid, reason: 'spam-me' }, 'Pick a reason'],
    ['details that are too short', { ...valid, details: '  bad  ' }, 'at least 10 characters'],
    ['a body that is not JSON', 'nope', 'Invalid request'],
  ])('refuses %s with 400 and a readable message', async (_name, body, message) => {
    const res = await POST(post(body));
    expect(res.status).toBe(400);
    expect((await res.json()).error.message).toContain(message);
    expect(mockReport).not.toHaveBeenCalled();
  });

  it('answers a filled-in trap field like a sent report, but emails no one', async () => {
    const res = await POST(post({ ...valid, website: 'http://spam.example' }));
    expect(res.status).toBe(200);
    expect(mockReport).not.toHaveBeenCalled();
  });

  it('says so with 503 when no admin email went out', async () => {
    mockReport.mockResolvedValueOnce(false);
    const res = await POST(post(valid));
    expect(res.status).toBe(503);
    expect((await res.json()).error.code).toBe('REPORT_NOT_SENT');
  });

  it('allows 5 reports an hour from one IP', async () => {
    for (let i = 0; i < 5; i++) expect((await POST(post(valid, '10.9.9.9'))).status).toBe(200);
    const refused = await POST(post(valid, '10.9.9.9'));
    expect(refused.status).toBe(429);
    expect((await refused.json()).error.message).toBe('Too many reports from your network. Try again in 60 minutes.');
    expect(mockReport).toHaveBeenCalledTimes(5);
  });

  it('allows 30 reports a day from all IPs together, counting only reports that are emailed', async () => {
    // Two days on, so every window the tests above opened has reset.
    const later = Date.now() + 2 * 24 * 60 * 60_000;
    const now = jest.spyOn(Date, 'now').mockReturnValue(later);
    try {
      // 30 junk requests first: had any counted, the valid reports below would be refused.
      for (let i = 0; i < 10; i++) {
        expect((await POST(post('nope'))).status).toBe(400);
        expect((await POST(post({ ...valid, details: 'too short' }))).status).toBe(400);
        expect((await POST(post({ ...valid, website: 'http://spam.example' }))).status).toBe(200);
      }
      expect(mockReport).not.toHaveBeenCalled();
      for (let i = 0; i < 30; i++) expect((await POST(post(valid))).status).toBe(200);
      expect(mockWarn).not.toHaveBeenCalled();
      const refused = await POST(post(valid));
      expect(refused.status).toBe(429);
      expect((await refused.json()).error.message).toBe('Too many reports have been sent today. Try again in 24 hours.');
      expect(mockReport).toHaveBeenCalledTimes(30);
      expect(mockWarn).toHaveBeenCalledWith('Daily abuse report limit reached; report not sent', { url: valid.url, reason: valid.reason });
    } finally {
      now.mockRestore();
    }
  });

  it('gives the day its report back when the email could not be sent', async () => {
    // Four days on, past the window the test above filled.
    const now = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 4 * 24 * 60 * 60_000);
    try {
      for (let i = 0; i < 5; i++) {
        mockReport.mockResolvedValueOnce(false);
        expect((await POST(post(valid))).status).toBe(503);
        mockReport.mockRejectedValueOnce(new Error('SES is down'));
        expect((await POST(post(valid))).status).toBe(500);
      }
      for (let i = 0; i < 30; i++) expect((await POST(post(valid))).status).toBe(200);
      expect((await POST(post(valid))).status).toBe(429);
      expect(mockReport).toHaveBeenCalledTimes(40);
    } finally {
      now.mockRestore();
    }
  });
});

describe('AbuseReportService', () => {
  const report = { url: 'https://evil.entrify.site/login', reason: 'phishing' as const, details: 'Asks for passwords' };

  it('emails the report to every admin', async () => {
    const sent: OutgoingEmail[] = [];
    const service = new AbuseReportService(
      { findActiveAdminEmails: async () => ['a@x.test', 'b@x.test'] },
      { send: async (email) => (sent.push(email), true) },
    );
    expect(await service.report(report)).toBe(true);
    expect(sent.map((e) => e.to)).toEqual(['a@x.test', 'b@x.test']);
    expect(sent[0]).toMatchObject({ kind: 'abuse', subject: `Abuse report: ${report.url}` });
    expect(sent[0].text).toContain('Phishing or a fake login page');
    expect(sent[0].text).toContain(report.details);
  });

  it('is true when one email of several went out, false when none did', async () => {
    const admins = { findActiveAdminEmails: async () => ['a@x.test', 'b@x.test'] };
    let first = true;
    const oneFails = new AbuseReportService(admins, { send: async () => (first ? ((first = false), false) : true) });
    expect(await oneFails.report(report)).toBe(true);
    expect(await new AbuseReportService(admins, { send: async () => false }).report(report)).toBe(false);
    expect(await new AbuseReportService({ findActiveAdminEmails: async () => [] }, { send: async () => true }).report(report)).toBe(false);
  });

  it('titles an appeal as one', async () => {
    const sent: OutgoingEmail[] = [];
    await new AbuseReportService({ findActiveAdminEmails: async () => ['a@x.test'] }, { send: async (e) => (sent.push(e), true) })
      .report({ ...report, reason: 'appeal' });
    expect(sent[0].subject).toBe(`Appeal: ${report.url}`);
  });
});
