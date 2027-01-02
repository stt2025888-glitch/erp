import { Table } from 'antd';
import { Link } from 'react-router';
import type { SalesKind } from '@erp/shared';
import type { Row } from '../api';
import { countryName } from '../countries';
import { localName, useI18n } from '../i18n';
import { grouped, Info, ProductMark, TitleCell } from '../ui';
import { OldRate } from './common';

/** 只看不改的单据内容。现在的内容、旧版本和等待审批的变更都用它显示 */
export function SalesView({ kind, doc, ordered }: { kind: SalesKind; doc: Row; ordered?: Record<string, string> }) {
  const { t, locale } = useI18n();
  const money = (v: string) => <span className="num">{`${grouped(v)} ${doc.currencyCode}`}</span>;
  const showCost = doc.lines.some((l: Row) => l.unitCost);
  return (
    <>
      <section className="form-card">
        <h2>{t('sec.basic')}</h2>
        <dl className="infos">
          <Info label={t('f.customer')}>{`${doc.customerCode} ${doc.customerName}`}</Info>
          <Info label={t('f.country')}>{countryName(locale, doc.customerCountry)}</Info>
          <Info label={t('f.date')}>{doc.date}</Info>
          <Info label={t(kind === 'orders' ? 'f.customerPo' : 'f.customerRef')}>{doc.customerRef}</Info>
          <Info label={t('f.contactName')}>{doc.contactName}</Info>
          <Info label={t('f.owner')}>{doc.ownerName}</Info>
          <Info label={t('f.shipTo')} wide>
            {doc.shipTo}
          </Info>
        </dl>
      </section>
      <section className="form-card">
        <h2>{t('sec.trade')}</h2>
        <dl className="infos">
          <Info label={t('f.tradeTerm')}>{doc.tradeTerm}</Info>
          <Info label={t('f.loadingPortId')}>{doc.loadingPort}</Info>
          <Info label={t('f.destinationPortId')}>{doc.destinationPort}</Info>
          <Info label={t('f.paymentTermId')}>{doc.paymentTerm && localName(locale, doc.paymentTerm)}</Info>
          <Info label={t('f.validUntil')}>{doc.validUntil}</Info>
          <Info label={t('f.deliveryDate')}>{doc.deliveryDate}</Info>
          <Info label={t('f.tolerancePercent')}>{doc.tolerancePercent === '0' ? '' : doc.tolerancePercent}</Info>
          <Info label={t('f.bankAccountId')}>{doc.bank && `${doc.bank.code} ${doc.bank.bankName}`}</Info>
          <Info label={t('f.leadTime')}>{doc.leadTime}</Info>
        </dl>
      </section>
      <section className="form-card">
        <h2>{t('sales.lines')}</h2>
        <Table<Row>
          size="small"
          rowKey="id"
          className="read-table"
          pagination={false}
          dataSource={doc.lines}
          scroll={{ x: 'max-content' }}
          columns={[
            { title: '', width: 40, render: (_, __, i) => <span className="muted num">{i + 1}</span> },
            {
              title: t('f.product'),
              render: (_, l) => (
                <TitleCell mark={l.imageId && <ProductMark type="" imageId={l.imageId} />} title={localName(locale, l)} sub={[l.productCode, l.customerItemNo && `${t('f.customerItemNo')} ${l.customerItemNo}`, l.spec, l.remark].filter(Boolean).join(' · ')} />
              ),
            },
            {
              title: t('f.salesQuantity'),
              width: 130,
              align: 'right',
              render: (_, l) => (
                <>
                  <span className="num nowrap">{`${grouped(l.quantity)} ${l.unitCode}`}</span>
                  {l.deliveryDate && <small className="block muted num nowrap">{t('batch.due', { date: l.deliveryDate })}</small>}
                </>
              ),
            },
            ...(ordered
              ? [
                  {
                    title: t('sales.orderedQuantity'),
                    width: 110,
                    align: 'right' as const,
                    render: (_: unknown, l: Row) => <span className="num">{grouped(ordered[l.id] ?? '0')}</span>,
                  },
                ]
              : []),
            { title: t('f.unitPrice'), width: 120, align: 'right', render: (_, l) => <span className="num">{grouped(l.unitPrice)}</span> },
            {
              title: t('f.amount'),
              width: 140,
              align: 'right',
              render: (_, l) => <b className="num">{grouped(l.amount)}</b>,
            },
            ...(showCost
              ? [
                  {
                    title: `${t('f.unitCost')} (${doc.baseCurrencyCode})`,
                    width: 150,
                    align: 'right' as const,
                    render: (_: unknown, l: Row) => <span className="num muted">{l.unitCost ? grouped(l.unitCost) : '–'}</span>,
                  },
                  {
                    title: t('sales.marginPercent'),
                    width: 100,
                    align: 'right' as const,
                    render: (_: unknown, l: Row) => <span className="num">{l.marginPercent === null ? '–' : `${l.marginPercent}%`}</span>,
                  },
                ]
              : []),
          ]}
        />
        <TotalsBox
          rows={[
            ...(doc.goodsAmount !== doc.total ? [[t('sales.goods'), money(doc.goodsAmount)] as const] : []),
            ...(doc.discount !== '0' ? [[t('f.discount'), money(`-${doc.discount}`)] as const] : []),
            ...doc.charges.map((c: Row) => [c.name, money(c.amount)] as const),
          ]}
          total={money(doc.total)}
          note={
            doc.baseTotal !== null && doc.currencyCode !== doc.baseCurrencyCode ? (
              <>
                {`${t('sales.inBase')} ${grouped(doc.baseTotal)} ${doc.baseCurrencyCode} · ${t('sales.rateLine', { rate: doc.rate, date: doc.rateDate })}`}
                {/* 生效后汇率不再变,只在还能改的时候提醒 */}
                {['DRAFT', 'PENDING'].includes(doc.status) && <OldRate rateDate={doc.rateDate} date={doc.date} />}
              </>
            ) : undefined
          }
        />
      </section>
      {(doc.remark || doc.internalNote) && (
        <section className="form-card">
          <h2>{t('sales.notes')}</h2>
          <dl className="infos">
            <Info label={t('f.printRemark')} wide>
              {doc.remark}
            </Info>
            <Info label={t('f.internalNote')} wide>
              {doc.internalNote}
            </Info>
          </dl>
        </section>
      )}
    </>
  );
}

export function TotalsBox({
  rows,
  total,
  note,
}: {
  rows: (readonly [string, React.ReactNode])[];
  total: React.ReactNode;
  note?: React.ReactNode;
}) {
  const { t } = useI18n();
  return (
    <dl className="totals">
      {rows.map(([name, value], i) => (
        <div key={i}>
          <dt>{name}</dt>
          <dd>{value}</dd>
        </div>
      ))}
      <div className="grand">
        <dt>{t('sales.total')}</dt>
        <dd>{total}</dd>
      </div>
      {note && <p className="muted num">{note}</p>}
    </dl>
  );
}

/** 估计利润。后端只给有权限的人返回 margin */
export function MarginLine({ margin, base }: { margin?: Row; base: string }) {
  const { t } = useI18n();
  if (!margin || (margin.profit === null && !margin.missing)) return null;
  const text = margin.missing
    ? t('sales.marginMissing', { n: margin.missing })
    : t('sales.marginLine', { profit: grouped(margin.profit), base, percent: margin.percent ?? '–' });
  return (
    <div className="margin-line num">
      <span className="muted">{t('sales.margin')}</span> <b>{text}</b>
    </div>
  );
}

/** 估算的箱数、体积和重量。一行都算不出来时不显示 */
/** 大概占多大的柜。常见可用体积(立方米)和载重(公斤),只用来提醒,所以可以用 Number */
const CONTAINERS = [
  ['20GP', 28, 21_000],
  ['40GP', 58, 26_000],
  ['40HQ', 68, 26_000],
] as const;
export function container(volume: string, weight: string) {
  const load = ([, v, w]: (typeof CONTAINERS)[number]) => Math.max(Number(volume) / v, Number(weight) / w);
  const fit = CONTAINERS.find((c) => load(c) <= 1) ?? CONTAINERS[2];
  const share = load(fit);
  return { type: fit[0], count: Math.max(1, Math.ceil(share)), percent: Math.max(1, Math.round(share * 100)), small: Number(volume) < 15 && Number(weight) < 10_000 };
}

/** link 是装柜计算的网址 */
export function PackingLine({ packing, lines, link }: { packing?: Row; lines: number; link?: string }) {
  const { t } = useI18n();
  if (!packing || packing.missing === lines) return null;
  const { small, ...box } = container(packing.volume, packing.grossWeight);
  return (
    <div className="related packing num">
      <span className="muted">{t('sales.packing')}</span>
      <b>
        {t('sales.packingLine', {
          cartons: grouped(packing.cartons),
          volume: grouped(packing.volume),
          gross: grouped(packing.grossWeight),
          net: grouped(packing.netWeight),
        })}
      </b>
      {Number(packing.volume) > 0 && <span className="muted">{t(box.count > 1 ? 'sales.containers' : small ? 'sales.lcl' : 'sales.container', box)}</span>}
      {packing.missing > 0 && <span className="muted">{t('sales.packingMissing', { n: packing.missing })}</span>}
      {link && <Link to={link}>{t('container-loading')}</Link>}
    </div>
  );
}
