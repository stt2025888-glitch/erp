import { Segmented, Tag } from 'antd';
import { Link, useSearchParams } from 'react-router';
import { useCan } from '../api';
import { localName, useI18n, type Key } from '../i18n';
import { ListPage } from '../ListPage';
import { ProductMark, TitleCell } from '../ui';

const KINDS = [
  ['products', 'product.view'],
  ['customers', 'customer.view'],
  ['suppliers', 'supplier.view'],
] as const;

/** 资料检查:做单据要用却还没填的项目。用过的排前面,点开就能补 */
export function GapsPage() {
  const { t, locale } = useI18n();
  const can = useCan();
  const [params] = useSearchParams();
  const kinds = KINDS.filter(([, p]) => can(p)).map(([k]) => k);
  const kind = kinds.find((k) => k === params.get('kind')) ?? kinds[0]!;
  return (
    <ListPage
      key={kind}
      title={t('data-check')}
      name={t('data-check')}
      url={`/master-gaps/${kind}`}
      search={t('gap.search')}
      emptyTitle={t('gap.none')}
      emptyText={t('gap.noneText')}
      filters={({ change }) => (
        <Segmented value={kind} onChange={(v) => change({ kind: v, missing: null, q: null })} options={kinds.map((k) => ({ value: k as string, label: t(k) }))} />
      )}
      summary={(data) => (
        <span className="tags">
          {data.counts.map((c: { name: string; count: number }) => (
            <Link key={c.name} to={`?${new URLSearchParams({ kind, ...(params.get('missing') !== c.name && { missing: c.name }) })}`}>
              <Tag color={params.get('missing') === c.name ? 'blue' : undefined}>{`${t(`gap.${c.name}` as Key)} ${c.count}`}</Tag>
            </Link>
          ))}
        </span>
      )}
      columns={() => [
        {
          title: t(kind),
          render: (_, r) => (
            <Link to={`/${kind}?open=${r.id}`}>
              <TitleCell title={localName(locale, r)} sub={r.code} mark={kind === 'products' ? <ProductMark type={r.type} imageId={r.imageId} /> : true} />
            </Link>
          ),
        },
        { title: t('gap.used'), render: (_, r) => (r.used ? t('ui.yes') : <span className="muted">{t('ui.no')}</span>) },
        {
          title: t('gap.missing'),
          render: (_, r) => (
            <span className="tags">
              {r.missing.map((m: string) => (
                <Tag key={m} color="warning">
                  {t(`gap.${m}` as Key)}
                </Tag>
              ))}
            </span>
          ),
        },
      ]}
    />
  );
}
