/**
 * @jest-environment jsdom
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { EngagementSection, type EngagementData } from '@/components/features/project/engagement-section';

jest.mock('sonner', () => ({ toast: { error: jest.fn(), success: jest.fn() } }));

const base: EngagementData = {
  mode: 'full', scriptEnabled: true, siteUrl: 'https://shop.app.test', days: 7, liveVisitors: 0,
  avgActiveMsPerView: null, engagementRate: null, avgScrollPct: null, topPages: [], events: [],
  goals: [{ goal: '/thanks', sessions: 0, conversionRate: null }],
};
let reply: EngagementData;

beforeEach(() => {
  reply = base;
  global.fetch = jest.fn(async (_url: string, init?: RequestInit) => ({
    ok: true,
    json: async () => ({ success: true, data: init?.method === 'PUT' ? JSON.parse(String(init.body)) : reply }),
  })) as unknown as typeof fetch;
});

it('says a site on Full with no script data needs a redeploy', async () => {
  render(<EngagementSection projectId="p1" days={7} />);
  expect(await screen.findByText(/redeploy to start measuring/)).toBeTruthy();
});

it('does not say so once the script has sent something', async () => {
  reply = { ...base, avgScrollPct: 40 };
  render(<EngagementSection projectId="p1" days={7} />);
  await screen.findByText('Engagement rate');
  expect(screen.queryByText(/redeploy to start measuring/)).toBeNull();
});

it('keeps unsaved goals when the data reloads', async () => {
  const { rerender } = render(<EngagementSection projectId="p1" days={7} />);
  const box = (await screen.findByLabelText(/Goals, one per line/)) as HTMLTextAreaElement;
  expect(box.value).toBe('/thanks');
  fireEvent.change(box, { target: { value: '/thanks\nSignup' } });
  await act(async () => { rerender(<EngagementSection projectId="p1" days={30} />); });
  expect(global.fetch).toHaveBeenCalledTimes(2);
  expect(box.value).toBe('/thanks\nSignup');
});
