import type { ConfigurationService } from '@/core/config/configuration.service';
import type { FilesystemService } from '@/core/filesystem/filesystem.service';
import type { LoggerService } from '@/core/logger/logger.service';
import type { AppStoreRepository } from '@/modules/app-stores/app-store.repository';
import { AppStoreService } from '@/modules/app-stores/app-store.service';
import { createMockAppStore } from '@/tests/helpers/app-mocks';
import { NotFoundException } from '@nestjs/common';
import { fromPartial } from '@total-typescript/shoehorn';
import type { Request, Response } from 'express';
import { expect, test } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { MarketplaceController } from '../marketplace.controller';
import { MarketplaceService } from '../marketplace.service';

const setup = async (guestDashboard = true) => {
  const logger = mock<LoggerService>();
  const config = mock<ConfigurationService>();
  config.get.mockReturnValue(fromPartial({ guestDashboard, appDir: '/assets' }));
  config.getConfig.mockReturnValue(fromPartial({ directories: { dataDir: '/data', appDataDir: '/apps' } }));
  const repository = mock<AppStoreRepository>();
  repository.getAllAppStores.mockResolvedValue([createMockAppStore({ slug: 'store' }), createMockAppStore({ slug: 'disabled', enabled: false })]);
  repository.getEnabledAppStores.mockResolvedValue([]);
  const stores = new AppStoreService(logger, mock(), mock(), config, repository);
  const filesystem = mock<FilesystemService>();
  filesystem.readBinaryFile.mockResolvedValue(Buffer.from('logo'));
  filesystem.getFileEtag.mockResolvedValue('"logo"');
  const marketplace = new MarketplaceService(config, filesystem, logger, stores);
  await marketplace.initialize();

  const controller = new MarketplaceController(marketplace, stores);
  const res = mock<Response>();
  const request = (urn: string, options: Partial<Request> = {}) => controller.getImage(urn, res, fromPartial({ headers: {}, ...options }));
  return { request, res, repository, filesystem };
};

test.each(['demo:store', 'demo:_user', 'demo:missing'])('denies hidden or missing %s before reading files or comparing ETags', async (urn) => {
  const { request, filesystem, res } = await setup();
  await expect(request(urn, { headers: { 'if-none-match': '"logo"' } })).rejects.toThrow(NotFoundException);
  expect(filesystem.readBinaryFile).not.toHaveBeenCalled();
  expect(res.status).not.toHaveBeenCalled();
});

test('denies guest images when the guest dashboard is off', async () => {
  const { request, repository } = await setup(false);
  repository.getGuestApp.mockResolvedValue({ id: 1 });
  await expect(request('demo:store')).rejects.toThrow(NotFoundException);
});

test('denies guest images from disabled stores', async () => {
  const { request, repository } = await setup();
  repository.getGuestApp.mockResolvedValue({ id: 1 });
  await expect(request('demo:disabled')).rejects.toThrow(NotFoundException);
});

test.each(['store', '_user'])('serves an explicitly shared guest logo from %s without shared caching', async (slug) => {
  const { request, repository, res } = await setup();
  repository.getGuestApp.mockResolvedValue({ id: 1 });
  await request(`demo:${slug}`);
  expect(repository.getGuestApp).toHaveBeenCalledWith('demo', slug);
  expect(res.set).toHaveBeenCalledWith('Cache-Control', 'private, no-store');
  expect(res.send).toHaveBeenCalledWith(Buffer.from('logo'));
});

test('only dashboard authentication grants access to private logos', async () => {
  const { request, res } = await setup(false);
  const user = fromPartial<NonNullable<Request['user']>>({ id: 1 });
  await expect(request('demo:_user', { user, authMethod: 'forward-auth' })).rejects.toThrow(NotFoundException);
  await request('demo:_user', { user, authMethod: 'session' });
  expect(res.send).toHaveBeenCalledWith(Buffer.from('logo'));
});
