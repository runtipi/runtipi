import { describe, expect, it } from 'vitest';
import { alignComposeToOriginal, hasYamlExtensions, parseComposeYaml, patchComposeYaml } from '../utils/compose-yaml-document.js';
import { convertLegacyToYaml, convertYamlToLegacy } from '../utils/convert-legacy-schema.js';

const yaml = (...lines: string[]): string => lines.join(String.fromCharCode(10));

const fixture = yaml(
  'x-db-env: &db_env',
  '  POSTGRES_USER: ${POSTGRES_USER:-app_user}',
  '  POSTGRES_PASSWORD: ${POSTGRES_PASSWORD:-app_password}',
  '  POSTGRES_DB: ${POSTGRES_DB:-app_db}',
  '',
  'x-app-env: &app_env',
  '  <<: *db_env',
  '  SECRET_KEY: ${SECRET_KEY}',
  '  DB_HOST: db',
  '  CACHE_URL: redis://cache:6379/0',
  '',
  'x-runtipi:',
  '  schema_version: 2',
  '',
  'services:',
  '  web: &app',
  '    image: app:latest',
  '    volumes:',
  '      - ${APP_DATA_DIR}/data/storage:/app/storage',
  '    environment:',
  '      <<: *app_env',
  '    x-runtipi:',
  '      is_main: true',
  '      internal_port: 3000',
  '  worker:',
  '    <<: *app',
  '    command: worker --queue default',
  '    x-runtipi:',
  '      is_main: false',
  '  db:',
  '    image: postgres:14',
  '    environment:',
  '      <<: *db_env',
  '',
);

type UnknownRecord = Record<string, unknown>;

const asRecord = (value: unknown): UnknownRecord => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('Expected an object');
  return value as UnknownRecord;
};

const service = (compose: unknown, name: string): UnknownRecord => asRecord(asRecord(asRecord(compose).services)[name]);

const expectNoMergeKeys = (value: unknown): void => {
  if (Array.isArray(value)) {
    for (const item of value) expectNoMergeKeys(item);
    return;
  }
  if (typeof value !== 'object' || value === null) return;
  for (const [key, nested] of Object.entries(value)) {
    expect(key).not.toBe('<<');
    expectNoMergeKeys(nested);
  }
};

const extensionTokens = ['&db_env', '&app_env', '&app', '*db_env', '*app_env', '*app', '<<: *db_env', '<<: *app_env', '<<: *app'];

const expectSameExtensionCounts = (text: string): void => {
  for (const token of extensionTokens) {
    expect({ token, count: text.split(token).length }).toEqual({ token, count: fixture.split(token).length });
  }
};

describe('parseComposeYaml', () => {
  it('resolves anchors, aliases, and merge keys', () => {
    const parsed = parseComposeYaml(fixture);
    expect(service(parsed, 'worker').image).toBe('app:latest');
    expect(asRecord(service(parsed, 'web').environment).DB_HOST).toBe('db');
    expect(asRecord(service(parsed, 'web').environment).POSTGRES_USER).toBe('${POSTGRES_USER:-app_user}');
    expectNoMergeKeys(parsed);
  });
});

describe('hasYamlExtensions', () => {
  it('detects extensions and rejects invalid or plain YAML', () => {
    expect(hasYamlExtensions(fixture)).toBe(true);
    expect(hasYamlExtensions(yaml('services:', '  web:', '    image: nginx', ''))).toBe(false);
    expect(hasYamlExtensions('services: [unterminated')).toBe(false);
  });
});

describe('patchComposeYaml', () => {
  it('returns the original text for a resolved no-op', () => {
    const target = parseComposeYaml(fixture);
    const output = patchComposeYaml(fixture, target);
    expect(output).toBe(fixture);
    expect(parseComposeYaml(output)).toEqual(target);
  });

  it('changes only a non-aliased value', () => {
    const target = parseComposeYaml(fixture);
    service(target, 'db').image = 'postgres:15';
    const output = patchComposeYaml(fixture, target);
    expect(output).toContain('image: postgres:15');
    expect(output).not.toContain('image: postgres:14');
    expect(output.replace('postgres:15', 'postgres:14')).toBe(fixture);
    expectSameExtensionCounts(output);
    expect(parseComposeYaml(output)).toEqual(target);
  });

  it('updates an anchored definition and every resolved use without replacing aliases', () => {
    const target = parseComposeYaml(fixture);
    const newUser = '${POSTGRES_USER:-new_user}';
    asRecord(asRecord(target)['x-db-env']).POSTGRES_USER = newUser;
    asRecord(asRecord(target)['x-app-env']).POSTGRES_USER = newUser;
    for (const name of ['web', 'worker', 'db']) {
      asRecord(service(target, name).environment).POSTGRES_USER = newUser;
    }
    const output = patchComposeYaml(fixture, target);
    expectSameExtensionCounts(output);
    expect(parseComposeYaml(output)).toEqual(target);
  });

  it('adds an explicit override while retaining the merge key', () => {
    const target = parseComposeYaml(fixture);
    service(target, 'worker').image = 'other:1';
    const output = patchComposeYaml(fixture, target);
    const workerBlock = output.split('  worker:')[1]?.split('  db:')[0] ?? '';
    expect(workerBlock).toContain('<<: *app');
    expect(workerBlock).toContain('image: other:1');
    expectSameExtensionCounts(output);
    expect(parseComposeYaml(output)).toEqual(target);
  });

  it('adds and removes services', () => {
    const added = parseComposeYaml(fixture);
    asRecord(asRecord(added).services).extra = { image: 'extra:1' };
    const addedOutput = patchComposeYaml(fixture, added);
    expect(parseComposeYaml(addedOutput)).toEqual(added);
    const removed = parseComposeYaml(fixture);
    delete asRecord(asRecord(removed).services).db;
    const removedOutput = patchComposeYaml(fixture, removed);
    expect(parseComposeYaml(removedOutput)).toEqual(removed);
    expect(removedOutput).not.toContain('  db:');
  });

  it('round-trips plain compose files', () => {
    const plain = yaml('services:', '  web:', '    image: nginx', '    ports:', '      - "8080:80"', '');
    expect(patchComposeYaml(plain, parseComposeYaml(plain))).toBe(plain);
    const target = parseComposeYaml(plain);
    service(target, 'web').image = 'nginx:1.27';
    const output = patchComposeYaml(plain, target);
    expect(parseComposeYaml(output)).toEqual(target);
    expect(hasYamlExtensions(output)).toBe(false);
  });
});

describe('alignComposeToOriginal', () => {
  it('restores environment and label maps in original key order', () => {
    const original = {
      services: {
        web: {
          environment: { POSTGRES_USER: 'u', PORT: 5432, ENABLED: true },
          labels: { 'com.example': 'old' },
        },
      },
    };
    const updated = {
      services: {
        web: {
          environment: ['PORT=5432', 'POSTGRES_USER=u', 'ENABLED=true', 'NEW=value'],
          labels: ['com.example=old'],
        },
      },
    };
    const aligned = alignComposeToOriginal(original, updated);
    const web = service(aligned, 'web');
    expect(web.environment).toEqual({ POSTGRES_USER: 'u', PORT: 5432, ENABLED: true, NEW: 'value' });
    expect(Object.keys(asRecord(web.environment))).toEqual(['POSTGRES_USER', 'PORT', 'ENABLED', 'NEW']);
    expect(web.labels).toEqual({ 'com.example': 'old' });
    expect(updated.services.web.environment).toEqual(['PORT=5432', 'POSTGRES_USER=u', 'ENABLED=true', 'NEW=value']);
  });

  it('changes only the changed environment value and preserves coercible leaf types', () => {
    const original = { services: { web: { environment: { A: 'one', B: 2 }, 'x-runtipi': { internal_port: 3000 } } } };
    const updated = { services: { web: { environment: ['A=changed', 'B=2'], 'x-runtipi': { internal_port: '3000' } } } };
    const aligned = alignComposeToOriginal(original, updated);
    const web = service(aligned, 'web');
    expect(web.environment).toEqual({ A: 'changed', B: 2 });
    expect(asRecord(web['x-runtipi']).internal_port).toBe(3000);
  });

  it('aligns an original array with an updated map', () => {
    const original = { services: { web: { labels: ['A=1', 'B=true'] } } };
    const updated = { services: { web: { labels: { B: true, A: 1, C: 'new' } } } };
    const aligned = alignComposeToOriginal(original, updated);
    expect(service(aligned, 'web').labels).toEqual(['A=1', 'B=true', 'C=new']);
  });

  it('aligns fields inside overrides', () => {
    const original = { 'x-runtipi': { overrides: [{ architecture: 'amd64', services: { web: { environment: { A: 1 } } } }] } };
    const updated = { 'x-runtipi': { overrides: [{ architecture: 'amd64', services: { web: { environment: ['A=1'] } } }] } };
    const aligned = alignComposeToOriginal(original, updated);
    const overrides = asRecord(asRecord(aligned)['x-runtipi']).overrides;
    if (!Array.isArray(overrides)) throw new Error('Expected overrides array');
    const override = asRecord(overrides[0]);
    expect(asRecord(asRecord(asRecord(override).services).web).environment).toEqual({ A: 1 });
  });

  it('keeps extensions through converter round-trip alignment', () => {
    const parsed = parseComposeYaml(fixture);
    const roundTripped = convertLegacyToYaml(convertYamlToLegacy(parsed));
    const merged = { ...asRecord(parsed), ...asRecord(roundTripped) };
    const aligned = alignComposeToOriginal(parsed, merged);
    const output = patchComposeYaml(fixture, aligned);
    expect(output).toBe(fixture);
    expectSameExtensionCounts(output);
    expect(parseComposeYaml(output)).toEqual(aligned);
  });
});
