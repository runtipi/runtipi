import type { ReactNode } from 'react';
import { parseComposeYaml } from '@runtipi/common/schemas';
import { cleanup, fireEvent, render, screen, waitFor } from '@/tests/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useMultiServiceStore } from '@/stores/multiServiceStore';
import { ComposeEditor } from './compose-editor';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

vi.mock('@codemirror/lang-yaml', () => ({
  yaml: () => [],
}));

vi.mock('@codemirror/lang-json', () => ({
  json: () => [],
}));

vi.mock('@uiw/codemirror-theme-copilot', () => ({
  copilot: {},
}));

vi.mock('@uiw/react-codemirror', () => ({
  default: ({ value, onChange }: { value: string; onChange: (value: string) => void }) => (
    <textarea aria-label="compose-editor" value={value} onChange={(event) => onChange(event.target.value)} />
  ),
}));

vi.mock('@/components/ui/tabs/tabs', async () => {
  const React = await vi.importActual<typeof import('react')>('react');
  const TabsContext = React.createContext<{
    onValueChange: (value: string) => void;
    value: string;
  }>({
    onValueChange: () => {},
    value: '',
  });

  return {
    Tabs: ({ children, onValueChange, value }: { children: ReactNode; onValueChange: (value: string) => void; value: string }) => (
      <TabsContext.Provider value={{ value, onValueChange }}>{children}</TabsContext.Provider>
    ),
    TabsList: ({ children }: { children: ReactNode }) => <div>{children}</div>,
    TabsTrigger: ({ children, disabled, value }: { children: ReactNode; disabled?: boolean; value: string }) => {
      const context = React.useContext(TabsContext);

      return (
        <button type="button" disabled={disabled} onClick={() => context.onValueChange(value)}>
          {children}
        </button>
      );
    },
  };
});

describe('ComposeEditor', () => {
  afterEach(() => {
    cleanup();
  });

  beforeEach(() => {
    useMultiServiceStore.getState().resetToDefaults();
    useMultiServiceStore.getState().setComposeExtras({});
  });

  it('preserves unsaved YAML extras when switching to JSON and back', () => {
    render(<ComposeEditor onChange={vi.fn()} />);

    const yamlEditor = screen.getByRole('textbox', { name: 'compose-editor' }) as HTMLTextAreaElement;
    fireEvent.change(yamlEditor, {
      target: {
        value: `${yamlEditor.value.trimEnd()}\nvolumes:\n  app_data:\n`,
      },
    });

    fireEvent.click(screen.getByRole('button', { name: 'JSON' }));
    fireEvent.click(screen.getByRole('button', { name: 'YAML' }));

    const roundTripYamlEditor = screen.getByRole('textbox', { name: 'compose-editor' }) as HTMLTextAreaElement;

    expect(roundTripYamlEditor.value).toContain('volumes:');
    expect(roundTripYamlEditor.value).toContain('  app_data:');
  });

  it('validates YAML merge keys and aliases', () => {
    const onChange = vi.fn();
    render(<ComposeEditor onChange={onChange} />);

    const yamlEditor = screen.getByRole('textbox', { name: 'compose-editor' }) as HTMLTextAreaElement;
    const value = `x-db-env: &db_env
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
`;
    fireEvent.change(yamlEditor, { target: { value } });

    expect(onChange).toHaveBeenLastCalledWith(value, 'yaml', undefined);
  });

  it('initializes with source anchors and is not dirty on mount', async () => {
    const source = `x-app: &app
  image: app:latest
x-runtipi:
  schema_version: 2
services:
  web:
    <<: *app
    x-runtipi:
      is_main: true
      internal_port: 3000
`;
    useMultiServiceStore.getState().updateFromYaml(parseComposeYaml(source), source);

    render(<ComposeEditor onChange={vi.fn()} />);

    const yamlEditor = screen.getByRole('textbox', { name: 'compose-editor' }) as HTMLTextAreaElement;
    expect(yamlEditor.value).toContain('x-app: &app');
    expect(yamlEditor.value).toContain('<<: *app');
    await waitFor(() => {
      expect(useMultiServiceStore.getState().isDirty).toBe(false);
    });
  });
});
