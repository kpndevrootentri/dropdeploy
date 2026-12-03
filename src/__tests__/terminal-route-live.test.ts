const mockTerminal = jest.fn<Promise<{ output: string; exitCode: number }>, [string, string]>(async () => ({ output: 'ok', exitCode: 0 }));
let mockProject: { slug: string; deployments: { status: string }[]; liveDeployment: { id: string } | null };

jest.mock('@/lib/get-session', () => ({ getSession: async () => ({ userId: 'u1', via: 'jwt' }) }));
jest.mock('@/lib/rate-limit', () => ({ checkTerminalRateLimit: () => null }));
jest.mock('@/services/project', () => ({ projectService: { getByIdWithDeployments: async () => mockProject } }));
jest.mock('@/lib/docker-ops', () => ({
  dockerOps: { terminal: (name: string, command: string) => mockTerminal(name, command) },
  containerNameFor: (slug: string) => `dropdeploy-${slug}`,
}));

import { NextRequest } from 'next/server';
import { POST } from '@/app/api/projects/[id]/terminal/route';

const run = () => POST(
  new NextRequest('http://localhost:3001/api/projects/p1/terminal', { method: 'POST', body: JSON.stringify({ command: 'ls' }) }),
  { params: Promise.resolve({ id: 'p1' }) },
);

beforeEach(() => mockTerminal.mockClear());

describe('POST /api/projects/:id/terminal', () => {
  it('runs in the live container when the newest deploy failed', async () => {
    mockProject = { slug: 'shop', deployments: [{ status: 'FAILED' }], liveDeployment: { id: 'd1' } };
    const res = await run();
    expect(res.status).toBe(200);
    expect(mockTerminal).toHaveBeenCalledWith('dropdeploy-shop', 'ls');
  });

  it('refuses when nothing is live', async () => {
    mockProject = { slug: 'shop', deployments: [{ status: 'FAILED' }], liveDeployment: null };
    const res = await run();
    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe('NOT_DEPLOYED');
    expect(mockTerminal).not.toHaveBeenCalled();
  });
});
