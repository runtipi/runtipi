import fs from 'node:fs';
import path from 'node:path';
import type { ConfigurationService } from '@/core/config/configuration.service';
import { FilesystemService } from '@/core/filesystem/filesystem.service';
import type { LoggerService } from '@/core/logger/logger.service';
import { fromPartial } from '@total-typescript/shoehorn';
import git from 'isomorphic-git';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, expect, onTestFinished, test, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { ReposHelpers } from '../repos.helpers';

vi.unmock('fs');
vi.unmock('node:fs');

const repoUrl = 'https://store.test/repo';
const server = setupServer();

const packetLine = (payload: string | Uint8Array) => {
  const body = Buffer.from(payload);
  const length = (body.length + 4).toString(16).padStart(4, '0');

  return Buffer.concat([Buffer.from(length), body]);
};

const advertiseRefs = (...refs: string[]) => {
  const advertisement = Buffer.concat([packetLine('# service=git-upload-pack\n'), Buffer.from('0000'), ...refs.map(packetLine), Buffer.from('0000')]);

  return http.get(
    `${repoUrl}/info/refs`,
    () => new HttpResponse(advertisement, { headers: { 'Content-Type': 'application/x-git-upload-pack-advertisement' } }),
  );
};

const publishStore = async (dir: string, content: string) => {
  await git.init({ fs, dir, defaultBranch: 'main' });

  const blob = await git.writeBlob({ fs, dir, blob: Buffer.from(content) });
  const tree = await git.writeTree({ fs, dir, tree: [{ mode: '100644', path: 'config.json', oid: blob, type: 'blob' }] });
  const author = { name: 'Test', email: 'test@example.com', timestamp: 0, timezoneOffset: 0 };
  const commit = await git.writeCommit({ fs, dir, commit: { tree, parent: [], author, committer: author, message: 'Store snapshot' } });
  const { packfile } = await git.packObjects({ fs, dir, oids: [commit, tree, blob], write: false });
  if (!packfile) {
    throw new Error('Expected an in-memory packfile');
  }

  const uploadPack = Buffer.concat([packetLine('NAK\n'), packetLine(Buffer.concat([Buffer.from([1]), packfile])), Buffer.from('0000')]);

  server.use(
    advertiseRefs(`${commit} HEAD\0side-band-64k shallow symref=HEAD:refs/heads/main\n`, `${commit} refs/heads/main\n`),
    http.post(
      `${repoUrl}/git-upload-pack`,
      () => new HttpResponse(uploadPack, { headers: { 'Content-Type': 'application/x-git-upload-pack-result' } }),
    ),
  );
};

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
afterAll(() => server.close());

const setup = async () => {
  const dataDir = await fs.promises.mkdtemp('/tmp/runtipi-repos-');
  onTestFinished(() => fs.promises.rm(dataDir, { recursive: true, force: true }));

  const gitConfigFile = path.join(dataDir, 'gitconfig');
  vi.stubEnv('GIT_CONFIG_GLOBAL', gitConfigFile);
  vi.stubEnv('PATH', dataDir);

  const configuration = mock<ConfigurationService>();
  configuration.get.calledWith('directories').mockReturnValue(fromPartial({ dataDir }));

  const logger = mock<LoggerService>();
  const filesystem = new FilesystemService(logger);
  const helpers = new ReposHelpers(logger, configuration, filesystem);

  return { helpers, dataDir, gitConfigFile, configuration, filesystem };
};

test.each([
  { name: 'missing', content: undefined },
  { name: 'populated', content: '[safe]\n\tdirectory = /another/repo\n[user]\n\tname = Test\n' },
  { name: 'bloated', content: `[safe]\n${'\tdirectory = /data/repos\n'.repeat(100_000)}` },
  { name: 'malformed', content: '\0\0\0' },
])('clones and pulls repositories independently of $name global Git config', async ({ content }) => {
  const { helpers, dataDir, gitConfigFile } = await setup();
  if (content !== undefined) {
    await fs.promises.writeFile(gitConfigFile, content);
    await fs.promises.utimes(gitConfigFile, 0, 0);
  }

  const remoteDir = path.join(dataDir, 'remote');
  await publishStore(remoteDir, 'initial store config');

  await expect(helpers.cloneRepo(repoUrl, 'store')).resolves.toEqual({ success: true, message: '' });

  const reposDir = path.join(dataDir, 'repos');
  const repoPath = path.join(reposDir, 'store');
  await expect(fs.promises.readFile(path.join(repoPath, 'config.json'), 'utf8')).resolves.toBe('initial store config');
  await fs.promises.chmod(reposDir, 0o700);

  for (let refresh = 0; refresh < 3; refresh++) {
    await expect(helpers.cloneRepo(repoUrl, 'store')).resolves.toEqual({ success: true, message: '' });
  }

  expect((await fs.promises.stat(reposDir)).mode & 0o777).toBe(0o755);

  await publishStore(remoteDir, 'updated store config');
  await expect(helpers.pullRepo(repoUrl, 'store')).resolves.toEqual({ success: true, message: '' });
  await expect(fs.promises.readFile(path.join(repoPath, 'config.json'), 'utf8')).resolves.toBe('updated store config');

  if (content === undefined) {
    await expect(fs.promises.stat(gitConfigFile)).rejects.toMatchObject({ code: 'ENOENT' });
  } else {
    await expect(fs.promises.readFile(gitConfigFile, 'utf8')).resolves.toBe(content);
    expect((await fs.promises.stat(gitConfigFile)).mtimeMs).toBe(0);
  }
});

test('reports clone failures when the remote is unavailable', async () => {
  const { helpers } = await setup();
  server.use(http.get(`${repoUrl}/info/refs`, () => new HttpResponse(null, { status: 503 })));

  await expect(helpers.cloneRepo(repoUrl, 'store')).resolves.toEqual({ success: false, message: expect.stringContaining('503') });
});

test('reports fetch failure without treating an existing development checkout as a successful refresh', async () => {
  const { helpers, dataDir, configuration } = await setup();
  configuration.get.calledWith('__prod__').mockReturnValue(false);
  await publishStore(path.join(dataDir, 'remote'), 'saved config');
  await helpers.cloneRepo(repoUrl, 'store');
  server.use(http.get(`${repoUrl}/info/refs`, () => new HttpResponse(null, { status: 503 })));

  await expect(helpers.pullRepo(repoUrl, 'store')).resolves.toMatchObject({ success: false });
  expect(await fs.promises.readFile(path.join(dataDir, 'repos', 'store', 'config.json'), 'utf8')).toBe('saved config');
});

const setupProductionStore = async () => {
  const { helpers, dataDir, configuration, filesystem } = await setup();
  configuration.get.calledWith('__prod__').mockReturnValue(true);

  const remoteDir = path.join(dataDir, 'remote');
  const reposDir = path.join(dataDir, 'repos');
  const repoPath = path.join(reposDir, 'store');
  await publishStore(remoteDir, 'saved config');
  await expect(helpers.cloneRepo(repoUrl, 'store')).resolves.toMatchObject({ success: true });
  await publishStore(remoteDir, 'updated config');

  return { helpers, filesystem, reposDir, repoPath };
};

test('keeps the existing app store when both the production refresh and the re-clone fail', async () => {
  const { helpers, reposDir, repoPath } = await setupProductionStore();
  server.use(http.get(`${repoUrl}/info/refs`, () => new HttpResponse(null, { status: 503 })));

  await expect(helpers.pullRepo(repoUrl, 'store')).resolves.toEqual({ success: false, message: expect.stringContaining('503') });

  await expect(fs.promises.readFile(path.join(repoPath, 'config.json'), 'utf8')).resolves.toBe('saved config');
  await expect(fs.promises.readdir(reposDir)).resolves.toEqual(['store']);
});

test('keeps the existing checkout when the remote advertises no refs during recovery', async () => {
  const { helpers, reposDir, repoPath } = await setupProductionStore();
  vi.spyOn(git, 'fetch').mockRejectedValueOnce(new Error('Broken checkout'));

  server.use(advertiseRefs());

  await expect(helpers.pullRepo(repoUrl, 'store')).resolves.toMatchObject({ success: false });
  await expect(fs.promises.readFile(path.join(repoPath, 'config.json'), 'utf8')).resolves.toBe('saved config');
  await expect(fs.promises.readdir(reposDir)).resolves.toEqual(['store']);
});

test.each([
  { name: 'the fetch fails', breakCheckout: () => vi.spyOn(git, 'fetch').mockRejectedValueOnce(new Error('Broken checkout')) },
  { name: 'there is no current branch', breakCheckout: () => vi.spyOn(git, 'currentBranch').mockResolvedValueOnce(undefined) },
])('replaces the production checkout with a fresh clone when $name', async ({ breakCheckout }) => {
  const { helpers, reposDir, repoPath } = await setupProductionStore();
  breakCheckout();

  await expect(helpers.pullRepo(repoUrl, 'store')).resolves.toEqual({ success: true, message: '' });

  await expect(fs.promises.readFile(path.join(repoPath, 'config.json'), 'utf8')).resolves.toBe('updated config');
  await expect(fs.promises.readdir(reposDir)).resolves.toEqual(['store']);
});

test.each(['backup', 'promotion'])('preserves the original checkout when %s fails', async (step) => {
  const { helpers, reposDir, repoPath } = await setupProductionStore();
  vi.spyOn(git, 'fetch').mockRejectedValueOnce(new Error('Broken checkout'));

  const rename = fs.promises.rename;
  const failure = new Error(`${step} failed`);
  const spy = vi.spyOn(fs.promises, 'rename').mockImplementation(async (from, to) => {
    const target = step === 'backup' ? from : to;
    if (target !== repoPath) return rename(from, to);

    spy.mockRestore();
    throw failure;
  });

  await expect(helpers.pullRepo(repoUrl, 'store')).resolves.toEqual({ success: false, message: failure.message });

  await expect(fs.promises.readFile(path.join(repoPath, 'config.json'), 'utf8')).resolves.toBe('saved config');
  await expect(fs.promises.readdir(reposDir)).resolves.toEqual(['store']);
});

test('retains the original checkout for manual recovery when rollback also fails', async () => {
  const { helpers, reposDir, repoPath } = await setupProductionStore();
  vi.spyOn(git, 'fetch').mockRejectedValueOnce(new Error('Broken checkout'));

  const rename = fs.promises.rename;
  vi.spyOn(fs.promises, 'rename').mockImplementation(async (from, to) => {
    if (to === repoPath) throw new Error('Cannot install checkout');
    await rename(from, to);
  });

  const result = await helpers.pullRepo(repoUrl, 'store');

  expect(result.success).toBe(false);
  const entries = await fs.promises.readdir(reposDir);
  expect(entries).toHaveLength(1);
  const [backup] = entries;
  if (!backup) throw new Error('Missing original checkout');

  const backupPath = path.join(reposDir, backup);
  expect(result.message).toContain(backupPath);
  await expect(fs.promises.readFile(path.join(backupPath, 'config.json'), 'utf8')).resolves.toBe('saved config');
});

test('retries failed cleanup on the next pull without removing active clones', async () => {
  const { helpers, filesystem, reposDir, repoPath } = await setupProductionStore();
  vi.spyOn(git, 'fetch').mockRejectedValueOnce(new Error('Broken checkout'));
  vi.spyOn(filesystem, 'removeDirectory').mockResolvedValueOnce(false);

  await expect(helpers.pullRepo(repoUrl, 'store')).resolves.toMatchObject({ success: true });
  await expect(fs.promises.readFile(path.join(repoPath, 'config.json'), 'utf8')).resolves.toBe('updated config');
  await expect(fs.promises.readdir(reposDir)).resolves.toHaveLength(2);

  await fs.promises.mkdir(path.join(reposDir, '.reclone-active'));
  await expect(helpers.pullRepo(repoUrl, 'store')).resolves.toMatchObject({ success: true });
  expect((await fs.promises.readdir(reposDir)).sort()).toEqual(['.reclone-active', 'store']);
});
