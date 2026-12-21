import { convertLegacyToYaml } from '@runtipi/common/schemas';
import { parse, stringify } from 'yaml';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useMultiServiceStore } from './multiServiceStore';

vi.mock('react-hot-toast', () => ({
  default: {
    error: vi.fn(),
    success: vi.fn(),
  },
}));

describe('multiServiceStore', () => {
  beforeEach(() => {
    useMultiServiceStore.getState().resetToDefaults();
  });

  it('preserves root-level volumes when YAML is saved and rebuilt from store state', () => {
    useMultiServiceStore.getState().updateFromYaml(
      parse(`x-runtipi:
  schema_version: 2
services:
  dockhand:
    image: fnsys/dockhand:latest
    restart: unless-stopped
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock
      - dockhand_data:/app/data
    x-runtipi:
      internal_port: "3000"
      is_main: true
volumes:
  dockhand_data:
`),
    );

    const { services, composeExtras } = useMultiServiceStore.getState();
    const rebuiltYaml = {
      ...convertLegacyToYaml({
        schemaVersion: 2,
        services: services.map(({ _id, ...service }) => service),
      }),
      ...composeExtras,
    };

    expect(rebuiltYaml).toMatchObject({
      services: {
        dockhand: {
          image: 'fnsys/dockhand:latest',
        },
      },
      volumes: {
        dockhand_data: null,
      },
    });
    expect(stringify(rebuiltYaml, { nullStr: '' })).toContain(`volumes:
  dockhand_data:
`);
  });

  it('merges YAML anchors and preserves top-level extension blocks', () => {
    const compose = parse(
      `x-db-env: &db_env
  POSTGRES_USER: app_user
  POSTGRES_DB: app_db
x-runtipi:
  schema_version: 2
services:
  web: &app
    image: app:latest
    environment:
      <<: *db_env
      DB_HOST: db
    x-runtipi:
      is_main: true
      internal_port: 3000
  worker:
    <<: *app
    command: worker --queue default
    x-runtipi:
      is_main: false
  db:
    image: postgres:14
    environment: *db_env
`,
      { merge: true },
    );

    useMultiServiceStore.getState().updateFromYaml(compose);

    const { services, composeExtras, error } = useMultiServiceStore.getState();
    const worker = services.find((service) => service.name === 'worker');

    expect(error).toBe('');
    expect(worker).toMatchObject({
      image: 'app:latest',
      command: 'worker --queue default',
    });
    expect(worker?.environment).toHaveLength(3);
    expect(worker?.environment).toEqual(
      expect.arrayContaining([
        { key: 'POSTGRES_USER', value: 'app_user' },
        { key: 'POSTGRES_DB', value: 'app_db' },
        { key: 'DB_HOST', value: 'db' },
      ]),
    );
    expect(composeExtras).toMatchObject({
      'x-db-env': {
        POSTGRES_USER: 'app_user',
        POSTGRES_DB: 'app_db',
      },
    });
  });

  it('stores source YAML on successful updates and clears it on reset', () => {
    const source = `x-runtipi:
  schema_version: 2
services:
  web:
    image: app:latest
    x-runtipi:
      is_main: true
      internal_port: 3000
`;

    useMultiServiceStore.getState().updateFromYaml(parse(source, { merge: true }), source);
    expect(useMultiServiceStore.getState().sourceYaml).toBe(source);

    useMultiServiceStore.getState().updateFromYaml(parse(source, { merge: true }));
    expect(useMultiServiceStore.getState().sourceYaml).toBeNull();

    useMultiServiceStore.getState().setSourceYaml(source);
    useMultiServiceStore.getState().resetToDefaults();
    expect(useMultiServiceStore.getState().sourceYaml).toBeNull();
  });
});
