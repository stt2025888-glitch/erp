import { useState } from 'react';
import { Button, Form, Modal, Radio, Skeleton, Tooltip } from 'antd';
import { useQuery } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { useNavigate } from 'react-router';
import { REFUND_METHODS, REFUND_STATES, refundSettingSchema, type RefundMethod } from '@erp/shared';
import { api, useCan, useMe, type Row } from '../api';
import { DateRange, Money } from '../finance/common';
import { FailureAlert, useSubmit } from '../forms';
import { useI18n } from '../i18n';
import { ListPage, OpenLink } from '../ListPage';
import { DaysLeft, grouped, TitleCell } from '../ui';
import { StateTag } from './common';
import { DeclarationDrawer } from './DeclarationsPage';

/** 每张报关单的退税走到哪一步:还差什么、能退多少、哪天到期 */
export function RefundTrackingPage() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const can = useCan();
  const canEdit = can('refund.edit');
  const seesDeclarations = can('customs.view');
  const margin = can('sales.margin');
  const base = useMe().data!.company.baseCurrencyCode;
  const [setting, setSetting] = useState(false);
  return (
    <>
      <ListPage
        exportAs="refund-tracking"
        title={t('refund-tracking')}
        name={t('refund.trackName')}
        url="/refund-claims/tracking"
        search={t('refund.search')}
        emptyTitle={t('refund.trackNone')}
        emptyText={t('refund.trackEmpty')}
        tools={() => canEdit && <Button onClick={() => setSetting(true)}>{t('refund.method')}</Button>}
        status={{ label: t('refund.OPEN'), options: [...REFUND_STATES.map((s) => ({ value: s, label: t(`refund.status.${s}`) })), { value: 'all', label: t('ui.all') }] }}
        filters={(tools) => <DateRange {...tools} />}
        summary={(d) => (
          <>
            <span>
              {t('refund.todo')} <b>{t('refund.count', { n: d.summary.todo })}</b>
            </span>
            <span>
              {t('refund.expected')} <b>{`${grouped(d.summary.expected)} ${base}`}</b>
            </span>
            {(['noInvoice', 'noRate', 'urgent'] as const).map(
              (k) =>
                d.summary[k] > 0 && (
                  <span className="bad" key={k}>
                    {t(`refund.${k}`)} <b>{t('refund.count', { n: d.summary[k] })}</b>
                  </span>
                ),
            )}
          </>
        )}
        columns={() => [
          {
            title: t('f.customer'),
            render: (_, r) => {
              const cell = <TitleCell mark title={r.customerName} sub={`${r.code} · ${r.shipmentCode}`} />;
              return seesDeclarations ? <OpenLink id={r.id}>{cell}</OpenLink> : cell;
            },
          },
          { title: t('f.declarationNo'), render: (_, r) => <TitleCell title={r.declarationNo || '–'} sub={r.exportedOn ?? ''} /> },
          { title: t('f.fob'), align: 'right', render: (_, r) => <Money value={r.fob} currency={r.currencyCode} /> },
          { title: t('refund.expected'), align: 'right', render: (_, r) => (r.state === 'NONE' ? null : <Money strong value={r.expected} currency={r.baseCurrencyCode} />) },
          {
            title: t('refund.collected'),
            align: 'right',
            // 申报期限也是收汇期限,快到了还没收齐才标红
            render: (_, r) => r.collected !== null && <span className={`num${r.claimBy && r.collected !== '100' && dayjs(r.claimBy).diff(dayjs(), 'day') < 90 ? ' qty-out' : ''}`}>{`${r.collected}%`}</span>,
          },
          ...(margin
            ? [
                {
                  title: <Tooltip title={t('exchange.hint')}>{t('exchange.each')}</Tooltip>,
                  align: 'right' as const,
                  render: (_: unknown, r: Row) =>
                    r.exchange && (
                      <Tooltip title={t('exchange.how', { bought: grouped(r.exchange.bought), fee: grouped(r.exchange.fee), refund: grouped(r.exchange.refund), fob: `${grouped(r.fob)} ${r.currencyCode}` })}>
                        <span className={`num${r.exchange.loss ? ' negative' : ''}`}>
                          {r.exchange.each}
                          <small className="block muted">{t('exchange.atRate', { rate: r.exchange.rate })}</small>
                        </span>
                      </Tooltip>
                    ),
                },
              ]
            : []),
          { title: t('refund.claimBy'), width: 130, render: (_, r) => (['NO_RATE', 'NO_INVOICE', 'READY'].includes(r.state) ? <DaysLeft date={r.claimBy} /> : <span className="num muted nowrap">{r.claimBy}</span>) },
          { title: t('ui.status'), width: 170, render: (_, r) => <TitleCell title={<StateTag of="refund" value={r.state} />} sub={r.claims.join(', ') || r.refundNote} /> },
          {
            width: 110,
            align: 'right',
            render: (_, r) =>
              canEdit &&
              r.state === 'READY' && (
                <Button
                  size="small"
                  onClick={(e) => {
                    e.stopPropagation(); // 不然整行的点击会接着打开报关单
                    void navigate(`/refund-claims?open=new&declarationId=${r.id}`);
                  }}
                >
                  {t('refund.claimIt')}
                </Button>
              ),
          },
        ]}
      >
        {(id, { open, close }) => id !== 'new' && seesDeclarations && <DeclarationDrawer key={id} id={id} onOpen={open} onClose={close} />}
      </ListPage>
      {setting && <MethodModal onClose={() => setSetting(false)} />}
    </>
  );
}

/** 外贸企业用免退税,生产企业用免抵退税。公司登记的是哪一种,由财务定 */
function MethodModal({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  const [form] = Form.useForm();
  const { submit, busy, failure } = useSubmit(form);
  const setting = useQuery({ queryKey: ['refund-claims', 'setting'], queryFn: () => api<{ method: RefundMethod; version: number } & Row>('GET', '/refund-claims/setting') }).data;
  return (
    <Modal
      open
      title={t('refund.method')}
      okText={t('act.save')}
      okButtonProps={{ loading: busy, disabled: !setting }}
      onOk={() => form.submit()}
      onCancel={onClose}
    >
      <FailureAlert code={failure} />
      <p>{t('refund.methodText')}</p>
      {!setting ? (
        <Skeleton active />
      ) : (
        <Form
          form={form}
          initialValues={{ method: setting.method }}
          onFinish={async (v: Row) => {
            const input = { ...v, version: setting.version };
            if (await submit(refundSettingSchema, input, () => api('PATCH', '/refund-claims/setting', input))) onClose();
          }}
        >
          <Form.Item name="method">
            <Radio.Group className="method-list">
              {REFUND_METHODS.map((m) => (
                <Radio key={m} value={m}>
                  <b>{t(`refund.method.${m}`)}</b>
                  <small className="muted">{t(`refund.method.${m}Hint`)}</small>
                </Radio>
              ))}
            </Radio.Group>
          </Form.Item>
        </Form>
      )}
    </Modal>
  );
}
