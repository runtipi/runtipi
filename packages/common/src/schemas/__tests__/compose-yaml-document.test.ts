import { describe, expect, it } from 'vitest';
import { alignComposeToOriginal, hasYamlExtensions, parseComposeYaml, patchComposeYaml } from '../utils/compose-yaml-document.js';
import { convertLegacyToYaml, convertYamlToLegacy } from '../utils/convert-legacy-schema.js';

const yaml = (...lines: string[]) => lines.join(String.fromCharCode(10));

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

const asRecord = (value: unknown) => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('Expected an object');
  return value as UnknownRecord;
};

const service = (compose: unknown, name: string) => asRecord(asRecord(asRecord(compose).services)[name]);

const expectNoMergeKeys = (value: unknown) => {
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

const expectSameExtensionCounts = (text: string) => {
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

  it('distinguishes quoted << keys from real merge keys', () => {
    const quoted = yaml('root:', '  "<<": literal', '');
    const merged = yaml('base: &base', '  value: 1', 'root:', '  <<: *base', '');
    expect(hasYamlExtensions(quoted)).toBe(false);
    expect(hasYamlExtensions(merged)).toBe(true);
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

  it('reconciles and deletes quoted << keys as ordinary keys', () => {
    const original = yaml('root:', '  "<<": literal', '  other: value', '');
    const updated = parseComposeYaml(original);
    asRecord(asRecord(updated).root)['<<'] = 'changed';
    const output = patchComposeYaml(original, updated);
    expect(parseComposeYaml(output)).toEqual(updated);
    expect(hasYamlExtensions(output)).toBe(false);

    const removed = parseComposeYaml(original);
    delete asRecord(asRecord(removed).root)['<<'];
    const removedOutput = patchComposeYaml(original, removed);
    expect(parseComposeYaml(removedOutput)).toEqual(removed);
    expect(removedOutput).not.toContain('<<');

    const extensionOriginal = yaml('x-test:', '  other: value', '');
    const extensionTarget = parseComposeYaml(extensionOriginal);
    asRecord(asRecord(extensionTarget)['x-test'])['<<'] = 'literal';
    const extensionOutput = patchComposeYaml(extensionOriginal, extensionTarget);
    expect(parseComposeYaml(extensionOutput)).toEqual(extensionTarget);
  });

  it('materializes aliases before deleting an anchored extension', () => {
    const original = yaml(
      'x-remove: &remove',
      '  b: 1',
      'x-keep: &app',
      '  image: app:latest',
      'd:',
      '  x: *remove # retained comment',
      '  app: *app',
      '',
    );
    const target = parseComposeYaml(original);
    delete asRecord(target)['x-remove'];
    const output = patchComposeYaml(original, target);
    expect(parseComposeYaml(output)).toEqual(target);
    expect(output).not.toContain('&remove');
    expect(output).toContain('&app');
    expect(output).toContain('*app');
    expect(output).toContain('# retained comment');
  });

  it('materializes aliases before replacing a map with a nested anchor', () => {
    const original = yaml('a:', '  nested: &nested', '    b: 1', 'd:', '  x: *nested', 'keep: &app', '  value: true', 'use:', '  app: *app', '');
    const target = parseComposeYaml(original);
    asRecord(target).a = 'replacement';
    const output = patchComposeYaml(original, target);
    expect(parseComposeYaml(output)).toEqual(target);
    expect(output).toContain('a: replacement');
    expect(output).not.toContain('&nested');
    expect(output).toContain('&app');
    expect(output).toContain('*app');
  });

  it('materializes merge-source aliases in sequences before anchor removal', () => {
    const original = yaml('a: &a', '  A: 1', 'b: &b', '  B: 2', 'c:', '  <<: [*a, *b]', '');
    const target = parseComposeYaml(original);
    delete asRecord(target).a;
    const output = patchComposeYaml(original, target);
    expect(parseComposeYaml(output)).toEqual(target);
    expect(output).not.toContain('*a');
    expect(output).toContain('&b');
    expect(output).toContain('*b');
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

  it('aligns environment pass-through and explicitly empty values in both directions', () => {
    const originalMap = { services: { web: { environment: { FOO: null, BAR: '', BAZ: 'x' } } } };
    const arrayUpdate = { services: { web: { environment: ['FOO', 'BAR=', 'BAZ=x'] } } };
    const alignedMap = alignComposeToOriginal(originalMap, arrayUpdate);
    expect(service(alignedMap, 'web').environment).toEqual(originalMap.services.web.environment);

    const originalArray = { services: { web: { environment: ['FOO', 'BAR=', 'BAZ=x'] } } };
    const mapUpdate = { services: { web: { environment: { FOO: null, BAR: '', BAZ: 'x' } } } };
    const alignedArray = alignComposeToOriginal(originalArray, mapUpdate);
    expect(service(alignedArray, 'web').environment).toEqual(originalArray.services.web.environment);

    const explicitNull = alignComposeToOriginal(
      { services: { web: { environment: { FOO: null } } } },
      { services: { web: { environment: ['FOO=null'] } } },
    );
    expect(service(explicitNull, 'web').environment).toEqual({ FOO: 'null' });

    const undefinedValue = alignComposeToOriginal(
      { services: { web: { environment: ['FOO', 'BAR='] } } },
      { services: { web: { environment: { FOO: undefined, BAR: '' } } } },
    );
    expect(service(undefinedValue, 'web').environment).toEqual(['FOO', 'BAR=']);
  });

  it('aligns environment values inside overrides', () => {
    const original = { 'x-runtipi': { overrides: [{ services: { web: { environment: { FOO: null, BAR: '' } } } }] } };
    const updated = { 'x-runtipi': { overrides: [{ services: { web: { environment: ['FOO', 'BAR='] } } }] } };
    const aligned = alignComposeToOriginal(original, updated);
    const overrides = asRecord(asRecord(aligned)['x-runtipi']).overrides;
    if (!Array.isArray(overrides)) throw new Error('Expected overrides array');
    const environment = asRecord(asRecord(asRecord(overrides[0]).services).web).environment;
    expect(environment).toEqual({ FOO: null, BAR: '' });

    const reverse = alignComposeToOriginal(updated, original);
    const reverseOverrides = asRecord(asRecord(reverse)['x-runtipi']).overrides;
    if (!Array.isArray(reverseOverrides)) throw new Error('Expected overrides array');
    const reverseEnvironment = asRecord(asRecord(asRecord(reverseOverrides[0]).services).web).environment;
    expect(reverseEnvironment).toEqual(['FOO', 'BAR=']);
  });

  it('keeps bare labels as empty strings', () => {
    const original = { services: { web: { labels: { FOO: '' } } } };
    const updated = { services: { web: { labels: ['FOO'] } } };
    const aligned = alignComposeToOriginal(original, updated);
    expect(service(aligned, 'web').labels).toEqual({ FOO: '' });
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
