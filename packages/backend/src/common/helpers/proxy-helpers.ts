import { lookup } from 'node:dns/promises';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RequestHandler } from 'express';

const resolveTraefik = async () => {
  const addresses = await lookup('runtipi-reverse-proxy', { all: true });
  return addresses.map(({ address }) => address);
};

export const configureProxyTrust = (app: NestExpressApplication, trustedProxyIps: string[], resolve = resolveTraefik) => {
  const configured = trustedProxyIps.filter((entry) => !entry.endsWith('/0'));
  app.set('trust proxy', configured);

  let refreshAfter = 0;
  let pending: Promise<void> | undefined;

  const refresh = async () => {
    const addresses = await resolve().catch(() => []);
    app.set('trust proxy', [...configured, ...addresses]);
    refreshAfter = Date.now() + (addresses.length ? 30_000 : 1_000);
  };

  const middleware: RequestHandler = async (req, _res, next) => {
    if (req.headers['x-forwarded-for'] && Date.now() >= refreshAfter) {
      pending ??= refresh().finally(() => {
        pending = undefined;
      });
      await pending;
    }
    next();
  };

  app.use(middleware);
};
