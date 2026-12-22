import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import { createServer } from 'node:net';
import path from 'node:path';
import { FilesystemService } from '@/core/filesystem/filesystem.service';
import { mockPlatform } from '@/tests/helpers/mock-platform';
import type { LoggerService } from '@/core/logger/logger.service';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { BackupArchive } from '../backup-archive';

vi.unmock('fs');
vi.unmock('node:fs');
vi.unmock('node:fs/promises');

describe.skipIf(process.platform === 'win32')('Backup staging on a real filesystem', () => {
  let root: string;
  let source: string;
  let destination: string;
  let archive: BackupArchive;
  const logger = mock<LoggerService>();

  beforeEach(async () => {
    root = await fs.mkdtemp('/tmp/runtipi-stage-');
    source = path.join(root, 'source');
    destination = path.join(root, 'backup', 'data');
    await fs.mkdir(source);
    archive = new BackupArchive(new FilesystemService(logger), logger);
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it('backs up contained links across directories as independent regular files', async () => {
    await fs.mkdir(path.join(source, 'nested'));
    await fs.writeFile(path.join(source, 'data'), 'original');
    await fs.link(path.join(source, 'data'), path.join(source, 'nested', 'alias'));

    await archive.stageBackupDirectory(source, destination, 'app data');

    await expect(fs.readFile(path.join(destination, 'data'), 'utf8')).resolves.toBe('original');
    await fs.writeFile(path.join(destination, 'data'), 'changed');
    await expect(fs.readFile(path.join(destination, 'nested', 'alias'), 'utf8')).resolves.toBe('original');
  });

  describe('bind-mounted directories', () => {
    mockPlatform('darwin');

    beforeEach(async () => {
      const data = path.join(source, 'data');
      await fs.mkdir(data);
      await fs.writeFile(path.join(data, 'file'), 'original');
      await fs.symlink(data, path.join(source, 'mount'));

      // Simulate a bind mount without privileges by exposing the directory through both paths.
      vi.spyOn(fs, 'lstat').mockImplementation(fs.stat);
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('preserves both paths for each contained hard link', async () => {
      await fs.link(path.join(source, 'data', 'file'), path.join(source, 'data', 'second'));

      await archive.stageBackupDirectory(source, destination, 'app data');

      for (const directory of ['data', 'mount']) {
        for (const file of ['file', 'second']) {
          const target = path.join(destination, directory, file);
          await expect(fs.readFile(target, 'utf8')).resolves.toBe('original');
          expect((await fs.stat(target)).nlink).toBe(1);
        }
      }
    });

    it('does not count a second view of one entry toward an external link', async () => {
      await fs.link(path.join(source, 'data', 'file'), path.join(root, 'outside'));

      await expect(archive.stageBackupDirectory(source, destination, 'app data')).rejects.toMatchObject({
        cause: expect.objectContaining({ message: expect.stringContaining('hard link outside backup selection') }),
      });
      await expect(fs.access(destination)).rejects.toMatchObject({ code: 'ENOENT' });
    });
  });

  it('rejects a group when a third link is excluded by the filter', async () => {
    const file = path.join(source, 'data');
    const excluded = path.join(source, 'excluded');
    await fs.writeFile(file, 'original');
    await fs.link(file, path.join(source, 'alias'));
    await fs.link(file, excluded);

    await expect(archive.stageBackupDirectory(source, destination, 'app data', (name) => name !== excluded)).rejects.toThrow(
      'Failed to copy app data',
    );
    await expect(fs.access(destination)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('rejects a device and reports its path', async () => {
    await expect(archive.stageBackupDirectory('/dev/null', destination, 'app data')).rejects.toMatchObject({
      cause: expect.objectContaining({ message: expect.stringContaining('device at /dev/null') }),
    });
  });

  it('warns and skips sockets and named pipes while preserving adjacent data', async () => {
    const socket = path.join(source, 'socket');
    const pipe = path.join(source, 'pipe');
    await fs.writeFile(path.join(source, 'data'), 'original');
    execFileSync('mkfifo', [pipe]);
    const server = createServer().listen(socket);
    try {
      await once(server, 'listening');
      await archive.stageBackupDirectory(source, destination, 'app data');

      expect(await fs.readdir(destination)).toEqual(['data']);
      expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining(`socket during backup: ${socket}`));
      expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining(`named pipe during backup: ${pipe}`));
    } finally {
      server.close();
    }
  });
});
