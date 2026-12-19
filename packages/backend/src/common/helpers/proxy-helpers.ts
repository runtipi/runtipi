import { lookup } from 'node:dns/promises';
import { clearTimeout, setTimeout } from 'node:timers';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RequestHandler } from 'express';

const REFRESH_MS = 30_000;
const GRACE_MS = 5_000;
const RETRY_MS = 1_000;
const LOOKUP_TIMEOUT_MS = 250;

const resolveTraefik = async () => {
  const addresses = await lookup('runtipi-reverse-proxy', { all: true });
  return addresses.map(({ address }) => address);
};

export const configureProxyTrust = (app: NestExpressApplication, trustedProxyIps: string[], resolve = resolveTraefik) => {
  const configured = trustedProxyIps.filter((entry) => !entry.endsWith('/0'));
  app.set('trust proxy', configured);

  let refreshAfter = 0;
  let expiresAt = 0;
  let pending: Promise<void> | undefined;

  const refresh = async () => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<undefined>((done) => {
      timer = setTimeout(() => done(undefined), LOOKUP_TIMEOUT_MS);
    });

    try {
      const addresses = await Promise.race([resolve().catch(() => undefined), timeout]);
      const now = Date.now();
      if (!addresses) {
        refreshAfter = now + RETRY_MS;
        return;
      }

      app.set('trust proxy', [...configured, ...addresses]);
      refreshAfter = now + (addresses.length ? REFRESH_MS : RETRY_MS);
      expiresAt = addresses.length ? refreshAfter + GRACE_MS : 0;
    } finally {
      clearTimeout(timer);
      pending = undefined;
    }
  };

  const middleware: RequestHandler = async (req, _res, next) => {
    const now = Date.now();
    if (expiresAt && now >= expiresAt) {
      app.set('trust proxy', configured);
      expiresAt = 0;
    }

    if (req.headers['x-forwarded-for'] && now >= refreshAfter) {
      pending ??= refresh();
      if (!expiresAt && !req.ips.length) {
        await pending;
      }
    }
    next();
  };

  app.use(middleware);
};
