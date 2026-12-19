import { queryClient } from '@/components/providers/query-client';
import { QueryClientProvider, useMutation, useQuery } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { toast } from 'react-hot-toast';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { useCredentialChange } from '../use-credential-change';

const setUserContext = vi.fn();

vi.mock('@/context/user-context', () => ({ useUserContext: () => ({ setUserContext }) }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('react-hot-toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

afterEach(() => {
  cleanup();
  queryClient.clear();
});

it('redirects after a credential change without refetching protected queries', async () => {
  const fetchPrivateData = vi.fn(async () => 'private');
  const { result } = renderHook(
    () => {
      const location = useLocation();
      useQuery({ queryKey: ['private'], queryFn: fetchPrivateData });
      const options = useCredentialChange('Changed');
      const change = useMutation({ ...options, mutationFn: async () => undefined });
      const ordinary = useMutation({ mutationFn: async () => undefined });
      return { change, ordinary, location };
    },
    {
      wrapper: ({ children }) => (
        <MemoryRouter initialEntries={['/settings']}>
          <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
        </MemoryRouter>
      ),
    },
  );

  await waitFor(() => expect(fetchPrivateData).toHaveBeenCalledTimes(1));
  await act(() => result.current.ordinary.mutateAsync());
  expect(fetchPrivateData).toHaveBeenCalledTimes(2);

  await act(() => result.current.change.mutateAsync());
  expect(fetchPrivateData).toHaveBeenCalledTimes(2);
  expect(setUserContext).toHaveBeenCalledWith({ isLoggedIn: false });
  expect(toast.success).toHaveBeenCalledWith('Changed');
  expect(result.current.location.pathname).toBe('/login');
});
