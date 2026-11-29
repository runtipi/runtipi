import type { GetRandomPortResponse } from '@/api-client';
import { getRandomPortMutation } from '@/api-client/@tanstack/react-query.gen';
import { Button } from '@/components/ui/Button';
import { Input, InputGroup } from '@/components/ui/Input';
import { Switch } from '@/components/ui/Switch';
import { useAppContext } from '@/context/app-context';
import type { AppInfo, FormField } from '@/types/app.types';
import type { TranslatableError } from '@/types/error.types';
import { extractAppUrn } from '@/utils/app-helpers';
import type { AppUrn } from '@runtipi/common/types';
import { useMutation } from '@tanstack/react-query';
import clsx from 'clsx';
import type React from 'react';
import { useEffect } from 'react';
import { Controller, useForm } from 'react-hook-form';
import toast from 'react-hot-toast';
import { useTranslation } from 'react-i18next';
import { Tooltip } from 'react-tooltip';
import { hiddenTypes, validateAppConfig } from './form-validators';
import { InstallFormField } from './install-form-field';

interface IProps {
  formFields?: FormField[];
  onSubmit: (values: FormValues) => void;
  initialValues?: { [key: string]: unknown } & { forcePull?: boolean };
  info: AppInfo;
  loading?: boolean;
  formId: string;
}

export type FormValues = {
  port?: string;
  exposed: boolean;
  exposedLocal: boolean;
  openPort: boolean;
  domain?: string;
  localSubdomain?: string;
  isVisibleOnGuestDashboard?: boolean;
  enableAuth: boolean;
  maxBackups?: number;
  forcePull?: boolean;
  [key: string]: unknown;
};

const typeFilter = (field: FormField) => !hiddenTypes.includes(field.type);

export const InstallForm: React.FC<IProps> = ({ formFields = [], info, onSubmit, initialValues, loading, formId }) => {
  const { t } = useTranslation();
  const { userSettings } = useAppContext();
  const { guestDashboard, localDomain, internalIp, domain, maxBackups: globalMaxBackups } = userSettings;

  const {
    register,
    handleSubmit,
    formState: { errors, isDirty },
    setValue,
    watch,
    setError,
    control,
  } = useForm<FormValues>({
    defaultValues: initialValues,
  });
  const watchExposed = watch('exposed', false);
  const watchOpenPort = watch('openPort', !info.force_expose);
  const watchExposedLocal = watch('exposedLocal', false);

  const { appName } = extractAppUrn(info.urn as AppUrn);

  useEffect(() => {
    if (initialValues && !isDirty) {
      for (const [key, value] of Object.entries(initialValues)) {
        setValue(key, value as string);
      }
    }
    if (info.force_expose) {
      setValue('exposed', true);
      setValue('openPort', false);
    }
  }, [initialValues, isDirty, setValue, info.force_expose]);

  const randomPortMutation = useMutation({
    ...getRandomPortMutation(),
    onError: (e: TranslatableError) => {
      toast.error(t(e.message, e.intlParams));
    },
    onSuccess: (data: GetRandomPortResponse) => {
      setValue('port', data.port.toString(), { shouldDirty: true });
    },
  });

  const renderField = (field: FormField) => {
    return (
      <InstallFormField
        loading={loading}
        initialValue={(initialValues ? initialValues[field.env_variable] : field.default) as string}
        register={register}
        field={field}
        control={control}
        key={field.env_variable}
        error={errors[field.env_variable]?.message}
      />
    );
  };

  const renderExposeForm = () => (
    <>
      <Controller
        control={control}
        name="exposed"
        defaultValue={false}
        render={({ field: { onChange, value, ref, ...props } }) => (
          <Switch
            {...props}
            className="mb-3"
            ref={ref}
            checked={value}
            onCheckedChange={onChange}
            disabled={info.force_expose}
            label={t('APP_INSTALL_FORM_EXPOSE_APP')}
          />
        )}
      />
      {watchExposed && (
        <div className="mb-3">
          <Input
            {...register('domain')}
            label={t('APP_INSTALL_FORM_DOMAIN_NAME')}
            error={errors.domain?.message}
            disabled={loading}
            placeholder={domain ? `${appName}.${domain}` : `${appName}.example.com`}
          />
          <span className="text-muted">{t('APP_INSTALL_FORM_DOMAIN_NAME_HINT')}</span>
        </div>
      )}
    </>
  );

  const renderDynamicConfigProxyForm = () => {
    return (
      <>
        {info.exposable && (
          <>
            <Controller
              control={control}
              name="exposedLocal"
              render={({ field: { onChange, value, ref, ...props } }) => (
                <Switch
                  {...props}
                  className="mb-3"
                  ref={ref}
                  checked={value}
                  onCheckedChange={onChange}
                  label={
                    <>
                      {t('APP_INSTALL_FORM_EXPOSE_LOCAL')}
                      <Tooltip className="tooltip" anchorSelect=".expose-local-hint">
                        {t('APP_INSTALL_FORM_EXPOSE_LOCAL_HINT', {
                          domain: localDomain,
                          appId: info.urn.split(':').join('-'),
                        })}
                      </Tooltip>
                      <span className={clsx('ms-1 form-help expose-local-hint')}>?</span>
                    </>
                  }
                />
              )}
            />
            {watchExposedLocal && (
              <div className="mb-3">
                <InputGroup
                  groupPrefix="https://"
                  groupSuffix={`.${localDomain}`}
                  {...register('localSubdomain')}
                  label={t('APP_INSTALL_FORM_LOCAL_SUBDOMAIN')}
                  error={errors.localSubdomain?.message}
                  disabled={loading}
                  placeholder={info.urn.split(':').join('-')}
                />
              </div>
            )}
            <Controller
              control={control}
              name="enableAuth"
              render={({ field: { onChange, value, ref, ...props } }) => (
                <Switch
                  {...props}
                  className="mb-3"
                  ref={ref}
                  checked={value}
                  onCheckedChange={onChange}
                  label={
                    <>
                      {t('APP_INSTALL_FORM_ENABLE_AUTH')}
                      <Tooltip className="tooltip" anchorSelect=".enable-auth-hint">
                        {t('APP_INSTALL_FORM_ENABLE_AUTH_HINT')}
                      </Tooltip>
                      <span className={clsx('ms-1 form-help enable-auth-hint')}>?</span>
                    </>
                  }
                />
              )}
            />
          </>
        )}
      </>
    );
  };

  const validate = (values: FormValues) => {
    const validationErrors = validateAppConfig(values, formFields);

    for (const [key, value] of Object.entries(validationErrors)) {
      if (value) {
        setError(key, { message: t(value.messageKey, value.params ?? {}) });
      }
    }

    if (Object.keys(validationErrors).length === 0) {
      onSubmit(values);
    }
  };

  return (
    <form className="flex flex-col" onSubmit={handleSubmit(validate)} id={formId}>
      {(guestDashboard || formFields.filter(typeFilter).length !== 0) && <h3>{t('APP_INSTALL_FORM_GENERAL')}</h3>}
      {formFields.filter(typeFilter).map(renderField)}
      {guestDashboard && (
        <Controller
          control={control}
          name="isVisibleOnGuestDashboard"
          defaultValue={false}
          render={({ field: { onChange, value, ref, ...props } }) => (
            <Switch
              className="mb-3"
              ref={ref}
              checked={value}
              onCheckedChange={onChange}
              {...props}
              label={t('APP_INSTALL_FORM_DISPLAY_ON_GUEST_DASHBOARD')}
            />
          )}
        />
      )}
      {info.dynamic_config && (
        <div className="mb-3">
          <h3>{t('APP_DETAILS_PORT')}</h3>
          <Controller
            control={control}
            name="openPort"
            defaultValue={!info.force_expose}
            render={({ field: { onChange, value, ref, ...props } }) => (
              <Switch
                {...props}
                className="mb-3"
                ref={ref}
                checked={value}
                onCheckedChange={onChange}
                disabled={info.force_expose}
                label={
                  <>
                    {t('APP_INSTALL_FORM_OPEN_PORT')}
                    <Tooltip className="tooltip" anchorSelect=".open-port-hint">
                      {t('APP_INSTALL_FORM_OPEN_PORT_HINT', {
                        port: info.port,
                        internalIp,
                      })}
                    </Tooltip>
                    <span className={clsx('ms-1 form-help open-port-hint')}>?</span>
                  </>
                }
              />
            )}
          />
          {watchOpenPort && (
            <div>
              <InputGroup
                type="number"
                defaultValue={info.port}
                groupSuffix={
                  <Button type="button" onClick={() => randomPortMutation.mutate({})} loading={loading || randomPortMutation.isPending}>
                    {t('APP_INSTALL_FORM_RANDOM')}
                  </Button>
                }
                max={65535}
                {...register('port', {
                  valueAsNumber: true,
                })}
                error={errors.port?.message}
                disabled={loading || randomPortMutation.isPending}
                placeholder="8484"
                className="flex-grow-1 input-group"
              />
              <span className="text-muted">{t('APP_INSTALL_FORM_PORT_HINT')}</span>
            </div>
          )}
        </div>
      )}
      {info.exposable && (
        <>
          {info.dynamic_config && (
            <>
              <h3>{t('APP_INSTALL_FORM_REVERSE_PROXY')}</h3>
              {renderDynamicConfigProxyForm()}
            </>
          )}
          {renderExposeForm()}
        </>
      )}
      <div className="mb-3">
        <Input
          type="number"
          min={0}
          max={100}
          {...register('maxBackups', {
            valueAsNumber: true,
            setValueAs: (value) => (value === '' || value === null ? undefined : Number(value)),
            min: { value: 0, message: t('APP_INSTALL_FORM_MAX_BACKUPS_ERROR_MIN') },
            max: { value: 100, message: t('APP_INSTALL_FORM_MAX_BACKUPS_ERROR_MAX') },
          })}
          label={t('APP_INSTALL_FORM_MAX_BACKUPS')}
          error={errors.maxBackups?.message}
          placeholder={globalMaxBackups === 0 ? undefined : globalMaxBackups.toString()}
        />
        <span className="text-muted">{t('APP_INSTALL_FORM_MAX_BACKUPS_HINT', { value: globalMaxBackups })}</span>
      </div>
      <div className="mb-3">
        <Controller
          control={control}
          name="forcePull"
          defaultValue={initialValues?.forcePull ?? info.force_pull ?? false}
          render={({ field: { onChange, value, ref, ...props } }) => {
            const checkedValue = value !== undefined ? value : false;
            return (
              <Switch
                {...props}
                className="mb-3"
                ref={ref}
                checked={checkedValue}
                onCheckedChange={onChange}
                label={
                  <>
                    {t('APP_INSTALL_FORM_FORCE_PULL')}
                    <Tooltip className="tooltip" anchorSelect=".force-pull-hint">
                      {t('APP_INSTALL_FORM_FORCE_PULL_HINT')}
                    </Tooltip>
                    <span className={clsx('ms-1 form-help force-pull-hint')}>?</span>
                  </>
                }
              />
            );
          }}
        />
      </div>
    </form>
  );
};
