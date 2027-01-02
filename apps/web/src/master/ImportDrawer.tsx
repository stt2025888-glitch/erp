import { useMemo, useRef, useState } from 'react';
import { DownloadOutlined } from '@ant-design/icons';
import { Alert, App, Button, Drawer, Input, Progress, Table } from 'antd';
import { useQueryClient } from '@tanstack/react-query';
import { can } from '@erp/shared';
import { api, ApiFailure, newId, useCan, useLookups, useMe, type Row } from '../api';
import { errorText, useI18n } from '../i18n';
import { PAGES } from './pages';
import { importColumns, readTable, toTable, type Importable, type ImportRow } from './table';

const MAX_ROWS = 1000;
const keyOf = (r: ImportRow) => r.cells.join('\t');

/** 同名同规格的产品当作已经有了。同名的客户和供应商由后端拦,产品允许同名,所以在这里查 */
async function exists(resource: Importable, values: Row) {
  if (resource !== 'products' || values.code) return false;
  const query = new URLSearchParams({ q: values.nameZh.slice(0, 100), active: 'all', pageSize: '100' });
  const { items } = await api<{ items: Row[] }>('GET', `/master/products?${query}`);
  const key = (r: Row) => `${r.nameZh}\n${r.spec ?? ''}`.toLowerCase();
  return items.some((r) => key(r) === key(values));
}

/** 从 Excel 粘贴 → 检查 → 一行一行保存。没成功的行留在格子里,改好可以再导入 */
export function ImportDrawer({ resource, onClose }: { resource: Importable; onClose: () => void }) {
  const { t, locale } = useI18n();
  const { modal, message } = App.useApp();
  const queryClient = useQueryClient();
  const allowed = useCan();
  const me = useMe().data!;
  const lookups = useLookups().data;
  const [text, setText] = useState('');
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [result, setResult] = useState<{ done: number; left: number } | null>(null);
  const [refused, setRefused] = useState<Record<string, ImportRow['others']>>({});
  // 同一行重试时用同一个 id:网络断了但其实已经保存的,不会再建一条
  const ids = useRef(new Map<string, string>());

  const columns = importColumns(resource, allowed);
  const table = useMemo(
    () =>
      lookups && text.trim()
        ? readTable(resource, text, {
            locale,
            lookups,
            allowed,
            makeId: newId,
            defaults: {
              ...PAGES[resource].defaults,
              // 类型和单位各行不同,必须写在表里
              ...(resource === 'products' && { type: undefined, unitCode: undefined }),
              ...(resource === 'customers' && !can(me.permissions, 'customer.viewAll') && { ownerId: me.id }),
            },
          })
        : null,
    [text, lookups, resource, locale, me],
  );
  const rows = (table?.rows ?? []).map((r, i) => ({ ...r, line: i + 2, others: [...r.others, ...(refused[keyOf(r)] ?? [])] }));
  const isBad = (r: ImportRow) => r.others.length > 0 || Object.keys(r.errors).length > 0;
  const good = rows.filter((r) => !isBad(r));
  const bad = rows.length - good.length;
  const blocked = !table || table.missing.length > 0 || table.repeated.length > 0 || rows.length > MAX_ROWS;
  const names = (list: string[]) => list.join(locale === 'zh' ? '、' : ', ');

  const template = () => {
    const header = columns.map((c) => c.label(locale) + (c.field.required && !c.list ? ' *' : '')).join(',');
    const url = URL.createObjectURL(new Blob(['\ufeff', header, '\r\n'], { type: 'text/csv' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: `${t(resource)}.csv` });
    a.click();
    // 立刻收回网址的话,浏览器来不及取文件名
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };

  const run = async () => {
    setResult(null);
    const saved = new Set<string>();
    const failed: typeof refused = {};
    setProgress({ done: 0, total: good.length });
    for (const [i, row] of good.entries()) {
      const key = keyOf(row);
      try {
        // 重试时不查重名:可能查到的就是上次其实已经保存的那一条
        if (!ids.current.has(key) && (await exists(resource, row.values))) {
          failed[key] = [{ label: null, code: 'importExists' }];
        } else {
          if (!ids.current.has(key)) ids.current.set(key, newId());
          await api('POST', `/master/${resource}`, { ...row.values, id: ids.current.get(key) });
          saved.add(key);
        }
      } catch (e) {
        if (!(e instanceof ApiFailure)) throw e;
        const label = (path: string) => columns.find((c) => c.field.name === path.split('.').at(-1))?.label(locale) ?? null;
        failed[key] = e.error.fields?.map((f) => ({ label: label(f.path), code: f.code })) ?? [{ label: null, code: e.error.code }];
        // 断网、服务器出错或登录过期时后面的也不会成功,停下来等人重试
        if (!e.error.fields && ([0, 401, 403].includes(e.status) || e.status >= 500)) {
          void message.error(errorText(t, e.error.code));
          delete failed[key];
          break;
        }
      }
      setProgress({ done: i + 1, total: good.length });
    }
    setProgress(null);
    const left = rows.filter((r) => !saved.has(keyOf(r)));
    setRefused(failed);
    setResult({ done: saved.size, left: left.length });
    setText(left.length ? toTable([table!.headers, ...left.map((r) => r.cells)]) : '');
    await queryClient.invalidateQueries();
  };

  const close = () => {
    if (progress) return;
    if (!text.trim()) return onClose();
    modal.confirm({
      title: t('ui.unsavedTitle'),
      content: t('ui.unsavedText'),
      okText: t('act.discard'),
      cancelText: t('act.continue'),
      okButtonProps: { danger: true },
      onOk: onClose,
    });
  };

  return (
    <Drawer
      open
      className="record-drawer"
      size={1080}
      title={t('import.title', { name: t(resource) })}
      onClose={close}
      mask={{ closable: !progress }}
      footer={
        <div className="drawer-foot">
          {progress ? (
            <Progress percent={Math.round((progress.done / progress.total) * 100)} format={() => `${progress.done} / ${progress.total}`} />
          ) : (
            <>
              {good.length > 0 && !blocked && <span className="muted">{t('import.notDeletable')}</span>}
              <Button type="primary" className="push" disabled={blocked || good.length === 0} onClick={() => void run()}>
                {t('import.run', { n: blocked ? 0 : good.length })}
              </Button>
            </>
          )}
        </div>
      }
    >
      {result && (
        <Alert
          showIcon
          type={result.left ? 'warning' : 'success'}
          style={{ marginBottom: 16 }}
          title={result.left ? t('import.left', { n: result.done, left: result.left }) : t('import.done', { n: result.done })}
        />
      )}
      <section className="form-card">
        <ol className="import-steps">
          <li>
            {t('import.step1')}{' '}
            <Button size="small" icon={<DownloadOutlined />} onClick={template}>
              {t('import.template')}
            </Button>
          </li>
          <li>{t('import.step2')}</li>
        </ol>
        <Input.TextArea
          aria-label={t('import.paste')}
          placeholder={t('import.paste')}
          rows={table ? 4 : 8}
          wrap="off"
          disabled={progress !== null}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setRefused({});
          }}
        />
        {!table && (
          <p className="muted import-columns">
            {t('import.columns')}
            {locale === 'zh' ? '：' : ': '}
            {names(columns.map((c) => c.label(locale) + (c.field.required && !c.list ? ' *' : '')))}
          </p>
        )}
      </section>
      {table && (
        <section className="form-card">
          {table.missing.length > 0 && (
            <Alert type="error" showIcon style={{ marginBottom: 12 }} title={t('import.missing', { names: names(table.missing.map((c) => c.label(locale))) })} />
          )}
          {table.repeated.length > 0 && (
            <Alert type="error" showIcon style={{ marginBottom: 12 }} title={t('import.repeated', { names: names(table.repeated) })} />
          )}
          {rows.length > MAX_ROWS && <Alert type="error" showIcon style={{ marginBottom: 12 }} title={t('import.tooMany', { n: MAX_ROWS })} />}
          {table.columns.includes(null) && (
            <Alert type="warning" showIcon style={{ marginBottom: 12 }} title={t('import.unknown', { names: names(table.headers.filter((h, i) => h && !table.columns[i])) })} />
          )}
          <h2>{t('import.ready', { total: rows.length, good: good.length, bad })}</h2>
          {bad > 0 && <p className="muted">{t('import.fixHint')}</p>}
          <Table<(typeof rows)[number]>
            className="read-table"
            size="small"
            rowKey="line"
            // 有问题的排在前面
            dataSource={[...rows].sort((a, b) => Number(isBad(b)) - Number(isBad(a)))}
            pagination={{ pageSize: 50, showSizeChanger: false, hideOnSinglePage: true }}
            scroll={{ x: 'max-content' }}
            columns={[
              { title: '#', dataIndex: 'line', width: 56, render: (v) => <span className="num muted">{v}</span> },
              {
                title: t('import.status'),
                width: 180,
                render: (_, r) =>
                  r.others.length ? (
                    <span className="import-error">
                      {r.others.map((o) => `${o.label ? `${o.label} ` : ''}${errorText(t, o.code)}`).join(locale === 'zh' ? '；' : '; ')}
                    </span>
                  ) : isBad(r) ? null : (
                    <span className="muted">{t('import.good')}</span>
                  ),
              },
              ...table.headers.flatMap((h, i) =>
                table.columns[i]
                  ? [
                      {
                        title: h,
                        key: i,
                        render: (_: unknown, r: ImportRow) => (
                          <>
                            <span className="import-cell">{r.cells[i]}</span>
                            {r.errors[i] && <div className="import-error">{errorText(t, r.errors[i])}</div>}
                          </>
                        ),
                      },
                    ]
                  : [],
              ),
            ]}
          />
        </section>
      )}
    </Drawer>
  );
}
