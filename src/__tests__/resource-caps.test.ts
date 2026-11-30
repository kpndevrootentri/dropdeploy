import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { repoOverLimit } from '@/services/deployment/repo-size';
import { DockerService } from '@/services/docker/docker.service';

const MB = 1024 * 1024;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'resource-caps-'));
afterAll(() => fs.rmSync(TMP, { recursive: true, force: true }));
afterEach(() => jest.restoreAllMocks());

/** A directory holding `files` (relative path → size); sparse, so big ones use no real disk. */
function tree(files: Record<string, number>): string {
  const dir = fs.mkdtempSync(path.join(TMP, 'repo-'));
  for (const [name, size] of Object.entries(files)) {
    const file = path.join(dir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '');
    fs.truncateSync(file, size);
  }
  return dir;
}

describe('repoOverLimit', () => {
  it('passes a repo under both limits, without counting .git', async () => {
    const dir = tree({ 'index.html': 1000, 'src/app.js': 1000, '.git/objects/pack/big.pack': 5 * MB });
    await expect(repoOverLimit(dir, { maxMb: 1, maxFiles: 3 })).resolves.toBeNull();
  });

  it('counts .git when asked, as a clone in progress is measured', async () => {
    const dir = tree({ 'index.html': 1000, '.git/objects/pack/tmp_pack_x': 3 * MB });
    await expect(repoOverLimit(dir, { maxMb: 2, maxFiles: 100, withGit: true })).resolves.toMatch(
      /^The repository is over 3 MB with \.git, past the 2 MB limit\./,
    );
  });

  it('passes a directory git has not created yet', async () => {
    await expect(repoOverLimit(path.join(TMP, 'not-cloned-yet'), { maxMb: 1, maxFiles: 1, withGit: true })).resolves.toBeNull();
  });

  it('fails a repo over the size limit, naming its size and the limit', async () => {
    const dir = tree({ 'index.html': 1000, 'media/intro.mp4': 3 * MB });
    await expect(repoOverLimit(dir, { maxMb: 2, maxFiles: 100 })).resolves.toBe(
      'The repository is over 3 MB without .git, past the 2 MB limit. Keep large media such as videos out of the repository; host it elsewhere and link to it.',
    );
  });

  it('fails a repo over the file limit without walking the rest of it', async () => {
    const dir = tree(Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`f${i}.txt`, 1])));
    const lstat = jest.spyOn(fs.promises, 'lstat');
    await expect(repoOverLimit(dir, { maxMb: 100, maxFiles: 5 })).resolves.toMatch(/^The repository has more than the 5 files and folders allowed/);
    expect(lstat).toHaveBeenCalledTimes(6);
  });

  it('counts a symlink as one entry and never follows it', async () => {
    const outside = tree({ 'big.bin': 10 * MB, 'a.txt': 1, 'b.txt': 1, 'c.txt': 1, 'd.txt': 1 });
    const dir = tree({ 'index.html': 10 });
    fs.symlinkSync(outside, path.join(dir, 'dir-link'));
    fs.symlinkSync(path.join(outside, 'big.bin'), path.join(dir, 'file-link'));
    fs.symlinkSync('.', path.join(dir, 'loop'));
    await expect(repoOverLimit(dir, { maxMb: 1, maxFiles: 4 })).resolves.toBeNull();
  });
});

describe('startContainer', () => {
  it.each([
    ['STATIC', 0.5e9],
    ['REACT', 0.5e9],
    ['NODEJS', 1e9],
    ['DJANGO', 1e9],
    ['NOT_IN_THE_TABLE', 1e9],
  ])('gives a %s container a hard CPU cap (NanoCpus %d)', async (projectType, nanoCpus) => {
    const service = new DockerService({ socketPath: '/nonexistent.sock' });
    const docker = service['docker'];
    jest.spyOn(docker, 'getImage').mockReturnValue({ inspect: async () => ({}) } as never);
    jest.spyOn(docker, 'getContainer').mockReturnValue({ inspect: async () => { throw new Error('no such container'); } } as never);
    jest.spyOn(docker, 'getNetwork').mockReturnValue({ inspect: async () => ({}) } as never);
    jest.spyOn(service, 'findAvailablePort').mockResolvedValue(4100);
    const createContainer = jest.spyOn(docker, 'createContainer').mockResolvedValue({ start: async () => undefined } as never);

    await service.startContainer({ imageName: 'dropdeploy/shop:latest', projectType, slug: 'shop', containerName: 'dropdeploy-shop' });

    expect(createContainer.mock.calls[0][0].HostConfig).toMatchObject({ NanoCpus: nanoCpus });
  });
});

describe('applyCpuCap', () => {
  it.each([
    ['STATIC', 0.5e9],
    ['NEXTJS', 1e9],
    ['NOT_IN_THE_TABLE', 1e9],
  ])('updates a %s container in place to NanoCpus %d', async (projectType, nanoCpus) => {
    const service = new DockerService({ socketPath: '/nonexistent.sock' });
    const update = jest.fn(async () => ({}));
    const getContainer = jest.spyOn(service['docker'], 'getContainer').mockReturnValue({ update } as never);

    await service.applyCpuCap('dropdeploy-shop', projectType);

    expect(getContainer).toHaveBeenCalledWith('dropdeploy-shop');
    expect(update).toHaveBeenCalledWith({ NanoCpus: nanoCpus });
  });
});
