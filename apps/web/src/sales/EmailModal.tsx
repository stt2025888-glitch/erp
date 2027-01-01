import { useState } from 'react';
import { CopyOutlined, MailOutlined } from '@ant-design/icons';
import { Button, Input, Modal } from 'antd';
import type { SalesKind } from '@erp/shared';
import { useMe, type Row } from '../api';
import { useCopy } from '../forms';
import { useI18n } from '../i18n';
import { emailFor } from './email';

export function EmailModal({ kind, doc, onClose }: { kind: SalesKind; doc: Row; onClose: () => void }) {
  const { t } = useI18n();
  const me = useMe().data;
  return <MailModal start={emailFor(kind, doc, me?.name ?? '')} hint={t('email.hint')} onClose={onClose} />;
}

/** 写好的英文邮件,可以先改再复制,或者用电脑上的邮件软件打开。系统自己不发邮件 */
export function MailModal({ start, hint, onClose }: { start: { subject: string; body: string }; hint: string; onClose: () => void }) {
  const { t } = useI18n();
  const copy = useCopy();
  const [mail, setMail] = useState(start);
  return (
    <Modal
      open
      width={680}
      title={t('email.title')}
      onCancel={onClose}
      footer={
        <>
          <Button icon={<MailOutlined />} href={`mailto:?subject=${encodeURIComponent(mail.subject)}&body=${encodeURIComponent(mail.body.replace(/\n/g, '\r\n'))}`}>
            {t('email.open')}
          </Button>
          <Button type="primary" icon={<CopyOutlined />} onClick={() => void copy(mail.body)}>
            {t('email.copy')}
          </Button>
        </>
      }
    >
      <p className="muted">{hint}</p>
      <Input aria-label={t('email.subject')} value={mail.subject} onChange={(e) => setMail({ ...mail, subject: e.target.value })} style={{ marginBottom: 12 }} />
      <Input.TextArea aria-label={t('email.body')} value={mail.body} onChange={(e) => setMail({ ...mail, body: e.target.value })} autoSize={{ minRows: 12, maxRows: 22 }} />
    </Modal>
  );
}
