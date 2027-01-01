import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TotpAuthenticator } from '../totp-authenticator';

afterEach(() => vi.useRealTimers());

describe('TotpAuthenticator', () => {
  const STEP_MS = 30_000;

  // Fixed fake clock, so token generation and check run at the same instant and
  // timestep rollovers can never change the expected offsets (otplib defaults
  // `epoch: Date.now()` per call). Pinned 5s into a step, away from the boundary.
  const FIXED_EPOCH = 1_700_000_015_000; // 5s into step 56_666_667 — far from any rollover

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(FIXED_EPOCH);
  });

  // Generate a token for a specific timestep offset relative to the fixed clock.
  // create() does not inherit options, so allOptions() supplies the existing configuration.
  const tokenForStepOffset = (secret: string, offset: number): string => {
    const currentStep = Math.floor(Date.now() / STEP_MS);
    return TotpAuthenticator.create({
      ...TotpAuthenticator.allOptions(),
      epoch: (currentStep + offset) * STEP_MS,
    }).generate(secret);
  };

  it('accepts existing ten-byte secrets with the same six-digit tokens', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));

    const counter = Buffer.alloc(8);
    counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
    const digest = createHmac('sha1', Buffer.from('1234567890')).update(counter).digest();
    const offset = digest.readUInt8(digest.length - 1) & 15;
    const token = String((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');

    expect(TotpAuthenticator.check(token, 'GEZDGNBVGY3TQOJQ')).toBe(true);
    expect(TotpAuthenticator.check(token, 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ')).toBe(false);
    expect(TotpAuthenticator.check('invalid', 'GEZDGNBVGY3TQOJQ')).toBe(false);
  });

  it('creates secrets and enrollment URIs usable by authenticator apps', () => {
    const secret = TotpAuthenticator.generateSecret();
    const uri = new URL(TotpAuthenticator.keyuri('test@example.com', 'Runtipi', secret));

    expect(secret).toMatch(/^[A-Z2-7]+$/);
    expect(uri.protocol).toBe('otpauth:');
    expect(uri.hostname).toBe('totp');
    expect(uri.searchParams.get('secret')).toBe(secret);
    expect(uri.searchParams.get('issuer')).toBe('Runtipi');
  });

  it('accepts the code for the current timestep', () => {
    const secret = TotpAuthenticator.generateSecret();

    expect(TotpAuthenticator.check(tokenForStepOffset(secret, 0), secret)).toBe(true);
  });

  it('accepts the code from the previous timestep as a grace period', () => {
    const secret = TotpAuthenticator.generateSecret();

    expect(TotpAuthenticator.check(tokenForStepOffset(secret, -1), secret)).toBe(true);
  });

  it('accepts the code from the next timestep as a grace period', () => {
    const secret = TotpAuthenticator.generateSecret();

    expect(TotpAuthenticator.check(tokenForStepOffset(secret, 1), secret)).toBe(true);
  });

  it('rejects the code from two timesteps back', () => {
    const secret = TotpAuthenticator.generateSecret();

    expect(TotpAuthenticator.check(tokenForStepOffset(secret, -2), secret)).toBe(false);
  });

  it('rejects the code from two timesteps ahead', () => {
    const secret = TotpAuthenticator.generateSecret();

    expect(TotpAuthenticator.check(tokenForStepOffset(secret, 2), secret)).toBe(false);
  });
});
