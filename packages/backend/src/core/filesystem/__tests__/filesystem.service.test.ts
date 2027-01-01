import fs from 'node:fs';
import { EOL } from 'node:os';
import { afterEach, expect, test, vi } from 'vitest';
import { FilesystemService } from '../filesystem.service';

afterEach(() => vi.restoreAllMocks());

test('removes the created temporary directory when chmod fails', async () => {
  const logger = { error: vi.fn() } as never;
  const filesystem = new FilesystemService(logger);
  const chmodError = new Error('chmod failed');
  const directory = '/tmp/runtipi-created';
  vi.spyOn(fs.promises, 'mkdtemp').mockResolvedValue(directory);
  vi.spyOn(fs.promises, 'chmod').mockRejectedValue(chmodError);
  const removeDirectory = vi.spyOn(fs.promises, 'rmdir').mockRejectedValue(new Error('cleanup failed'));

  await expect(filesystem.createTempDirectory('/tmp/runtipi-')).rejects.toThrow(chmodError);
  expect(removeDirectory).toHaveBeenCalledWith(directory);
});

test('removes the created temporary directory when it is not private', async () => {
  const logger = { error: vi.fn() } as never;
  const filesystem = new FilesystemService(logger);
  const directory = '/tmp/runtipi-created';
  vi.spyOn(fs.promises, 'mkdtemp').mockResolvedValue(directory);
  vi.spyOn(fs.promises, 'chmod').mockResolvedValue(undefined);
  vi.spyOn(fs.promises, 'stat').mockResolvedValue({ mode: 0o755 } as never);
  const removeDirectory = vi.spyOn(fs.promises, 'rmdir').mockResolvedValue(undefined);

  await expect(filesystem.createTempDirectory('/tmp/runtipi-')).rejects.toThrow('not private');
  expect(removeDirectory).toHaveBeenCalledWith(directory);
});

test('resolves YAML merge keys when reading a compose file', async () => {
  const logger = { error: vi.fn(), debug: vi.fn() } as never;
  const filesystem = new FilesystemService(logger);
  const source = `services:
  app: &app
    image: example:latest
  worker:
    <<: *app
    command: run
`;
  vi.spyOn(fs.promises, 'readFile').mockResolvedValue(source);

  const result = await filesystem.readYamlFile('/tmp/runtipi-merge.yml');

  expect(result).toEqual({
    services: {
      app: { image: 'example:latest' },
      worker: { image: 'example:latest', command: 'run' },
    },
  });
});

test('controls EOL appending for text writes', async () => {
  const logger = { error: vi.fn() } as never;
  const filesystem = new FilesystemService(logger);
  const source = 'services: {}';
  vi.spyOn(fs.promises, 'mkdir').mockResolvedValue(undefined);
  const writeFile = vi.spyOn(fs.promises, 'writeFile').mockResolvedValue(undefined);

  await filesystem.writeTextFile('/tmp/runtipi-default.yml', source);
  await filesystem.writeTextFile('/tmp/runtipi-raw.yml', source, { appendEol: false });

  expect(writeFile).toHaveBeenNthCalledWith(1, '/tmp/runtipi-default.yml', `${source}${EOL}`, 'utf8');
  expect(writeFile).toHaveBeenNthCalledWith(2, '/tmp/runtipi-raw.yml', source, 'utf8');
});
