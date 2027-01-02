import { PasswordConfirmationService } from '@/core/password/password-confirmation.service';
import { CacheService } from '@/core/cache/cache.service';
import { EncryptionService } from '@/core/encryption/encryption.service';
import { PasswordService } from '@/core/password/password.service';
import { UserRepository } from '@/modules/user/user.repository';
import { Test } from '@nestjs/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type MockProxy, mock } from 'vitest-mock-extended';
import { AuthService } from '../auth.service';
import { TotpAuthenticator } from '../utils/totp-authenticator';

describe('AuthService', () => {
  let authService: AuthService;
  let cacheService: MockProxy<CacheService>;
  let userRepository: MockProxy<UserRepository>;
  let passwordService: MockProxy<PasswordService>;
  let encryptionService: MockProxy<EncryptionService>;

  const totpSessionId = crypto.randomUUID();

  const totpUser = {
    id: 1,
    username: 'operator@example.com',
    password: 'hashed-password',
    createdAt: 1,
    updatedAt: 1,
    totpEnabled: true,
    totpSecret: 'encrypted-secret',
    salt: 'totp-salt',
    locale: 'en',
    operator: true,
    hasSeenWelcome: true,
  };

  beforeEach(async () => {
    const moduleRef = await Test.createTestingModule({
      providers: [AuthService, PasswordConfirmationService],
    })
      .useMocker(mock)
      .compile();

    authService = moduleRef.get(AuthService);
    cacheService = moduleRef.get(CacheService);
    cacheService.reserveAttempt.mockReturnValue('test-window');
    userRepository = moduleRef.get(UserRepository);
    passwordService = moduleRef.get(PasswordService);
    encryptionService = moduleRef.get(EncryptionService);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('stores TOTP login sessions for five minutes', async () => {
    userRepository.getUserByUsername.mockResolvedValue(totpUser);
    passwordService.verify.mockResolvedValue(true);

    const result = await authService.login({ username: totpUser.username, password: 'password' });

    expect(result.totpSessionId).toEqual(expect.any(String));
    expect(cacheService.set).toHaveBeenCalledWith(`totp-session:${result.totpSessionId}`, '1', 300);
  });

  it('rejects password confirmation keys before accessing the cache', async () => {
    await expect(authService.verifyTotp({ totpSessionId: 'password-confirmation:1', totpCode: '000000' })).rejects.toThrow(
      'AUTH_ERROR_TOTP_SESSION_NOT_FOUND',
    );

    expect(cacheService.get).not.toHaveBeenCalled();
    expect(cacheService.del).not.toHaveBeenCalled();
  });

  it('counts invalid TOTP attempts for the session', async () => {
    cacheService.get.mockImplementation((key: string) => {
      if (key === `totp-session:${totpSessionId}`) {
        return '1';
      }

      return undefined;
    });
    userRepository.getUserById.mockResolvedValue(totpUser);
    encryptionService.decrypt.mockReturnValue('decrypted-secret');
    vi.spyOn(TotpAuthenticator, 'check').mockReturnValue(false);

    await expect(authService.verifyTotp({ totpSessionId, totpCode: '000000' })).rejects.toThrow('AUTH_ERROR_TOTP_INVALID_CODE');

    expect(cacheService.set).toHaveBeenCalledWith(`totp-attempts:${totpSessionId}`, '1', 300);
    expect(cacheService.del).not.toHaveBeenCalled();
  });

  it('invalidates the TOTP session after the fifth invalid code', async () => {
    cacheService.get.mockImplementation((key: string) => {
      if (key === `totp-session:${totpSessionId}`) {
        return '1';
      }

      if (key === `totp-attempts:${totpSessionId}`) {
        return '4';
      }

      return undefined;
    });
    userRepository.getUserById.mockResolvedValue(totpUser);
    encryptionService.decrypt.mockReturnValue('decrypted-secret');
    vi.spyOn(TotpAuthenticator, 'check').mockReturnValue(false);

    await expect(authService.verifyTotp({ totpSessionId, totpCode: '000000' })).rejects.toThrow('AUTH_ERROR_TOTP_TOO_MANY_ATTEMPTS');

    expect(cacheService.del).toHaveBeenCalledWith(`totp-attempts:${totpSessionId}`);
    expect(cacheService.del).toHaveBeenCalledWith(`totp-session:${totpSessionId}`);
  });
});
