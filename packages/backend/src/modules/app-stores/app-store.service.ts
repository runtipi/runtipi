import { TranslatableError } from '@/common/error/translatable-error';
import { ConfigurationService } from '@/core/config/configuration.service';
import { LoggerService } from '@/core/logger/logger.service';
import { BadRequestException, HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import slugify from 'slugify';
import type { UpdateAppStoreBodyDto } from '../marketplace/dto/marketplace.dto';
import { RepoEventsQueue } from '../queue/entities/repo-events';
import { AppStoreRepository } from './app-store.repository';
import { ReposHelpers } from './repos.helpers';

export const RESERVED_APP_STORE_SLUGS = ['_user'];

@Injectable()
export class AppStoreService {
  constructor(
    private readonly logger: LoggerService,
    private readonly repoQueue: RepoEventsQueue,
    private readonly repoHelpers: ReposHelpers,
    private readonly config: ConfigurationService,
    private readonly appStoreRepository: AppStoreRepository,
  ) {
    this.repoQueue.onEvent(async (data, reply) => {
      switch (data.command) {
        case 'update_all': {
          await this.pullRepositories();
          await reply({ success: true, message: 'All repos updated' });
          break;
        }
        case 'clone_all': {
          const stores = await this.appStoreRepository.getEnabledAppStores();
          for (const store of stores) {
            await this.repoHelpers.cloneRepo(store.url, store.slug);
          }
          await reply({ success: true, message: 'All repos cloned' });
          break;
        }
        case 'clone': {
          const { success, message } = await this.repoHelpers.cloneRepo(data.url, data.id);
          await reply({ success, message });
          break;
        }
        case 'update': {
          const { success, message } = await this.repoHelpers.pullRepo(data.url, data.id);
          await reply({ success, message });
          break;
        }
      }
    });
  }

  public async pullRepositories() {
    const repositories = await this.appStoreRepository.getEnabledAppStores();

    const failures: string[] = [];
    for (const repo of repositories) {
      this.logger.debug(`Pulling repo ${repo.url}`);
      try {
        const result = await this.repoHelpers.pullRepo(repo.url, repo.slug);
        if (!result.success) failures.push(repo.slug);
      } catch (error) {
        this.logger.error(`Could not refresh app store ${repo.slug}`, error);
        failures.push(repo.slug);
      }
    }

    if (failures.length) throw new Error(`Could not refresh app store${failures.length === 1 ? '' : 's'} ${failures.join(', ')}`);

    return { success: true };
  }

  /**
   * Migrate the legacy repo to the new app store system
   *
   * @returns The ID of the migrated repo
   */
  public async migrateLegacyRepo() {
    const { deprecatedAppsRepoUrl, deprecatedAppsRepoId } = this.config.getConfig();

    if (!deprecatedAppsRepoUrl) {
      this.logger.debug('Skipping repo migration, no deprecated repo URL to migrate');
      return;
    }

    const existing = await this.appStoreRepository.getAppStoreByHash('migrated');
    if (existing) {
      this.logger.info('Migrating default repo');
      await this.appStoreRepository.updateAppStoreHashAndUrl(existing.slug, { url: deprecatedAppsRepoUrl, hash: deprecatedAppsRepoId });
    }
  }

  public async isGuestAppVisible(appName: string, storeSlug: string) {
    if (!this.config.get('userSettings').guestDashboard) return false;

    return Boolean(await this.appStoreRepository.getGuestApp(appName, storeSlug));
  }

  public async getEnabledAppStores() {
    return this.appStoreRepository.getEnabledAppStores();
  }

  public async getAllAppStores() {
    return this.appStoreRepository.getAllAppStores();
  }

  /**
   * Given an app store ID and the new data, update the app store in the database
   *
   * @param slug The ID of the app store to update
   * @param body The new data to update the app store with
   */
  public async updateAppStore(slug: string, body: UpdateAppStoreBodyDto) {
    return this.appStoreRepository.updateAppStore(slug, body);
  }

  /**
   * Given an app store ID, delete it from the database and the filesystem
   *
   * @param slug The ID of the app store to delete
   */
  public async deleteAppStore(slug: string) {
    const stores = await this.appStoreRepository.getAllAppStores();
    const store = stores.find((appStore) => appStore.slug === slug);

    if (!store) {
      throw new NotFoundException(`App store ${slug} not found`);
    }

    if (stores.length === 1) {
      throw new TranslatableError('APP_STORE_DELETE_ERROR_LAST_STORE', {}, HttpStatus.BAD_REQUEST);
    }

    const count = await this.appStoreRepository.getAppCountForStore(slug);

    if (count && count.count > 0) {
      throw new TranslatableError('APP_STORE_DELETE_ERROR_APPS_EXIST', {}, HttpStatus.BAD_REQUEST);
    }

    await this.appStoreRepository.removeAppStoreEntity(slug);
    await this.repoHelpers.deleteRepo(slug);

    return { success: true };
  }

  public async createAppStore(body: { url: string; name: string }) {
    if (this.config.get('demoMode')) {
      throw new TranslatableError('SERVER_ERROR_NOT_ALLOWED_IN_DEMO');
    }

    if (RESERVED_APP_STORE_SLUGS.includes(body.name.trim().toLowerCase())) {
      throw new TranslatableError('SERVER_ERROR_APP_STORE_NAME_RESERVED', { name: body.name }, HttpStatus.BAD_REQUEST);
    }

    const hash = this.repoHelpers.getRepoHash(body.url);
    const existing = await this.appStoreRepository.getAppStoreByHash(hash);
    if (existing) {
      throw new TranslatableError('SERVER_ERROR_APP_STORE_ALREADY_EXISTS', {}, HttpStatus.CONFLICT);
    }

    const slug = slugify(body.name, { lower: true, trim: true });

    if (!slug || !/^[a-z0-9_-]+$/.test(slug)) {
      throw new BadRequestException('Invalid app store name');
    }

    const existingSlug = await this.appStoreRepository.getAppStoreBySlug(slug);
    if (existingSlug) {
      throw new TranslatableError('SERVER_ERROR_DUPLICATE_APP_STORE_NAME', {}, HttpStatus.CONFLICT);
    }

    const created = await this.appStoreRepository.createAppStore({ ...body, slug });
    const { success } = await this.repoHelpers.cloneRepo(body.url, created.slug);

    if (!success) {
      await this.appStoreRepository.removeAppStoreEntity(created.slug);
      throw new TranslatableError('APP_STORE_CLONE_ERROR', { url: body.url }, HttpStatus.BAD_REQUEST);
    }

    return created;
  }

  public async getAppCountForStore(slug: string) {
    return this.appStoreRepository.getAppCountForStore(slug);
  }

  public async deleteAllRepos() {
    await this.repoHelpers.deleteAllRepos();
  }
}
