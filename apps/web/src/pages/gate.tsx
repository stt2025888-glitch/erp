import { GlobalOutlined } from '@ant-design/icons';
import { Button, Form, Input, Modal, Select } from 'antd';
import { useQueryClient } from '@tanstack/react-query';
import { changePasswordSchema, loginSchema, setupSchema } from '@erp/shared';
import { api, type Row } from '../api';
import { FailureAlert, useSubmit } from '../forms';
import { localName, useI18n } from '../i18n';
import { RouteLines } from '../ui';

function Gate({ title, text, children }: { title: string; text?: string; children: React.ReactNode }) {
  const { t, locale, setLocale } = useI18n();
  return (
    <div className="gate">
      <div className="gate-side">
        <RouteLines />
        <div className="gate-brand">
          <img src="/icon.svg" alt="" />
          {t('app.name')}
        </div>
        <p>{t('login.tagline')}</p>
      </div>
      <div className="gate-main">
        <Button
          type="text"
          icon={<GlobalOutlined />}
          style={{ alignSelf: 'flex-end' }}
          onClick={() => setLocale(locale === 'zh' ? 'en' : 'zh')}
        >
          {t('act.language')}
        </Button>
        <div className="gate-form">
          <h1>{title}</h1>
          <p className="muted" style={{ margin: '0 0 20px' }}>
            {text}
          </p>
          {children}
        </div>
      </div>
    </div>
  );
}

export function Setup({ currencies }: { currencies: Row[] }) {
  const { t, locale } = useI18n();
  const [form] = Form.useForm();
  const { submit, busy, failure } = useSubmit(form);
  const finish = (values: Row) => submit(setupSchema, values, () => api('POST', '/setup', values), false);
  return (
    <Gate title={t('setup.title')} text={t('setup.text')}>
      <FailureAlert code={failure} />
      <Form form={form} layout="vertical" onFinish={finish} initialValues={{ baseCurrencyCode: 'CNY' }}>
        <Form.Item name="companyNameZh" label={t('f.companyNameZh')} required>
          <Input autoFocus />
        </Form.Item>
        <Form.Item name="baseCurrencyCode" label={t('f.baseCurrencyCode')} required>
          <Select
            showSearch={{ optionFilterProp: 'label' }}
            options={currencies.map((c) => ({ value: c.code, label: `${c.code} ${localName(locale, c)}` }))}
          />
        </Form.Item>
        <Form.Item name="name" label={t('f.personName')} required>
          <Input autoComplete="name" />
        </Form.Item>
        <Form.Item name="username" label={t('f.username')} required>
          <Input autoComplete="username" />
        </Form.Item>
        <Form.Item name="password" label={t('f.password')} required extra={t('hint.password')}>
          <Input.Password autoComplete="new-password" />
        </Form.Item>
        <Button type="primary" htmlType="submit" size="large" block loading={busy}>
          {t('setup.submit')}
        </Button>
      </Form>
    </Gate>
  );
}

export function Login() {
  const { t } = useI18n();
  const [form] = Form.useForm();
  const { submit, busy, failure } = useSubmit(form);
  const finish = (values: Row) => submit(loginSchema, values, () => api('POST', '/auth/login', values), false);
  return (
    <Gate title={t('act.login')}>
      <FailureAlert code={failure} />
      <Form form={form} layout="vertical" onFinish={finish}>
        <Form.Item name="username" label={t('f.username')} required>
          <Input autoFocus autoComplete="username" />
        </Form.Item>
        <Form.Item name="password" label={t('f.password')} required>
          <Input.Password autoComplete="current-password" />
        </Form.Item>
        <Button type="primary" htmlType="submit" size="large" block loading={busy}>
          {t('act.login')}
        </Button>
      </Form>
    </Gate>
  );
}

export function ChangePassword({ forced, onClose }: { forced?: boolean; onClose?: () => void }) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const [form] = Form.useForm();
  const { submit, busy, failure } = useSubmit(form);

  const finish = async (values: Row) => {
    if (values.newPassword !== values.confirm) {
      form.setFields([{ name: 'confirm', errors: [t('err.passwordMismatch')] }]);
      return;
    }
    if (await submit(changePasswordSchema, values, () => api('POST', '/auth/password', values))) onClose?.();
  };
  const logout = async () => {
    await api('POST', '/auth/logout').catch(() => undefined);
    void queryClient.resetQueries();
  };

  const body = (
    <>
      <FailureAlert code={failure} />
      <Form form={form} layout="vertical" onFinish={finish}>
        <Form.Item
          name="currentPassword"
          label={forced ? t('f.temporaryPassword') : t('f.currentPassword')}
          required
        >
          <Input.Password autoComplete="current-password" />
        </Form.Item>
        <Form.Item name="newPassword" label={t('f.newPassword')} required extra={t('hint.password')}>
          <Input.Password autoComplete="new-password" />
        </Form.Item>
        <Form.Item name="confirm" label={t('f.confirmPassword')} required>
          <Input.Password autoComplete="new-password" />
        </Form.Item>
        {forced && (
          <>
            <Button type="primary" htmlType="submit" size="large" block loading={busy}>
              {t('act.save')}
            </Button>
            <Button type="link" block onClick={() => void logout()}>
              {t('act.logout')}
            </Button>
          </>
        )}
      </Form>
    </>
  );

  if (forced) {
    return (
      <Gate title={t('act.changePassword')} text={t('login.mustChange')}>
        {body}
      </Gate>
    );
  }
  return (
    <Modal
      open
      title={t('act.changePassword')}
      okText={t('act.save')}
      confirmLoading={busy}
      onOk={() => form.submit()}
      onCancel={onClose}
      mask={{ closable: false }}
    >
      {body}
    </Modal>
  );
}
