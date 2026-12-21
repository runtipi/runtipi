import { parseComposeYaml } from '@runtipi/common/schemas';
import { stringify } from 'yaml';
import { describe, expect, it } from 'vitest';
import { buildComposeSource } from '../compose-source';

describe('buildComposeSource', () => {
  it('keeps anchors and merge keys when a non-aliased value changes', () => {
    const source = `x-app: &app
  image: app:latest
services:
  web:
    <<: *app
    x-runtipi:
      is_main: true
      internal_port: 3000
  db:
    image: postgres:14
`;
    const resolved = parseComposeYaml(source);
    resolved.services.db.image = 'postgres:15';

    const output = buildComposeSource(source, resolved);

    expect(output).toContain('x-app: &app');
    expect(output).toContain('<<: *app');
    expect(output).toContain('image: postgres:15');
    expect(parseComposeYaml(output)).toEqual(resolved);
  });

  it('uses plain YAML stringify without source text', () => {
    const resolved = { services: { web: { image: 'app:latest', environment: { EMPTY: null } } } };

    expect(buildComposeSource(null, resolved)).toBe(stringify(resolved, { nullStr: '' }));
  });

  it('falls back to plain YAML when source patching fails', () => {
    const resolved = { services: { web: { image: 'app:latest' } } };

    expect(buildComposeSource('services: [unterminated', resolved)).toBe(stringify(resolved, { nullStr: '' }));
  });
});
