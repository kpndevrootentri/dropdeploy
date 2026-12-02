import { execFileSync } from 'child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';

const SRC = path.join(__dirname, '..');

describe('worker env', () => {
  it.each(['deployment.worker.ts', 'domain.worker.ts'])('%s loads .env before any other import', (file) => {
    const source = readFileSync(path.join(SRC, 'workers', file), 'utf8');
    expect(source.match(/^import .*$/m)?.[0]).toBe("import '@/lib/load-env';");
  });

  // A real process: Jest's sandboxed process.env never sees what process.loadEnvFile() writes.
  it('gives src/lib/redis.ts the password from .env', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'worker-env-'));
    try {
      writeFileSync(path.join(dir, '.env'), 'REDIS_PORT="63799"\nREDIS_PASSWORD="from-dotenv"\n');
      writeFileSync(
        path.join(dir, 'check.ts'),
        [
          `import ${JSON.stringify(path.join(SRC, 'lib', 'load-env'))};`,
          `import { createRedisConnection } from ${JSON.stringify(path.join(SRC, 'lib', 'redis'))};`,
          'const redis = createRedisConnection();',
          'console.log(JSON.stringify({ port: redis.options.port, password: redis.options.password }));',
          'redis.disconnect();',
        ].join('\n'),
      );
      const env = { ...process.env };
      delete env.REDIS_HOST;
      delete env.REDIS_PORT;
      delete env.REDIS_PASSWORD;
      const tsx = path.join(SRC, '..', 'node_modules', '.bin', 'tsx');
      const out = execFileSync(tsx, ['check.ts'], { cwd: dir, env, encoding: 'utf8', timeout: 10_000 });
      expect(JSON.parse(out.trim().split('\n').pop()!)).toEqual({ port: 63799, password: 'from-dotenv' });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 15_000);
});
