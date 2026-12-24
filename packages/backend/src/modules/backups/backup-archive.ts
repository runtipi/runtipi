import fs from 'node:fs';
import path from 'node:path';
import { pLimit } from '@/common/helpers/file-helpers';
import type { ArchiveEntry } from '@/core/archive/archive.service';
import type { FilesystemService } from '@/core/filesystem/filesystem.service';
import type { LoggerService } from '@/core/logger/logger.service';

export const migrationMetadataFilename = 'runtipi-migrations.json';

type HardLinkGroup = {
  source: string;
  count: bigint;
  ctimeNs: bigint;
  entries: Set<string>;
  destinations: string[];
  stagedFile?: string;
};

type BackupWalk = {
  filter?: fs.CopyOptions['filter'];
  links: Map<string, HardLinkGroup>;
};

export class BackupArchive {
  constructor(
    private readonly filesystem: FilesystemService,
    private readonly logger: LoggerService,
  ) {}

  public validateRestoreArchiveEntries(entries: ArchiveEntry[]) {
    const entryPaths = new Map<string, string>();

    for (const entry of entries) {
      if (entry.type !== '-' && entry.type !== 'd' && entry.type !== 'l') {
        throw new Error('Backup contains unsupported file types');
      }

      const entryPath = this.normalizeArchiveEntryPath(entry.path);

      if (entryPaths.has(entryPath)) {
        throw new Error('Backup contains duplicate file paths');
      }
      entryPaths.set(entryPath, entry.type);

      if (entryPath === '.') {
        if (entry.type !== 'd') {
          throw new Error('Backup contains unsupported file types');
        }
        continue;
      }

      const rootName = entryPath.split('/')[0];

      const isMetadata = entryPath === migrationMetadataFilename && entry.type === '-';
      const isAppEntry = rootName === 'app-data' || rootName === 'app' || rootName === 'user-config';
      if (!isMetadata && !isAppEntry) {
        throw new Error('Backup contains unsupported file types');
      }
      if (isAppEntry && entryPath === rootName && entry.type !== 'd') {
        throw new Error('Backup contains unsupported file types');
      }
    }

    for (const entryPath of entryPaths.keys()) {
      let parent = path.posix.dirname(entryPath);

      while (parent !== '.') {
        const parentType = entryPaths.get(parent);
        if (parentType && parentType !== 'd') {
          throw new Error('Backup contains unsupported file types');
        }
        parent = path.posix.dirname(parent);
      }
    }
  }

  private normalizeArchiveEntryPath(entryPath: string) {
    if (path.posix.isAbsolute(entryPath)) {
      throw new Error('Backup contains unsupported file types');
    }

    const normalizedPath = path.posix.normalize(entryPath.replace(/^(\.\/)+/, '')).replace(/\/+$/, '') || '.';

    if (normalizedPath === '..' || normalizedPath.startsWith('../')) {
      throw new Error('Backup contains unsupported file types');
    }

    return normalizedPath;
  }

  public async validateRestoreDirectory(
    directory: string,
    options: { allowSymlinks: boolean; optional?: boolean; rejectHardLinks?: boolean },
    runFsOperation = pLimit(16),
  ) {
    const directoryStats = await runFsOperation(() => fs.promises.lstat(directory)).catch((error: NodeJS.ErrnoException) => {
      if (options.optional && error.code === 'ENOENT') {
        return null;
      }

      throw error;
    });

    if (!directoryStats) {
      return;
    }

    if (!directoryStats.isDirectory()) {
      throw new Error('Backup contains unsupported file types');
    }

    const entries = await runFsOperation(() => fs.promises.readdir(directory, { withFileTypes: true }));
    let nextEntryIndex = 0;

    const workers = Array.from({ length: Math.min(16, entries.length) }, async () => {
      while (nextEntryIndex < entries.length) {
        const entry = entries[nextEntryIndex];
        nextEntryIndex += 1;

        if (!entry) {
          continue;
        }

        const entryPath = path.join(directory, entry.name);

        if (entry.isSymbolicLink()) {
          if (!options.allowSymlinks) {
            throw new Error('Backup contains unsupported file types');
          }

          continue;
        }

        if (entry.isDirectory()) {
          await this.validateRestoreDirectory(entryPath, options, runFsOperation);
          continue;
        }

        if (entry.isFile()) {
          if (options.rejectHardLinks) {
            const stats = await runFsOperation(() => fs.promises.lstat(entryPath));

            if (stats.nlink > 1) {
              throw new Error('Backup contains unsupported file types');
            }
          }

          continue;
        }

        throw new Error('Backup contains unsupported file types');
      }
    });

    await Promise.all(workers);
  }

  public async stageBackupDirectory(source: string, destination: string, name: string, filter?: fs.CopyOptions['filter']) {
    const quarantine = path.join(path.dirname(destination), '.backup-quarantine', path.basename(destination));
    try {
      await this.copySourceToQuarantine(source, quarantine, filter);
    } catch (error) {
      this.logger.error(`Error copying ${name} to backup quarantine:`, error);
      throw new Error(`Failed to copy ${name} for backup`, { cause: error });
    }

    const quarantineStats = await fs.promises.lstat(quarantine);
    if (!quarantineStats.isDirectory()) {
      throw new Error('Backup contains unsupported file types');
    }

    await this.validateRestoreDirectory(quarantine, { allowSymlinks: true, rejectHardLinks: true });

    const copiedToArchive = await this.filesystem.copyDirectory(quarantine, destination, { dereference: false, verbatimSymlinks: true });
    if (!copiedToArchive) {
      throw new Error(`Failed to copy ${name} for backup`);
    }

    if (!(await this.filesystem.removeDirectory(path.dirname(quarantine)))) {
      throw new Error('Failed to remove backup quarantine');
    }
  }

  private async copySourceToQuarantine(source: string, destination: string, filter?: fs.CopyOptions['filter']) {
    const walk: BackupWalk = { filter, links: new Map() };
    await this.copyEntry(source, destination, source, walk);

    for (const group of walk.links.values()) {
      if (!group.stagedFile || BigInt(group.entries.size) !== group.count) {
        throw new Error(`Backup contains unsupported file types: hard link outside backup selection at ${group.source}`);
      }

      for (const destination of group.destinations) {
        await fs.promises.copyFile(group.stagedFile, destination);
      }
    }
  }

  private skipSpecialFile(entry: fs.Dirent | fs.BigIntStats, source: string) {
    if (entry.isSocket() || entry.isFIFO()) {
      this.logger.warn(`Skipping ${entry.isSocket() ? 'socket' : 'named pipe'} during backup: ${source}`);
      return true;
    }

    if (entry.isBlockDevice() || entry.isCharacterDevice()) {
      const type = entry.isBlockDevice() ? 'block device' : 'character device';
      throw new Error(`Backup contains unsupported file types: ${type} at ${source}`);
    }

    return false;
  }

  private async copyRegularFile(source: string, destination: string, original: string, stats: fs.BigIntStats, walk: BackupWalk, handlePath?: string) {
    if (stats.nlink === 1n) {
      await this.copyFileFromHandle(handlePath ?? source, destination);
      return;
    }

    // Count directory entries, not paths: a bind mount can expose the same entry twice.
    const parent = await fs.promises.stat(path.dirname(source), { bigint: true });
    const entry = `${parent.dev}:${parent.ino}:${path.basename(original)}`;
    const key = `${stats.dev}:${stats.ino}`;
    let group = walk.links.get(key);
    if (!group) {
      group = { source: original, count: stats.nlink, ctimeNs: stats.ctimeNs, entries: new Set(), destinations: [] };
      walk.links.set(key, group);
    }

    if (stats.nlink !== group.count || stats.ctimeNs !== group.ctimeNs) {
      throw new Error(`Backup contains unsupported file types: inconsistent hard link at ${original}`);
    }

    group.entries.add(entry);

    // Capture the contents while the verified handle is open. More aliases may appear later.
    if (!group.stagedFile && BigInt(group.entries.size) === group.count) {
      await this.copyFileFromHandle(handlePath ?? source, destination);
      group.stagedFile = destination;
    } else {
      group.destinations.push(destination);
    }
  }

  private async copyEntry(source: string, destination: string, original: string, walk: BackupWalk, entry?: fs.Dirent): Promise<void> {
    if (walk.filter && !(await walk.filter(original, destination))) {
      return;
    }

    if (process.platform !== 'linux') {
      await this.copySourceToQuarantineOutsideLinux(source, destination, walk);
      return;
    }

    // Linux cannot open Unix sockets and opening devices can have side effects.
    if (entry && this.skipSpecialFile(entry, original)) {
      return;
    }

    const openFlags = fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK;
    let sourceHandle: fs.promises.FileHandle;

    try {
      sourceHandle = await fs.promises.open(source, openFlags);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ELOOP') {
        throw error;
      }

      await fs.promises.mkdir(path.dirname(destination), { recursive: true });
      await fs.promises.symlink(await fs.promises.readlink(source), destination);
      return;
    }

    try {
      const stats = await sourceHandle.stat({ bigint: true });
      const sourceHandlePath = `/proc/self/fd/${sourceHandle.fd}`;

      if (stats.isFile()) {
        await this.copyRegularFile(source, destination, original, stats, walk, sourceHandlePath);
        return;
      }

      if (!stats.isDirectory()) {
        if (this.skipSpecialFile(stats, original)) {
          return;
        }
        throw new Error(`Backup contains unsupported file types: special file at ${original}`);
      }

      await fs.promises.mkdir(destination, { recursive: true });
      const directory = await fs.promises.opendir(sourceHandlePath);
      for await (const entry of directory) {
        await this.copyEntry(
          path.join(sourceHandlePath, entry.name),
          path.join(destination, entry.name),
          path.join(original, entry.name),
          walk,
          entry,
        );
      }
    } finally {
      await sourceHandle.close().catch((error) => this.logger.warn(`Failed to close backup file ${source}`, error));
    }
  }

  public async copyRestoreArchive(source: string, destination: string): Promise<void> {
    if (process.platform !== 'linux') {
      const stats = await fs.promises.lstat(source);
      if (!stats.isFile()) {
        throw new Error('The backup file does not exist');
      }

      await fs.promises.copyFile(source, destination);
      return;
    }

    const openFlags = fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK;
    let sourceHandle: fs.promises.FileHandle;

    try {
      sourceHandle = await fs.promises.open(source, openFlags);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ELOOP') {
        throw new Error('The backup file does not exist');
      }
      throw error;
    }

    try {
      if (!(await sourceHandle.stat()).isFile()) {
        throw new Error('The backup file does not exist');
      }

      await this.copyFileFromHandle(`/proc/self/fd/${sourceHandle.fd}`, destination);
    } finally {
      await sourceHandle.close().catch((error) => this.logger.warn(`Failed to close backup file ${source}`, error));
    }
  }

  private async copyFileFromHandle(sourceHandlePath: string, destination: string): Promise<void> {
    await fs.promises.mkdir(path.dirname(destination), { recursive: true });
    await fs.promises.copyFile(sourceHandlePath, destination);
  }

  private async copySourceToQuarantineOutsideLinux(source: string, destination: string, walk: BackupWalk) {
    const stats = await fs.promises.lstat(source, { bigint: true });
    if (stats.isSymbolicLink()) {
      await fs.promises.mkdir(path.dirname(destination), { recursive: true });
      await fs.promises.symlink(await fs.promises.readlink(source), destination);
      return;
    }

    if (stats.isFile()) {
      await this.copyRegularFile(source, destination, source, stats, walk);
      return;
    }

    if (this.skipSpecialFile(stats, source)) {
      return;
    }
    if (!stats.isDirectory()) {
      throw new Error(`Backup contains unsupported file types: special file at ${source}`);
    }

    await fs.promises.mkdir(destination, { recursive: true });
    for (const entry of await fs.promises.readdir(source)) {
      const child = path.join(source, entry);
      await this.copyEntry(child, path.join(destination, entry), child, walk);
    }
  }
}
