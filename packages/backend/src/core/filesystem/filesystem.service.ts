import fs from 'node:fs';
import yaml from 'yaml';
import { EOL } from 'node:os';
import path from 'node:path';
import { APP_DATA_DIR, APP_DIR, DATA_DIR } from '@/common/constants';
import { LoggerService } from '@/core/logger/logger.service';
import { Injectable } from '@nestjs/common';
import { type } from 'arktype';

@Injectable()
export class FilesystemService {
  constructor(private readonly logger: LoggerService) {}

  public getSafeFilePath(filePath: string): string {
    // Define allowed directories as absolute paths
    const allowedDirs = [
      path.resolve(APP_DIR),
      path.resolve(APP_DATA_DIR),
      path.resolve(DATA_DIR),
      path.resolve('/host/proc/'),
      path.resolve('/tmp/'),
    ];

    // Resolve and normalize the file path to an absolute path
    const resolvedPath = path.resolve(filePath);

    for (const dir of allowedDirs) {
      if (path.relative(dir, resolvedPath).startsWith('..')) {
        continue; // If relative path starts with '..', it's outside the allowed dir
      }

      return resolvedPath;
    }

    this.logger.error(`File path "${filePath}" is not allowed. Resolved: "${resolvedPath}"`);
    throw new Error('File path is not allowed');
  }

  async readJsonFile<T extends object>(filePath: string, schema?: (data: unknown) => T | type.errors): Promise<T | null> {
    try {
      const fileContent = await fs.promises.readFile(this.getSafeFilePath(filePath), 'utf8');
      const parsedContent = JSON.parse(fileContent);

      if (schema) {
        const validatedContent = schema(parsedContent);
        if (validatedContent instanceof type.errors) {
          this.logger.debug(`File ${filePath} validation error:`, validatedContent.summary);
          return null;
        }
        return validatedContent;
      }

      return parsedContent;
    } catch (error) {
      this.logger.debug(`Error reading file ${filePath}:`, error);
      return null;
    }
  }

  async readYamlFile<T extends object>(filePath: string, schema?: (data: unknown) => T | type.errors): Promise<T | null> {
    try {
      const fileContent = await fs.promises.readFile(this.getSafeFilePath(filePath), 'utf8');
      const parsedContent = yaml.parse(fileContent, { merge: true });

      if (schema) {
        const validatedContent = schema(parsedContent);
        if (validatedContent instanceof type.errors) {
          this.logger.debug(`File ${filePath} validation error:`, validatedContent.summary);
          return null;
        }
        return validatedContent;
      }

      return parsedContent as T;
    } catch (error) {
      this.logger.debug(`Error reading YAML file ${filePath}:`, error);
      return null;
    }
  }

  async readTextFile(filePath: string): Promise<string | null> {
    try {
      return await fs.promises.readFile(this.getSafeFilePath(filePath), 'utf8');
    } catch (error) {
      this.logger.debug(`Error reading file ${filePath}:`, error);
      return null;
    }
  }

  async readBinaryFile(filePath: string): Promise<Buffer | null> {
    try {
      return await fs.promises.readFile(this.getSafeFilePath(filePath));
    } catch (error) {
      this.logger.debug(`Error reading file ${filePath}:`, error);
      return null;
    }
  }

  async writeJsonFile<T>(filePath: string, data: T): Promise<boolean> {
    try {
      await fs.promises.writeFile(this.getSafeFilePath(filePath), `${JSON.stringify(data, null, 2)}${EOL}`, 'utf8');
      return true;
    } catch (error) {
      this.logger.error(`Error writing file ${filePath}:`, error);
      return false;
    }
  }

  async writeTextFile(filePath: string, content: string, options?: { appendEol?: boolean }): Promise<boolean> {
    try {
      await fs.promises.mkdir(this.getSafeFilePath(filePath.split('/').slice(0, -1).join('/')), { recursive: true });
      const contentToWrite = options?.appendEol === false ? content : `${content}${EOL}`;
      await fs.promises.writeFile(this.getSafeFilePath(filePath), contentToWrite, 'utf8');
      return true;
    } catch (error) {
      this.logger.error(`Error writing file ${filePath}:`, error);
      return false;
    }
  }

  async writePrivateTextFile(filePath: string, content: string) {
    try {
      await fs.promises.mkdir(this.getSafeFilePath(filePath.split('/').slice(0, -1).join('/')), { recursive: true });
      const safeFilePath = this.getSafeFilePath(filePath);
      await fs.promises.writeFile(safeFilePath, content, { encoding: 'utf8', mode: 0o600 });
      await fs.promises.chmod(safeFilePath, 0o600);
      return true;
    } catch (error) {
      this.logger.error(`Error writing private file ${filePath}:`, error);
      return false;
    }
  }

  async writeBinaryFile(filePath: string, data: Buffer): Promise<boolean> {
    try {
      await fs.promises.mkdir(this.getSafeFilePath(filePath.split('/').slice(0, -1).join('/')), { recursive: true });
      await fs.promises.writeFile(this.getSafeFilePath(filePath), data);
      return true;
    } catch (error) {
      this.logger.error(`Error writing binary file ${filePath}:`, error);
      return false;
    }
  }

  async pathExists(filePath: string): Promise<boolean> {
    return fs.promises
      .access(this.getSafeFilePath(filePath))
      .then(() => true)
      .catch(() => false);
  }

  async copyFile(src: string, dest: string): Promise<boolean> {
    try {
      await fs.promises.copyFile(this.getSafeFilePath(src), this.getSafeFilePath(dest));
      return true;
    } catch (error) {
      this.logger.error(`Error copying file from ${src} to ${dest}:`, error);
      return false;
    }
  }

  async createDirectory(dirPath: string): Promise<boolean> {
    try {
      await fs.promises.mkdir(this.getSafeFilePath(dirPath), { recursive: true });
      return true;
    } catch (error) {
      this.logger.error(`Error creating directory ${dirPath}:`, error);
      return false;
    }
  }

  async createDirectories(dirPaths: string[]): Promise<boolean> {
    for (const dirPath of dirPaths) {
      if (!(await this.createDirectory(this.getSafeFilePath(dirPath)))) {
        return false;
      }
    }
    return true;
  }

  async copyDirectory(src: string, dest: string, options: fs.CopyOptions = {}): Promise<boolean> {
    try {
      await fs.promises.cp(this.getSafeFilePath(src), this.getSafeFilePath(dest), { recursive: true, ...options });
      return true;
    } catch (error) {
      this.logger.error(`Error copying directory from ${src} to ${dest}:`, error);
      return false;
    }
  }

  async removeDirectory(dirPath: string): Promise<boolean> {
    try {
      await fs.promises.rm(this.getSafeFilePath(dirPath), { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      return true;
    } catch (error) {
      this.logger.error(`Error removing directory ${dirPath}:`, error);
      return false;
    }
  }

  async removeFile(filePath: string): Promise<boolean> {
    try {
      await fs.promises.unlink(this.getSafeFilePath(filePath));
      return true;
    } catch (error) {
      const errorCode = (error as NodeJS.ErrnoException).code;
      if (errorCode === 'ENOENT') {
        return true;
      }
      this.logger.error(`Error removing file ${filePath}:`, error);
      return false;
    }
  }

  async listFiles(dirPath: string): Promise<string[]> {
    try {
      return await fs.promises.readdir(this.getSafeFilePath(dirPath));
    } catch (error) {
      this.logger.error(`Error listing files in ${dirPath}:`, error);
      return [];
    }
  }

  async isDirectory(dirPath: string): Promise<boolean> {
    try {
      return (await fs.promises.lstat(this.getSafeFilePath(dirPath))).isDirectory();
    } catch {
      return false;
    }
  }

  async isFile(filePath: string): Promise<boolean> {
    try {
      return (await fs.promises.lstat(this.getSafeFilePath(filePath))).isFile();
    } catch {
      return false;
    }
  }

  async createTempDirectory(prefix: string): Promise<string | null> {
    const directory = await fs.promises.mkdtemp(prefix);
    try {
      await fs.promises.chmod(directory, 0o700);
      const stats = await fs.promises.stat(directory);
      const mode = stats.mode & 0o777;
      if (mode !== 0o700) {
        throw new Error(`Temporary directory ${directory} is not private`);
      }
    } catch (error) {
      await fs.promises.rmdir(directory).catch(() => undefined);
      throw error;
    }
    return directory;
  }

  async getStats(filePath: string) {
    return await fs.promises.stat(this.getSafeFilePath(filePath));
  }

  async getFileEtag(filePath: string): Promise<string | null> {
    try {
      const stats = await this.getStats(filePath);
      return `"${stats.size.toString(16)}-${stats.mtime.getTime().toString(16)}"`;
    } catch {
      return null;
    }
  }
}
