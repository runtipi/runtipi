import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import type { RequestHandler } from 'express';
import request from 'supertest';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { configureProxyTrust } from '../proxy-helpers';

let app: NestExpressApplication;
const resolve = vi.fn<() => Promise<string[]>>();

beforeEach(async () => {
  const module = await Test.createTestingModule({}).compile();
  app = module.createNestApplication<NestExpressApplication>();
  resolve.mockReset().mockResolvedValue(['127.0.0.1']);
  configureProxyTrust(app, ['192.0.2.0/24', '2001:db8::1', '0.0.0.0/0', '::/0'], resolve);

  const respond: RequestHandler = (req, res) => res.json({ ip: req.ip });
  app.use(respond);
  await app.init();
});

afterEach(async () => {
  vi.useRealTimers();
  await app.close();
});

const client = async (chain: string) => {
  const response = await request(app.getHttpServer()).get('/').set('X-Forwarded-For', chain).expect(200);
  return response.body.ip;
};

it('uses the closest client outside the configured proxy chain', async () => {
  expect(await client('198.51.100.1')).toBe('198.51.100.1');
  expect(await client('198.51.100.2, 198.51.100.1, 192.0.2.5')).toBe('198.51.100.1');
  expect(await client('2001:db8::2, 2001:db8::1, 192.0.2.5')).toBe('2001:db8::2');
  expect(resolve).toHaveBeenCalledTimes(1);
});

it('uses the socket peer until Traefik is available and refreshes its address', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  resolve.mockRejectedValueOnce(new Error('not running'));
  const direct = await request(app.getHttpServer()).get('/');
  expect(resolve).not.toHaveBeenCalled();
  expect(await client('198.51.100.1')).toBe(direct.body.ip);

  vi.advanceTimersByTime(1000);
  expect(await client('198.51.100.1')).toBe('198.51.100.1');

  resolve.mockResolvedValue(['192.0.2.10']);
  vi.advanceTimersByTime(30_000);
  await client('198.51.100.1');
  expect(await client('198.51.100.1')).toBe(direct.body.ip);
});

it('refreshes in the background and expires the last known addresses after repeated failures', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const direct = await request(app.getHttpServer()).get('/');
  const address = '198.51.100.1';
  expect(await client(address)).toBe(address);

  let fail!: (error: Error) => void;
  resolve.mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        fail = reject;
      }),
  );
  vi.advanceTimersByTime(30_000);
  expect(await client(address)).toBe(address);
  expect(await client(address)).toBe(address);
  expect(resolve).toHaveBeenCalledTimes(2);

  fail(new Error('temporary failure'));
  expect(await client(address)).toBe(address);
  resolve.mockRejectedValue(new Error('still unavailable'));
  vi.advanceTimersByTime(4_000);
  expect(await client(address)).toBe(address);
  vi.advanceTimersByTime(1_000);
  expect(await client(address)).toBe(direct.body.ip);
});

it('bounds initial discovery and ignores late results after a successful retry', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const direct = await request(app.getHttpServer()).get('/');
  let finish!: (addresses: string[]) => void;
  resolve.mockImplementationOnce(
    () =>
      new Promise((accept) => {
        finish = accept;
      }),
  );

  const address = '198.51.100.1';
  expect(await client(address)).toBe(direct.body.ip);
  vi.advanceTimersByTime(1_000);
  expect(await client(address)).toBe(address);
  finish(['192.0.2.10']);
  expect(await client(address)).toBe(address);
});
