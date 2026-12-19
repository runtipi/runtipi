import { castAppUrn } from '@/common/helpers/app-helpers';
import { LoggerService } from '@/core/logger/logger.service';
import { Test } from '@nestjs/testing';
import type { RequestHandler } from 'express';
import request from 'supertest';
import { expect, test } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { AppLifecycleController } from '../app-lifecycle.controller';
import { AppJobService } from '../services/app-job.service';
import { AppOperationsService } from '../services/app-operations.service';

test('operation status requires authentication and matches both the app and request', async () => {
  const module = await Test.createTestingModule({
    controllers: [AppLifecycleController],
    providers: [
      AppOperationsService,
      { provide: LoggerService, useValue: mock<LoggerService>() },
      { provide: AppJobService, useValue: mock<AppJobService>() },
    ],
  })
    .useMocker(mock)
    .compile();
  const app = module.createNestApplication();
  const authenticate: RequestHandler = (req, _res, next) => {
    if (req.headers.authorization === 'Bearer test') req.user = { id: 1 } as typeof req.user;
    next();
  };
  app.use(authenticate);
  await app.init();

  try {
    const operations = module.get(AppOperationsService);
    const urn = castAppUrn('demo:store');
    const id = crypto.randomUUID();
    operations.submit(urn, 'stop', id, async () => ({ success: true, message: 'Stopped' }));
    await operations.waitFor(id);

    const status = (appUrn: string, requestId: string) => request(app.getHttpServer()).get(`/app-lifecycle/${appUrn}/operations/${requestId}`);
    await status(urn, id).expect(401);
    const result = await status(urn, id).auth('test', { type: 'bearer' }).expect(200);
    expect(result.body.job).toMatchObject({ requestId: id, status: 'succeeded', message: 'Stopped' });
    await status('other:store', id).auth('test', { type: 'bearer' }).expect(200, { job: null });
    await status(urn, crypto.randomUUID()).auth('test', { type: 'bearer' }).expect(200, { job: null });
  } finally {
    await app.close();
  }
});
