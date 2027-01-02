import { useState } from 'react';
import { PlusOutlined } from '@ant-design/icons';
import { Button, Form, InputNumber, Modal } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { SALES_STATUSES } from '@erp/shared';
import { api, useCan, useMe, type Row } from '../api';
import { FailureAlert, useSubmit } from '../forms';
import { useI18n } from '../i18n';
import { ListPage, OpenLink } from '../ListPage';
import { localToday, SalesStatusTag } from '../sales/common';
import { grouped, TitleCell } from '../ui';
import { ReceiveProgress, SupplierSelect } from './common';
import { PurchaseDrawer } from './PurchaseDrawer';

export function PurchasePage() {
  const { t } = useI18n();
  const can = useCan();
  const [setting, setSetting] = useState(false);
  const today = localToday();
  return (
    <>
      <ListPage
        exportAs="purchase-orders"
        title={t('purchase-orders')}
        name={t('purchase.name')}
        url="/purchase/orders"
        search={t('purchase.search')}
        newLabel={can('purchase.edit') ? t('purchase.new') : undefined}
        status={{
          label: t('sales.notVoid'),
          options: [
            ...SALES_STATUSES.map((s) => ({ value: s, label: t(`sales.status.${s}`) })),
            { value: 'LATE', label: t('purchase.lateOnly') },
            { value: 'all', label: t('ui.all') },
          ],
        }}
        filters={({ params, change }) => (
          <SupplierSelect
            allowClear
            aria-label={t('f.supplier')}
            placeholder={t('f.supplier')}
            style={{ width: 220 }}
            value={params.get('supplierId')}
            onChange={(supplierId) => change({ supplierId })}
          />
        )}
        tools={({ change }) => (
          <span className="tags">
            {can('purchase.approve') && <Button onClick={() => setSetting(true)}>{t('purchase.settingButton')}</Button>}
            {can('purchase.edit') && (
              <Button type="primary" icon={<PlusOutlined />} onClick={() => change({ open: 'new' }, false)}>
                {t('purchase.new')}
              </Button>
            )}
          </span>
        )}
        columns={() => [
          {
            title: t('f.supplier'),
            render: (_, r) => (
              <OpenLink id={r.id}>
                <TitleCell mark title={r.supplierName} sub={r.code + (r.revision > 1 ? ` · V${r.revision}` : '')} />
              </OpenLink>
            ),
          },
          { title: t('f.date'), width: 120, render: (_, r) => <span className="num nowrap">{r.date}</span> },
          {
            title: t('f.total'),
            width: 170,
            align: 'right',
            render: (_, r) => (
              <span className="num nowrap">
                <b>{grouped(r.total)}</b> {r.currencyCode}
              </span>
            ),
          },
          {
            title: t('f.deliveryDate'),
            width: 190,
            render: (_, r) => (
              <span className="tags">
                <span className="num nowrap">{r.deliveryDate}</span>
                {r.status === 'EFFECTIVE' && r.deliveryDate < today && <span className="code-chip warn">{t('purchase.late')}</span>}
              </span>
            ),
          },
          { title: t('receiving'), width: 150, render: (_, r) => <ReceiveProgress row={r} /> },
          {
            title: t('ui.status'),
            width: 180,
            render: (_, r) => (
              <span className="tags">
                <SalesStatusTag status={r.status} />
                {r.changePending && <span className="code-chip warn">{t('sales.changePending')}</span>}
              </span>
            ),
          },
        ]}
      >
        {(id, { open, close }) => <PurchaseDrawer key={id} id={id === 'new' ? null : id} onOpen={open} onClose={close} />}
      </ListPage>
      {setting && <Setting onClose={() => setSetting(false)} />}
    </>
  );
}

function Setting({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  const base = useMe().data!.company.baseCurrencyCode;
  const [form] = Form.useForm();
  const { submit, busy, failure } = useSubmit(form);
  const found = useQuery({ queryKey: ['purchase', 'settings'], queryFn: () => api('GET', '/purchase/settings'), refetchOnWindowFocus: false });
  return (
    <Modal
      open
      title={t('purchase-settings')}
      okText={t('act.save')}
      okButtonProps={{ loading: busy, disabled: !found.data }}
      onOk={() => form.submit()}
      onCancel={onClose}
    >
      <FailureAlert code={failure === 'validation' ? null : failure} onReload={() => void found.refetch()} />
      <p>{t('purchase.settingText')}</p>
      {found.data && (
        <Form
          form={form}
          layout="vertical"
          initialValues={found.data}
          onFinish={async (v: Row) => {
            if (await submit(null, v, () => api('PATCH', '/purchase/settings', { ...v, version: found.data!.version }))) onClose();
          }}
        >
          <Form.Item name="approvalLimit" label={`${t('f.approvalLimit')} (${base})`}>
            <InputNumber stringMode controls={false} style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item name="priceRiseLimit" label={t('f.priceRiseLimit')} extra={t('purchase.riseHint')}>
            <InputNumber stringMode controls={false} style={{ width: '100%' }} suffix={<span className="muted">%</span>} />
          </Form.Item>
        </Form>
      )}
    </Modal>
  );
}
