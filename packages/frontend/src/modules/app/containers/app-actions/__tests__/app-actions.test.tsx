import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, userEvent } from '@/tests/test-utils';
import type { AppDetails, AppInfo } from '@/types/app.types';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import i18next from 'i18next';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppActions } from '../app-actions';

const app: AppDetails = {
  createdAt: 0,
  domain: null,
  exposed: false,
  exposedLocal: false,
  id: 1,
  ignoredVersion: null,
  isVisibleOnGuestDashboard: false,
  openPort: false,
  pendingRestart: false,
  port: 8080,
  status: 'running',
  templateUrn: null,
  updatedAt: 0,
  version: 1,
};

const info: AppInfo = {
  author: 'Test',
  available: true,
  categories: [],
  created_at: 0,
  deprecated: false,
  description: '',
  dynamic_config: true,
  exposable: true,
  force_expose: false,
  force_pull: false,
  form_fields: [],
  generate_vapid_keys: false,
  https: false,
  id: 'example',
  name: 'Example',
  no_gui: false,
  port: 8000,
  short_desc: '',
  source: '',
  supported_architectures: ['amd64'],
  tipi_version: 1,
  updated_at: 0,
  urn: 'example:store',
  url_suffix: '/library/a%20b?view=list#top',
  version: '1.0.0',
};

const i18n = i18next.createInstance();

beforeAll(async () => {
  await i18n.init({ lng: 'en', resources: { en: { translation: { APP_ACTION_OPEN: 'Open' } } } });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function renderActions(appOverrides: Partial<AppDetails>, infoOverrides: Partial<AppInfo> = {}) {
  return render(
    <MemoryRouter>
      <QueryClientProvider client={new QueryClient()}>
        <I18nextProvider i18n={i18n}>
          <AppActions
            app={{ ...app, ...appOverrides }}
            info={{ ...info, ...infoOverrides }}
            metadata={{ latestVersion: 1, localSubdomain: 'example' }}
            localDomain="tipi.test"
            sslPort={8443}
          />
        </I18nextProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

describe('AppActions Open', () => {
  it.each([
    { name: 'public domain', access: { exposed: true, domain: 'example.com' }, url: 'https://example.com:8443/library/a%20b?view=list#top' },
    { name: 'local domain', access: { exposedLocal: true }, url: 'https://example.tipi.test:8443/library/a%20b?view=list#top' },
    { name: 'open port', access: { openPort: true }, url: 'http://localhost:8080/library/a%20b?view=list#top' },
  ])('links directly to the $name when it is the only option', ({ access, url }) => {
    renderActions(access);

    const link = screen.getByRole('link', { name: 'Open' });
    expect(link).toHaveAttribute('href', url);
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noreferrer');
  });

  it.each([
    { source: 'configured', port: 8080, url: 'http://localhost:8080/library/a%20b?view=list#top' },
    { source: 'default', port: null, url: 'http://localhost:8000/library/a%20b?view=list#top' },
  ])('shows Open for a legacy app with only a $source port', ({ port, url }) => {
    renderActions({ port }, { dynamic_config: false });

    expect(screen.getByText('Open')).toBeVisible();
    expect(screen.getByRole('link', { name: 'Open' })).toHaveAttribute('href', url);
  });

  it('omits Open for a legacy app without a port', () => {
    renderActions({ port: null }, { dynamic_config: false, port: undefined });

    expect(screen.queryByText('Open')).not.toBeInTheDocument();
  });

  it('offers a legacy port alongside a configured domain', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    renderActions({ exposed: true, domain: 'example.com', port: null }, { dynamic_config: false });

    await userEvent.click(screen.getByRole('button', { name: 'Open' }));

    expect(open).not.toHaveBeenCalled();
    expect(screen.getByRole('menuitem', { name: 'example.com:8443' })).toBeTruthy();
    await userEvent.click(screen.getByRole('menuitem', { name: 'localhost:8000' }));
    expect(open).toHaveBeenCalledExactlyOnceWith('http://localhost:8000/library/a%20b?view=list#top', '_blank', 'noreferrer');
  });

  it('omits Open when exposure is enabled without an available destination', () => {
    renderActions({ exposed: true });

    expect(screen.queryByText('Open')).not.toBeInTheDocument();
  });
});
