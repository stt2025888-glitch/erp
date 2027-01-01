import { useMemo, useState } from 'react';
import { UploadOutlined } from '@ant-design/icons';
import { Alert, App, Button, Drawer, Form, Input, Select, Table, Upload } from 'antd';
import { useQueryClient } from '@tanstack/react-query';
import { fromInteger, MAX_BANK_LINES, toInteger } from '@erp/shared';
import { api, ApiFailure, newId, type Row } from '../api';
import { errorText, useI18n } from '../i18n';
import { Money } from './common';
import { moneyText } from './EntryForm';
import { dayOrder, detectColumns, findHeader, isComplete, needsOrder, readFile, readStatement, readText, STATEMENT_FIELDS, type DayOrder, type Mapping, type StatementField } from './statement';

/** 选文件或粘贴 → 认出每一列 → 看一眼 → 导入 */
export function ImportStatement({ account, onClose }: { account: Row; onClose: () => void }) {
  const { t } = useI18n();
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const [source, setSource] = useState<{ name: string; rows: string[][] } | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [changed, setChanged] = useState<Mapping>({});
  const [chosenOrder, setOrder] = useState<DayOrder | null>(null);
  const [busy, setBusy] = useState(false);
  const [id] = useState(newId);

  const load = (name: string, rows: string[][] | null) => {
    setChanged({});
    setOrder(null);
    setFailure(rows ? null : t('bank.unreadable'));
    setSource(rows && { name, rows: rows.filter((r) => r.some(Boolean)) });
  };
  const header = useMemo(() => source && findHeader(source.rows), [source]);
  const mapping = useMemo((): Mapping => (source && header !== null ? { ...detectColumns(source.rows[header]!), ...changed } : {}), [source, header, changed]);
  const dates = source && header !== null && mapping.date !== undefined ? source.rows.slice(header + 1).map((r) => r[mapping.date!] ?? '') : [];
  const found = dayOrder(dates);
  const order = chosenOrder ?? found ?? 'DMY';
  const result = useMemo(() => (source && header !== null && isComplete(mapping) ? readStatement(source.rows, header, mapping, order) : null), [source, header, mapping, order]);
  const lines = result?.lines ?? [];
  const total = (income: boolean) => fromInteger(lines.filter((l) => l.amount.startsWith('-') !== income).reduce((s, l) => s + toInteger(l.amount.replace('-', ''), 4), 0n), 4);
  const columns = source && header !== null ? source.rows[header]!.map((name, i) => ({ value: i, label: name || `#${i + 1}` })).filter((c) => !c.label.startsWith('#')) : [];
  const fields = STATEMENT_FIELDS.filter((f) => mapping[f] !== undefined || f !== 'direction' || mapping.amount !== undefined);

  const run = async () => {
    setBusy(true);
    try {
      const done = await api('POST', '/finance/bank/imports', { id, accountId: account.id, fileName: source!.name, lines });
      await queryClient.invalidateQueries();
      const notes = [done.skipped > 0 && t('bank.skipped', { n: done.skipped }), done.early > 0 && t('bank.early', { n: done.early })].filter(Boolean);
      void message.success([t('bank.imported', { added: done.added, matched: done.matched }), ...notes].join(' '), notes.length > 0 ? 8 : 4);
      onClose();
    } catch (e) {
      if (!(e instanceof ApiFailure)) throw e;
      void message.error(errorText(t, e.error.fields?.[0]?.code ?? e.error.code));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Drawer
      open
      size={1040}
      className="record-drawer"
      title={t('bank.importTitle', { name: `${account.code} ${account.bankName}` })}
      onClose={onClose}
      mask={{ closable: !source }}
      footer={
        <div className="drawer-foot">
          <div className="first muted">{t('bank.importRepeat')}</div>
          <Button onClick={onClose}>{t('act.cancel')}</Button>
          <Button type="primary" loading={busy} disabled={lines.length === 0 || lines.length > MAX_BANK_LINES} onClick={() => void run()}>
            {t('bank.run', { n: lines.length })}
          </Button>
        </div>
      }
    >
      <section className="form-card bank-source">
        <p className="muted">{t('bank.importHint')}</p>
        <Upload
          accept=".csv,.txt,.xlsx,.xls"
          showUploadList={false}
          beforeUpload={(file) => {
            void readFile(file).then((rows) => load(file.name, rows));
            return false;
          }}
        >
          <Button icon={<UploadOutlined />}>{t('bank.pick')}</Button>
        </Upload>{' '}
        {source?.name && <b>{source.name}</b>}
        {!source && (
          <Input.TextArea aria-label={t('bank.paste')} placeholder={t('bank.paste')} style={{ margin: '14px 0 18px' }} autoSize={{ minRows: 4, maxRows: 8 }} onChange={(e) => e.target.value.trim() && load('', readText(e.target.value))} />
        )}
        {source && (
          <Button type="link" onClick={() => load('', [])}>
            {t('bank.again')}
          </Button>
        )}
        {failure && <Alert type="error" showIcon style={{ margin: '14px 0' }} title={failure} />}
        {source && source.rows.length > 0 && header === null && <Alert type="warning" showIcon style={{ margin: '14px 0' }} title={t('bank.noHeader')} />}
      </section>
      {source && header !== null && (
        <section className="form-card">
          <h2>{t('bank.columns')}</h2>
          <p className="muted">{t('bank.columnsHint')}</p>
          <Form layout="vertical" className="bank-columns">
            {fields.map((f: StatementField) => (
              <Form.Item key={f} label={t(`bank.field.${f}`)}>
                <Select
                  aria-label={t(`bank.field.${f}`)}
                  value={mapping[f] ?? -1}
                  onChange={(at: number) => setChanged((old) => ({ ...old, [f]: at < 0 ? undefined : at }))}
                  options={[{ value: -1, label: t('bank.noColumn') }, ...columns]}
                  popupMatchSelectWidth={false}
                />
              </Form.Item>
            ))}
            {needsOrder(dates) && (
              <Form.Item label={t('bank.order')} extra={found ? undefined : <span className="negative">{t('bank.orderHint')}</span>}>
                <Select aria-label={t('bank.order')} value={order} onChange={setOrder} options={(['DMY', 'MDY'] as const).map((o) => ({ value: o, label: t(`bank.order.${o}`) }))} />
              </Form.Item>
            )}
          </Form>
        </section>
      )}
      {result && (
        <>
          {result.bad.length > 0 && (
            <Alert
              type="warning"
              showIcon
              style={{ marginBottom: 16 }}
              title={t('bank.badRows', { n: result.bad.length })}
              description={result.bad.slice(0, 5).map((b) => (
                <div key={b.row}>{t('bank.badRow', { row: b.row, text: b.text })}</div>
              ))}
            />
          )}
          <div className="panel">
            <div className="list-summary" style={{ marginTop: 16 }}>
              <span>{t('bank.found', { n: lines.length })}</span>
              <span>{t('bank.foundIn', { amount: moneyText(total(true)) })}</span>
              <span>{t('bank.foundOut', { amount: moneyText(total(false)) })}</span>
            </div>
            <Table
              size="small"
              rowKey={(l) => lines.indexOf(l)}
              dataSource={lines}
              pagination={{ pageSize: 10, showSizeChanger: false }}
              scroll={{ x: 'max-content' }}
              columns={[
                { title: t('f.date'), width: 110, render: (_, l) => <span className="num nowrap">{l.date}</span> },
                { title: t('f.amount'), align: 'right', render: (_, l) => <Money strong value={l.amount} /> },
                { title: t('bank.field.balance'), align: 'right', render: (_, l) => l.balance && <Money value={l.balance} /> },
                { title: t('bank.field.party'), dataIndex: 'party' },
                { title: t('bank.field.remark'), render: (_, l) => [l.remark, l.reference].filter(Boolean).join(' · ') },
              ]}
            />
          </div>
        </>
      )}
    </Drawer>
  );
}
