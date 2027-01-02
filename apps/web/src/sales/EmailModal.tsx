import { useState } from 'react';
import { CopyOutlined, MailOutlined } from '@ant-design/icons';
import { Button, Input, Modal, Segmented } from 'antd';
import type { SalesKind } from '@erp/shared';
import { useMe, type Row } from '../api';
import { useCopy } from '../forms';
import { useI18n } from '../i18n';
import { localToday } from './common';
import { emailFor, followUpEmail, sampleEmail } from './email';

/** asking 为真时先打开“追问结果” */
export function EmailModal({ kind, doc, asking, onClose }: { kind: SalesKind; doc: Row; asking?: boolean; onClose: () => void }) {
  const { t } = useI18n();
  const sender = useMe().data?.name ?? '';
  const first = emailFor(kind, doc, sender);
  if (kind === 'orders') return <MailModal start={first} hint={t('email.hint')} onClose={onClose} />;
  const ask = followUpEmail(doc, sender, localToday());
  return <MailModal start={asking ? ask : first} choices={[[t('email.send'), first], [t('email.ask'), ask]]} hint={t('email.hint')} onClose={onClose} />;
}

export function SampleEmail({ row, onClose }: { row: Row; onClose: () => void }) {
  const { t } = useI18n();
  const me = useMe().data!;
  const mail = (kind: 'sent' | 'ask') => sampleEmail(kind, row, me.name, me.company.nameEn || me.company.nameZh);
  return <MailModal start={mail('sent')} choices={[[t('email.sampleSent'), mail('sent')], [t('email.sampleAsk'), mail('ask')]]} hint={t('email.sampleHint')} onClose={onClose} />;
}

interface Mail {
  subject: string;
  body: string;
}

/** 写好的英文邮件,可以先改再复制,或者用电脑上的邮件软件打开。系统自己不发邮件 */
export function MailModal({ start, choices, hint, onClose }: { start: Mail; choices?: [string, Mail][]; hint: string; onClose: () => void }) {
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
      {choices && (
        <Segmented
          style={{ marginBottom: 12 }}
          defaultValue={choices.findIndex(([, m]) => m.subject === start.subject)}
          options={choices.map(([label], value) => ({ label, value }))}
          onChange={(i) => setMail(choices[i]![1])}
        />
      )}
      <p className="muted">{hint}</p>
      <Input aria-label={t('email.subject')} value={mail.subject} onChange={(e) => setMail({ ...mail, subject: e.target.value })} style={{ marginBottom: 12 }} />
      <Input.TextArea aria-label={t('email.body')} value={mail.body} onChange={(e) => setMail({ ...mail, body: e.target.value })} autoSize={{ minRows: 12, maxRows: 22 }} />
    </Modal>
  );
}
