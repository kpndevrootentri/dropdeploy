import * as bcrypt from 'bcryptjs';
import type { User } from '@prisma/client';
import { AuthService, DUMMY_HASH, SALT_ROUNDS } from '@/services/auth/auth.service';
import { UnauthorizedError } from '@/lib/errors';
import type { IUserRepository } from '@/repositories/user.repository';

jest.mock('bcryptjs', () => ({ ...jest.requireActual('bcryptjs'), hash: jest.fn(async () => 'new-hash'), compare: jest.fn(async () => false) }));

const actual = jest.requireActual<typeof bcrypt>('bcryptjs');
const cost12 = '$2a$12$' + 'a'.repeat(53);
const cost10 = '$2a$10$' + 'a'.repeat(53);

describe('AuthService.login', () => {
  const known = { id: 'u1', email: 'dev@entri.me', passwordHash: cost12, } as User;
  const repo = {
    findByEmail: async (email: string) => (email === known.email ? known : null),
    upgradePasswordHash: jest.fn(async () => undefined),
    setPassword: jest.fn(),
  };
  const service = new AuthService(repo as unknown as IUserRepository, { jwtSecret: 'x'.repeat(32), jwtExpiresIn: '1h' });

  beforeEach(() => {
    jest.mocked(bcrypt.compare).mockClear();
    jest.mocked(bcrypt.hash).mockClear();
    repo.upgradePasswordHash.mockClear();
    known.passwordHash = cost12;
  });

  it('compares unknown emails against a real hash at the same cost as new passwords', () => {
    expect(actual.getRounds(DUMMY_HASH)).toBe(SALT_ROUNDS);
  });

  it('runs one password compare for an unknown email and fails the same way as a wrong password', async () => {
    const wrong = await service.login({ email: known.email, password: 'nope' }).catch((e: Error) => e);
    expect(bcrypt.compare).toHaveBeenLastCalledWith('nope', cost12);

    jest.mocked(bcrypt.compare).mockClear();
    const unknown = await service.login({ email: 'ghost@entri.me', password: 'nope' }).catch((e: Error) => e);
    expect(bcrypt.compare).toHaveBeenCalledTimes(1);
    expect(bcrypt.compare).toHaveBeenCalledWith('nope', DUMMY_HASH);
    expect(wrong).toBeInstanceOf(UnauthorizedError);
    expect(unknown).toBeInstanceOf(UnauthorizedError);
    expect(unknown).toEqual(wrong);
    expect(repo.upgradePasswordHash).not.toHaveBeenCalled();
  });

  it('rejects an unknown email even if the compare were to pass', async () => {
    jest.mocked(bcrypt.compare).mockResolvedValueOnce(true as never);
    await expect(service.login({ email: 'ghost@entri.me', password: '' })).rejects.toThrow('Invalid email or password');
  });

  it('upgrades a cheaper hash on a successful login without signing the user out', async () => {
    known.passwordHash = cost10;
    jest.mocked(bcrypt.compare).mockResolvedValueOnce(true as never);
    await expect(service.login({ email: known.email, password: 'right' })).resolves.toMatchObject({ userId: 'u1' });
    expect(bcrypt.hash).toHaveBeenCalledWith('right', SALT_ROUNDS);
    expect(repo.upgradePasswordHash).toHaveBeenCalledWith('u1', cost10, 'new-hash');
    expect(repo.setPassword).not.toHaveBeenCalled();
  });

  it('leaves a hash already at SALT_ROUNDS alone', async () => {
    jest.mocked(bcrypt.compare).mockResolvedValueOnce(true as never);
    await service.login({ email: known.email, password: 'right' });
    expect(bcrypt.hash).not.toHaveBeenCalled();
    expect(repo.upgradePasswordHash).not.toHaveBeenCalled();
  });

  it('still signs the user in when the upgrade cannot be saved', async () => {
    known.passwordHash = cost10;
    jest.mocked(bcrypt.compare).mockResolvedValueOnce(true as never);
    repo.upgradePasswordHash.mockRejectedValueOnce(new Error('db down'));
    await expect(service.login({ email: known.email, password: 'right' })).resolves.toMatchObject({ userId: 'u1' });
  });
});
