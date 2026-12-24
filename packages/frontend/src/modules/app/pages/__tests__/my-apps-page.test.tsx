import '@testing-library/jest-dom/vitest';
import type { MyAppsDto } from '@/api-client';
import { getInstalledAppsOptions, getLinksOptions } from '@/api-client/@tanstack/react-query.gen';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { expect, test, vi } from 'vitest';
import MyAppsPage from '../my-apps-page';

vi.mock('@/context/app-context', () => ({ useAppContext: () => ({ updatesAvailable: 0, userSettings: { guestDashboard: false } }) }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const installedApp = (id: number, storeId: string): MyAppsDto['installed'][number] => ({
  app: {
    id,
    createdAt: 0,
    domain: null,
    exposed: false,
    exposedLocal: false,
    ignoredVersion: null,
    isVisibleOnGuestDashboard: false,
    openPort: false,
    pendingRestart: false,
    port: null,
    status: 'stopped',
    templateUrn: null,
    updatedAt: 0,
    version: 1,
  },
  info: {
    id: 'demo',
    urn: `demo:${storeId}`,
    name: 'Demo',
    short_desc: 'Example app',
    description: 'Example app',
    author: '',
    source: '',
    version: '1.0.0',
    available: true,
    categories: [],
    created_at: 0,
    deprecated: false,
    dynamic_config: false,
    exposable: false,
    force_expose: false,
    force_pull: false,
    form_fields: [],
    generate_vapid_keys: false,
    https: false,
    no_gui: false,
    supported_architectures: [],
    tipi_version: 1,
    updated_at: 0,
  },
  metadata: { latestVersion: 1, localSubdomain: '' },
});

test('distinguishes installed apps with the same name by their app store', () => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  queryClient.setQueryData(getInstalledAppsOptions().queryKey, {
    installed: [installedApp(1, 'official-store'), installedApp(2, 'community_store'), installedApp(3, '_user')],
  });
  queryClient.setQueryData(getLinksOptions().queryKey, { links: [] });

  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/apps']}>
        <MyAppsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );

  const apps = within(screen.getByTestId('apps-list'));
  expect(apps.getByText('official-store').closest('a')).toHaveAttribute('href', '/apps/official-store/demo');
  expect(apps.getByText('community_store').closest('a')).toHaveAttribute('href', '/apps/community_store/demo');
  expect(apps.getAllByText('Demo')).toHaveLength(3);
  expect(apps.queryByText('_user')).not.toBeInTheDocument();
});
