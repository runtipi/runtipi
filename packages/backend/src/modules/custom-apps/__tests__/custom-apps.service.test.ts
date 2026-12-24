import { createAppUrn } from '@/common/helpers/app-helpers';
import { ConfigurationService } from '@/core/config/configuration.service';
import { FilesystemService } from '@/core/filesystem/filesystem.service';
import { LoggerService } from '@/core/logger/logger.service';
import { AppsRepository } from '@/modules/apps/apps.repository';
import { dynamicComposeSchemaYaml, parseComposeYaml } from '@runtipi/common/schemas';
import { fromAny, fromPartial } from '@total-typescript/shoehorn';
import { beforeEach, describe, expect, it } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { CustomAppService } from '../custom-apps.service';
import { CreateCustomAppDto } from '../dto/custom-apps.dto';

const rawConfig = `x-runtipi:
  schema_version: 2
services:
  app: &app
    image: app:latest
    x-runtipi:
      is_main: true
      internal_port: 3000
  worker:
    <<: *app
    command: run
`;

describe('CustomAppService', () => {
  let service: CustomAppService;
  let mockFilesystem: ReturnType<typeof mock<FilesystemService>>;
  let mockAppsRepository: ReturnType<typeof mock<AppsRepository>>;
  let mockConfigService: ReturnType<typeof mock<ConfigurationService>>;
  let mockLogger: ReturnType<typeof mock<LoggerService>>;

  const mockAppUrn = createAppUrn('test-app', '_user');

  beforeEach(() => {
    mockFilesystem = mock<FilesystemService>();
    mockAppsRepository = mock<AppsRepository>();
    mockConfigService = mock<ConfigurationService>();
    mockLogger = mock<LoggerService>();

    mockConfigService.get.mockImplementation(
      fromAny((key: string) => {
        if (key === 'directories') return { dataDir: '/data' };
        if (key === 'demoMode') return false;
        return undefined;
      }),
    );
    mockAppsRepository.getAppByUrn.mockResolvedValue(fromPartial({ id: 1 }));
    mockFilesystem.writeTextFile.mockResolvedValue(true);

    service = new CustomAppService(mockLogger, mockFilesystem, mockConfigService, mockAppsRepository);
  });

  it('preserves authored YAML extensions when rawConfig is provided', async () => {
    const config = dynamicComposeSchemaYaml.assert(parseComposeYaml(rawConfig.replace('command: run', 'command: start')));

    await service.updateCustomApp(mockAppUrn, config, rawConfig);

    const writtenConfig = mockFilesystem.writeTextFile.mock.calls[0]?.[1] ?? '';
    expect(mockFilesystem.readTextFile).not.toHaveBeenCalled();
    expect(writtenConfig).toContain('&app');
    expect(writtenConfig).toContain('<<: *app');
    expect(writtenConfig).toContain('command: start');
    expect(parseComposeYaml(writtenConfig)).toEqual(config);
  });

  it('passes rawConfig through when creating a custom app', async () => {
    const config = dynamicComposeSchemaYaml.assert(parseComposeYaml(rawConfig.replace('command: run', 'command: start')));
    mockAppsRepository.getAppByUrn.mockResolvedValue(fromAny(null));
    mockFilesystem.createDirectories.mockResolvedValue(true);
    mockFilesystem.createDirectory.mockResolvedValue(true);
    mockFilesystem.writeJsonFile.mockResolvedValue(true);

    await service.createCustomApp(CreateCustomAppDto.schema.assert({ name: 'test-app', config, rawConfig }));

    const composeCall = mockFilesystem.writeTextFile.mock.calls.find(([filePath]) => filePath === '/data/apps/_user/test-app/docker-compose.yml');
    const writtenConfig = composeCall?.[1] ?? '';
    expect(writtenConfig).toContain('&app');
    expect(writtenConfig).toContain('<<: *app');
    expect(parseComposeYaml(writtenConfig)).toEqual(config);
  });

  it('falls back to preserving the existing file when rawConfig is invalid', async () => {
    const config = dynamicComposeSchemaYaml.assert(parseComposeYaml(rawConfig.replace('command: run', 'command: start')));
    mockFilesystem.readTextFile.mockResolvedValue(rawConfig);

    await service.updateCustomApp(mockAppUrn, config, 'invalid: [');

    const writtenConfig = mockFilesystem.writeTextFile.mock.calls[0]?.[1] ?? '';
    expect(writtenConfig).toContain('&app');
    expect(writtenConfig).toContain('<<: *app');
    expect(parseComposeYaml(writtenConfig)).toEqual(config);
  });
});
