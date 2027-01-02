import { useEffect, useState } from 'react';
import { InputNumber, Result, Table, Tag } from 'antd';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { BomExplosion, BomNode, BomProduct, BomTotal } from '@erp/shared';
import { Link } from 'react-router';
import { api, ApiFailure, useCan, type Row } from '../api';
import { errorText, localName, useI18n, type Key } from '../i18n';
import { grouped } from '../ui';

/** 做若干个产品要用多少料:逐层展开,加上最底层合计。计算都在后端 */
export function Explosion({ bom }: { bom: Row }) {
  const { t, locale } = useI18n();
  const canMake = useCan()('production.edit');
  const [typed, setTyped] = useState<string | null>(bom.outputQty);
  const [quantity, setQuantity] = useState<string>(bom.outputQty);
  useEffect(() => {
    const timer = setTimeout(() => setQuantity(typed ?? ''), 300);
    return () => clearTimeout(timer);
  }, [typed]);

  const result = useQuery({
    queryKey: ['boms', 'explosion', bom.id, quantity],
    queryFn: () => api<BomExplosion>('GET', `/boms/${bom.id}/explosion?${new URLSearchParams({ quantity })}`),
    enabled: quantity !== '',
    placeholderData: keepPreviousData,
  });
  const failure = result.error instanceof ApiFailure ? result.error.error : null;
  const fieldFailure = failure?.fields?.[0]?.code;

  const name = (p: BomProduct) => (
    <>
      <span className="num muted">{p.code}</span> {localName(locale, p)}
      {!p.active && <Tag style={{ marginLeft: 8 }}>{t('ui.inactive')}</Tag>}
    </>
  );
  const missing = <Tag color="warning">{t('bom.missing')}</Tag>;
  const required = {
    title: t('f.required'),
    width: 170,
    align: 'right' as const,
    render: (_: unknown, r: BomNode | BomTotal) => (
      <span className="num">
        <b>{grouped(r.required)}</b> {r.unitCode}
      </span>
    ),
  };
  const type = {
    title: t('f.type'),
    width: 110,
    render: (_: unknown, r: BomNode | BomTotal) => t(`type.${r.product.type}` as Key),
  };

  return (
    <>
      <section className="form-card" style={{ paddingBottom: 20 }}>
        <label htmlFor="bom-quantity" style={{ marginRight: 12 }}>
          {t('bom.makeQuantity')}
        </label>
        <InputNumber
          id="bom-quantity"
          stringMode
          controls={false}
          style={{ width: 200 }}
          status={fieldFailure ? 'error' : undefined}
          suffix={<span className="muted">{bom.unitCode}</span>}
          value={typed}
          onChange={setTyped}
        />
        <div className="muted" style={{ marginTop: 10 }}>
          {fieldFailure ? errorText(t, fieldFailure) : t('hint.required')}
        </div>
        {bom.status === 'ACTIVE' && canMake && quantity !== '' && !failure && (
          <Link to={`/production-orders?open=new&${new URLSearchParams({ productId: bom.productId, quantity })}`} style={{ display: 'inline-block', marginTop: 10 }}>
            {t('bom.makeThis')}
          </Link>
        )}
      </section>
      {failure && !fieldFailure ? (
        <Result status="warning" title={errorText(t, failure.code)} />
      ) : (
        !fieldFailure &&
        quantity !== '' && (
          <>
            <section className="form-card">
              <h2>{t('bom.tree')}</h2>
              {result.data && (
                <Table<BomNode>
                  size="small"
                  rowKey="key"
                  loading={result.isFetching}
                  dataSource={result.data.tree}
                  pagination={false}
                  scroll={{ x: 800 }}
                  style={{ marginBottom: 16 }}
                  expandable={{ defaultExpandAllRows: true }}
                  columns={[
                    {
                      title: t('f.component'),
                      render: (_, r) => (
                        <>
                          {name(r.product)}{' '}
                          {r.revision !== null && <span className="code-chip">V{r.revision}</span>}
                          {r.missingBom && missing}
                        </>
                      ),
                    },
                    type,
                    { title: t('f.operationId'), width: 140, dataIndex: 'operationName' },
                    {
                      title: t('f.scrapPercent'),
                      width: 110,
                      align: 'right',
                      render: (_, r) => <span className="num">{r.scrapPercent}</span>,
                    },
                    required,
                  ]}
                />
              )}
            </section>
            <section className="form-card">
              <h2>{t('bom.totals')}</h2>
              <Table<BomTotal>
                size="small"
                rowKey={(r) => r.product.id}
                loading={result.isFetching}
                dataSource={result.data?.totals}
                pagination={false}
                scroll={{ x: 700 }}
                style={{ marginBottom: 16 }}
                columns={[
                  {
                    title: t('f.component'),
                    render: (_, r) => (
                      <>
                        {name(r.product)} {r.missingBom && missing}
                        {r.substitutes?.map((s) => (
                          <small className="block muted" key={s.product.id}>
                            {t('sub.use', { name: `${s.product.code} ${localName(locale, s.product)}`, required: `${grouped(s.required)} ${s.product.unitCode}`, available: grouped(s.available) })}
                          </small>
                        ))}
                      </>
                    ),
                  },
                  { title: t('f.spec'), width: 200, render: (_, r) => r.product.spec },
                  type,
                  required,
                  ...(result.data?.totals.some((x) => x.available !== undefined)
                    ? [
                        { title: t('stock.available'), width: 130, align: 'right' as const, render: (_: unknown, r: BomTotal) => <span className="num">{grouped(r.available ?? '0')}</span> },
                        { title: t('bom.incoming'), width: 130, align: 'right' as const, render: (_: unknown, r: BomTotal) => <span className="num muted">{r.incoming === '0' ? '' : grouped(r.incoming ?? '0')}</span> },
                        {
                          title: t('bom.short'),
                          width: 140,
                          align: 'right' as const,
                          render: (_: unknown, r: BomTotal) => (r.short === '0' ? <span className="muted">{t('bom.enough')}</span> : <span className="code-chip warn num">{grouped(r.short ?? '0')}</span>),
                        },
                      ]
                    : []),
                ]}
              />
            </section>
          </>
        )
      )}
    </>
  );
}
