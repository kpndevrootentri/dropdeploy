import { ShowcaseService } from '@/services/showcase/showcase.service';

const saved = { projectId: 'p1', shortDescription: 'A shop', tags: ['web'], liveUrl: 'https://shop.entrify.site', repoUrl: null, contactUrl: null, reviewStatus: 'VERIFIED' };

function setup(reset = true) {
  const repo = {
    findByProjectId: jest.fn(async () => saved),
    upsert: jest.fn(async () => saved),
    setReview: jest.fn(async () => reset),
  };
  const projects = { findById: jest.fn(async () => ({ id: 'p1', slug: 'shop', userId: 'u1' })) };
  const auditLog = { create: jest.fn(async () => ({})) };
  return { repo, auditLog, service: new ShowcaseService(repo as never, projects as never, auditLog as never) };
}

const edit = (over: Record<string, unknown> = {}) => ({
  shortDescription: 'A shop', tags: ['web'], liveUrl: 'https://shop.entrify.site', repoUrl: null, contactUrl: null, isPublished: true, ...over,
});

describe('ShowcaseService.upsert and the hub badge', () => {
  it('keeps the badge when only the wording or tags change', async () => {
    const { service, repo, auditLog } = setup();
    await service.upsert('p1', 'u1', edit({ shortDescription: 'A better shop', tags: ['web', 'data'] }));
    expect(repo.setReview).not.toHaveBeenCalled();
    expect(auditLog.create).not.toHaveBeenCalled();
  });

  it.each([['liveUrl'], ['repoUrl'], ['contactUrl']])('sends a verified or waiting entry back to draft when %s changes, and audits it', async (field) => {
    const { service, repo, auditLog } = setup();
    await service.upsert('p1', 'u1', edit({ [field]: 'https://elsewhere.example.com' }));
    expect(repo.setReview).toHaveBeenCalledWith('p1', ['SUBMITTED', 'VERIFIED'], { reviewStatus: 'DRAFT', verifiedAt: null, reviewChecks: [], reviewNote: null });
    expect(auditLog.create).toHaveBeenCalledWith({ action: 'HUB_RESET', targetKey: 'shop', userId: 'u1', projectId: 'p1' });
  });

  it('writes no audit row when the entry was not under review', async () => {
    const { service, auditLog } = setup(false);
    await service.upsert('p1', 'u1', edit({ liveUrl: 'https://elsewhere.example.com' }));
    expect(auditLog.create).not.toHaveBeenCalled();
  });
});
