import { Table, type TableProps } from 'antd';
import dayjs from 'dayjs';
import type { AuditEntry } from '@erp/shared';
import { Person } from './ui';
import { isKey, permissionText, useI18n, type Key, type T } from './i18n';

const translated = (t: T, key: string, fallback: string) => (isKey(key) ? t(key) : fallback);

/** 这些字段存的是代码,各有自己的文字 */
const CODES: Record<string, string> = {
  severity: 'quality.severity', causeType: 'quality.cause', lossReason: 'loss', source: 'source', closeReason: 'inquiry.reason',
  mode: 'booking.mode', freightTerm: 'booking.freight', blType: 'booking.bl', docType: 'doc.type', docTypes: 'doc.type', docStatus: 'doc.status',
  invoiceKind: 'taxInvoice.kind', invoiceUsage: 'taxInvoice.usage', refundMethod: 'refund.method', tenor: 'lc.tenor',
  rest: 'rest', priority: 'schedule.priority', bankKind: 'bank.kind', bankType: 'bank.type',
};

function show(t: T, value: unknown, field = ''): string {
  if (value === null || value === undefined || value === '') return t('ui.none');
  if (typeof value === 'boolean') return t(value ? 'ui.yes' : 'ui.no');
  if (Array.isArray(value)) return value.length === 0 ? t('ui.none') : value.map((v) => show(t, v, field)).join('\n');
  if (typeof value === 'object') {
    return Object.entries(value)
      .filter(([k, v]) => k !== 'id' && v !== '' && v !== null)
      .map(([, v]) => show(t, v))
      .join(', ');
  }
  const text = String(value);
  if (/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d/.test(text)) return dayjs(text).format('YYYY-MM-DD HH:mm');
  if (field in CODES) return translated(t, `${CODES[field]}.${text}`, text);
  for (const prefix of ['type', 'trigger', 'operation', 'expense.type', 'calendar']) if (isKey(`${prefix}.${text}`)) return t(`${prefix}.${text}` as Key);
  return text;
}

/** 权限很多,只写多了哪些、少了哪些 */
function PermissionChanges({ from, to }: { from: string[]; to: string[] }) {
  const { t } = useI18n();
  const added = to.filter((p) => !from.includes(p));
  const removed = from.filter((p) => !to.includes(p));
  const names = (list: string[]) => list.map((p) => permissionText(t, p)).join(t('ui.comma'));
  return (
    <span>
      {added.length > 0 && <div>{t('roles.added', { names: names(added) })}</div>}
      {removed.length > 0 && <div>{t('roles.removed', { names: names(removed) })}</div>}
    </span>
  );
}

export function Changes({ entry }: { entry: AuditEntry }) {
  const { t } = useI18n();
  return (
    <div className="changes">
      {Object.entries(entry.changes).map(([field, [from, to]]) => (
        <div key={field}>
          <span className="field">{translated(t, `f.${field}`, field)}</span>
          {field === 'permissions' ? (
            <PermissionChanges from={(from ?? []) as string[]} to={(to ?? []) as string[]} />
          ) : (
            <span>
              {entry.action !== 'CREATE' && (
                <>
                  <span className="from">{show(t, from, field)}</span>
                  {' → '}
                </>
              )}
              {show(t, to, field)}
            </span>
          )}
        </div>
      ))}
    </div>
  );
}

export function AuditTable({
  entries,
  loading,
  single,
  pagination = false,
}: {
  entries?: AuditEntry[];
  loading: boolean;
  /** 只看一条资料的历史,不用重复显示资料名称 */
  single?: boolean;
  pagination?: TableProps['pagination'];
}) {
  const { t } = useI18n();
  return (
    <Table<AuditEntry>
      size="small"
      rowKey="id"
      loading={loading}
      dataSource={entries}
      pagination={pagination}
      scroll={single ? undefined : { x: 1000 }}
      columns={[
        {
          title: t('f.at'),
          width: 150,
          render: (_, e) => <span className="num nowrap">{dayjs(e.at).format('YYYY-MM-DD HH:mm')}</span>,
        },
        { title: t('f.user'), width: 140, render: (_, e) => <Person name={e.userName} /> },
        ...(single
          ? []
          : [
              {
                title: t('f.entity'),
                width: 130,
                render: (_: unknown, e: AuditEntry) => translated(t, e.entity, e.entity),
              },
              { title: t('f.record'), width: 220, dataIndex: 'label' },
            ]),
        { title: t('f.action'), width: 110, render: (_, e) => <span className={`act act-${e.action}`}>{translated(t, `action.${e.action}`, e.action)}</span> },
        { title: t('f.changes'), render: (_, e) => <Changes entry={e} /> },
      ]}
    />
  );
}
