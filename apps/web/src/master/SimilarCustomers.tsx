import { useEffect, useState } from 'react';
import { Alert, Form, type FormInstance } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { api, type Row } from '../api';
import { useI18n, type Key } from '../i18n';

/** 填名称、网站或邮箱时,提醒可能已经有同事在跟这个客户 */
export function SimilarCustomers({ form, id }: { form: FormInstance; id: string | null }) {
  const { t } = useI18n();
  const name = (Form.useWatch('name', form) as string | undefined) ?? '';
  const website = (Form.useWatch('website', form) as string | undefined) ?? '';
  const contacts = (Form.useWatch('contacts', form) as Row[] | undefined) ?? [];
  const emails = contacts.map((c) => c?.email).filter(Boolean).join(',');
  const typed = new URLSearchParams({ name: name.slice(0, 200), website: website.slice(0, 200), emails: emails.slice(0, 4000), ...(id && { id }) }).toString();
  const [query, setQuery] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setQuery(typed), 400);
    return () => clearTimeout(timer);
  }, [typed]);
  const found = useQuery({
    queryKey: ['similar-customers', query],
    queryFn: () => api<Row[]>('GET', `/similar-customers?${query}`),
    enabled: query !== '',
    placeholderData: (previous) => previous,
  });
  if (!found.data?.length) return null;
  return (
    <Alert
      type="warning"
      showIcon
      style={{ marginBottom: 16 }}
      title={t('similar.title')}
      description={
        <ul className="plain-list">
          {found.data.map((c, i) => (
            <li key={c.customer?.id ?? i}>
              {t(`similar.${c.by}` as Key, { owner: c.owner })}
              {c.customer && (
                <>
                  {' '}
                  <a href={`/customers?open=${c.customer.id}`} target="_blank" rel="noreferrer">
                    {c.customer.name}
                  </a>
                </>
              )}
              {!c.active && ` (${t('ui.inactive')})`}
            </li>
          ))}
        </ul>
      }
    />
  );
}
