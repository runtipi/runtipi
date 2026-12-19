import { changeUsernameMutation } from '@/api-client/@tanstack/react-query.gen';
import { Button } from '@/components/ui/Button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/Dialog';
import { Input } from '@/components/ui/Input';
import { useDisclosure } from '@/lib/hooks/use-disclosure';
import { useCredentialChange } from '@/modules/settings/api/use-credential-change';
import { arktypeResolver } from '@hookform/resolvers/arktype';
import { useMutation } from '@tanstack/react-query';
import { type } from 'arktype';
import { useId } from 'react';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';

type Props = {
  username?: string;
};

export const ChangeUsernameForm = ({ username }: Props) => {
  const changeUsernameDisclosure = useDisclosure();
  const { t } = useTranslation();

  const schema = type({
    newUsername: type('string.email').configure({ message: t('SETTINGS_SECURITY_CHANGE_USERNAME_FORM_INVALID_USERNAME') }),
    password: type('string').atLeastLength(1),
  });

  const formId = useId();
  type FormValues = typeof schema.infer;

  const credentialChange = useCredentialChange(t('SETTINGS_SECURITY_CHANGE_USERNAME_SUCCESS'));
  const changeUsername = useMutation({
    ...changeUsernameMutation(),
    ...credentialChange,
  });

  const { register, handleSubmit, formState } = useForm<FormValues>({
    resolver: arktypeResolver(schema),
  });

  const onSubmit = (body: FormValues) => {
    changeUsername.mutate({ body });
  };

  return (
    <div className="mb-4">
      <Input disabled type="email" value={username} />
      <Button className="mt-3" onClick={() => changeUsernameDisclosure.open()}>
        {t('SETTINGS_SECURITY_CHANGE_USERNAME_TITLE')}
      </Button>
      <Dialog open={changeUsernameDisclosure.isOpen} onOpenChange={changeUsernameDisclosure.toggle}>
        <DialogContent size="sm">
          <DialogHeader>
            <DialogTitle>{t('SETTINGS_SECURITY_CHANGE_USERNAME_FORM_PASSWORD')}</DialogTitle>
          </DialogHeader>
          <DialogDescription className="d-flex flex-column">
            <form onSubmit={handleSubmit(onSubmit)} className="w-100" id={formId}>
              <p className="text-muted">{t('SETTINGS_SECURITY_CHANGE_USERNAME_FORM_PASSWORD_NEEDED_HINT')}</p>
              <Input
                error={formState.errors.newUsername?.message}
                disabled={changeUsername.isPending}
                type="email"
                placeholder={t('SETTINGS_SECURITY_CHANGE_USERNAME_FORM_NEW_USERNAME')}
                {...register('newUsername')}
              />
              <Input
                className="mt-2"
                error={formState.errors.password?.message}
                disabled={changeUsername.isPending}
                type="password"
                placeholder={t('SETTINGS_SECURITY_CHANGE_USERNAME_FORM_PASSWORD')}
                {...register('password')}
              />
            </form>
          </DialogDescription>
          <DialogFooter>
            <Button loading={changeUsername.isPending} type="submit" intent="success" form={formId}>
              {t('SETTINGS_SECURITY_CHANGE_USERNAME_FORM_SUBMIT')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};
