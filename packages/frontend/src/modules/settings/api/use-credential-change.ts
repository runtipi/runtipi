import { useUserContext } from '@/context/user-context';
import type { TranslatableError } from '@/types/error.types';
import { toast } from 'react-hot-toast';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';

export const useCredentialChange = (successMessage: string) => {
  const { setUserContext } = useUserContext();
  const navigate = useNavigate();
  const { t } = useTranslation();

  return {
    meta: { endsSession: true },
    gcTime: 0,
    onError: (error: TranslatableError) => {
      toast.error(t(error.message, error.intlParams));
    },
    onSuccess: () => {
      setUserContext({ isLoggedIn: false });
      toast.success(successMessage);
      void navigate('/login', { replace: true });
    },
  };
};
