/**
 * @jest-environment jsdom
 */
import { apiRequest } from '@/lib/api-request';
import { browser } from '@/lib/fetch-or-login';
import { NETWORK_ERROR } from '@/lib/utils';

const reply = (status: number, json: () => Promise<unknown>) => ({ status, ok: status < 400, json });
const flush = () => new Promise((r) => setTimeout(r, 0));

let assign: jest.SpyInstance;
beforeEach(() => {
  assign = jest.spyOn(browser, 'assign').mockImplementation(() => {});
  browser.leaving = undefined;
  window.history.pushState({}, '', '/dashboard/batches');
});
afterEach(() => jest.restoreAllMocks());

it('returns data and sends a JSON body only when there is one', async () => {
  global.fetch = jest.fn(async () => reply(200, async () => ({ success: true, data: { id: 'c1' } }))) as never;

  await expect(apiRequest('/api/cohorts', { method: 'POST', body: { name: 'A' } })).resolves.toEqual({ id: 'c1' });
  expect(global.fetch).toHaveBeenLastCalledWith('/api/cohorts', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'A' }),
  });

  await apiRequest('/api/cohorts');
  expect(global.fetch).toHaveBeenLastCalledWith('/api/cohorts', { method: 'GET' });
});

it('passes the signal on, so a caller can cancel the request', async () => {
  global.fetch = jest.fn(async () => reply(200, async () => ({ success: true, data: 1 }))) as never;
  const { signal } = new AbortController();
  await apiRequest('/api/cohorts', { signal });
  expect(global.fetch).toHaveBeenLastCalledWith('/api/cohorts', { method: 'GET', signal });
});

it('rejects when the signal aborts while the body is read', async () => {
  const controller = new AbortController();
  global.fetch = jest.fn(async () => reply(200, async () => {
    controller.abort();
    throw new DOMException('Aborted', 'AbortError');
  })) as never;
  await expect(apiRequest('/api/cohorts', { signal: controller.signal })).rejects.toThrow(NETWORK_ERROR);
});

it.each([
  ['the API message', reply(409, async () => ({ success: false, error: { code: 'CONFLICT', message: 'Already a member' } })), undefined, 'Already a member'],
  ['a plain string error', reply(400, async () => ({ error: 'Bad email' })), undefined, 'Bad email'],
  ['success: false on a 200', reply(200, async () => ({ success: false, error: { message: 'Not allowed' } })), undefined, 'Not allowed'],
  ['the fallback when the body is not JSON', reply(502, async () => { throw new SyntaxError('not JSON'); }), 'Failed to load', 'Failed to load'],
  ['the status when there is no fallback', reply(500, async () => ({})), undefined, 'Request failed (500)'],
])('throws %s', async (_name, res, fallback, message) => {
  global.fetch = jest.fn(async () => res) as never;
  await expect(apiRequest('/api/cohorts', { fallback })).rejects.toThrow(message);
});

it('throws NETWORK_ERROR when no answer comes back', async () => {
  global.fetch = jest.fn(async () => { throw new TypeError('Failed to fetch'); }) as never;
  await expect(apiRequest('/api/cohorts')).rejects.toThrow(NETWORK_ERROR);
});

it('sends the browser to login on a 401 and never settles', async () => {
  global.fetch = jest.fn(async (url: string) =>
    url === '/api/auth/impersonation/exit' ? reply(200, async () => ({})) : reply(401, async () => ({ error: { message: 'Not authenticated' } })),
  ) as never;
  const settled = jest.fn();
  void apiRequest('/api/cohorts').then(settled, settled);
  await flush();

  expect(assign).toHaveBeenCalledWith('/login?from=%2Fdashboard%2Fbatches');
  expect(settled).not.toHaveBeenCalled();
});
