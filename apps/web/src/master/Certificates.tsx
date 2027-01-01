import { useState } from 'react';
import { PaperClipOutlined, UploadOutlined } from '@ant-design/icons';
import { App, Button, Form, Input, Result, Skeleton, Upload } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { CERTIFICATE_AHEAD, certificateSchema, SALES_FILE_TYPES, type CertificateOwner } from '@erp/shared';
import { api, newId, upload, type Row } from '../api';
import { FailureAlert, useAction, useSubmit } from '../forms';
import { errorText, useI18n } from '../i18n';
import { DateItem, localToday } from '../sales/common';
import { DaysLeft } from '../ui';

/** 客户、供应商和产品的证书、合同。写了到期日的,到期前在首页提醒 */
export function Certificates({ kind, id, editable }: { kind: CertificateOwner; id: string; editable: boolean }) {
  const { t } = useI18n();
  const { modal } = App.useApp();
  const act = useAction();
  const base = `/certificates/${kind}/${id}`;
  const list = useQuery({ queryKey: ['certificates', kind, id], queryFn: () => api<Row[]>('GET', base) });
  if (list.error) return <Result status="warning" title={errorText(t, list.error.message)} />;
  if (!list.data) return <Skeleton active />;
  const soon = (d: string) => (Date.parse(d) - Date.parse(localToday())) / 86_400_000 <= CERTIFICATE_AHEAD;
  return (
    <section className="form-card">
      <h2>{t('cert.tab')}</h2>
      <p className="muted">{t(editable ? 'cert.hint' : list.data.length ? 'cert.view' : 'cert.none')}</p>
      <ul className="tasks">
        {list.data.map((c) => (
          <li key={c.id}>
            <div>
              <b>{c.title}</b>
              <div>
                <a href={`/api${base}/${c.id}`} target="_blank" rel="noreferrer">
                  <PaperClipOutlined /> {c.name}
                </a>
              </div>
            </div>
            <span>
              {c.expiresOn ? (
                <>
                  <span className="num muted">{t('cert.until', { date: c.expiresOn })}</span> {soon(c.expiresOn) && <DaysLeft date={c.expiresOn} />}
                </>
              ) : (
                <span className="muted">{t('cert.forever')}</span>
              )}
            </span>
            {editable && (
              <Button
                size="small"
                type="link"
                danger
                onClick={() =>
                  modal.confirm({
                    title: t('quality.removeFile', { name: c.title }),
                    content: t('quality.removeFileText'),
                    okText: t('act.remove'),
                    okButtonProps: { danger: true },
                    onOk: () => act(() => api('POST', `${base}/${c.id}/remove`)),
                  })
                }
              >
                {t('act.remove')}
              </Button>
            )}
          </li>
        ))}
      </ul>
      {editable && <CertificateForm key={list.data.length} base={base} />}
    </section>
  );
}

function CertificateForm({ base }: { base: string }) {
  const { t } = useI18n();
  const [form] = Form.useForm();
  const [id] = useState(newId);
  const [file, setFile] = useState<File | null>(null);
  const { submit, busy, failure, clearErrors } = useSubmit(form);
  return (
    <Form
      form={form}
      layout="vertical"
      className="task-form"
      onValuesChange={clearErrors}
      onFinish={(v: Row) =>
        submit(certificateSchema, v, () =>
          upload(`${base}?${new URLSearchParams({ id, title: v.title, name: file!.name, ...(v.expiresOn && { expiresOn: v.expiresOn }) })}`, file!),
        )
      }
    >
      <FailureAlert code={failure === 'validation' ? null : failure} />
      <div className="task-row">
        <Form.Item name="title" label={t('f.certTitle')} required>
          <Input maxLength={100} placeholder={t('cert.example')} />
        </Form.Item>
        <DateItem name="expiresOn" label="f.expiresOn" />
        <Form.Item label={t('sales.files')} required>
          <Upload
            accept={SALES_FILE_TYPES.join(',')}
            maxCount={1}
            showUploadList={false}
            beforeUpload={(f) => {
              setFile(f);
              return false;
            }}
          >
            <Button icon={<UploadOutlined />} className="cert-file">
              {file?.name ?? t('cert.choose')}
            </Button>
          </Upload>
        </Form.Item>
        <Form.Item label=" ">
          <Button type="primary" htmlType="submit" loading={busy} disabled={!file}>
            {t('task.add')}
          </Button>
        </Form.Item>
      </div>
    </Form>
  );
}
