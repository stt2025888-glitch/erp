import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { api, type Row } from '../api';
import { localName, useI18n } from '../i18n';
import { SeverityTag } from './common';

export const useLessons = (productId?: string) =>
  useQuery({ queryKey: ['quality', 'lessons', productId], queryFn: () => api<Row[]>('GET', `/quality/products/${productId}/lessons`), enabled: Boolean(productId) });

/** 这个产品以前出过的质量问题和怎么预防,给开生产单和验货的人看。没有就不占地方 */
export function Lessons({ productId }: { productId?: string }) {
  const { t, locale } = useI18n();
  const { data } = useLessons(productId);
  if (!data?.length) return null;
  return (
    <section className="form-card lessons">
      <h2>{t('lesson.title')}</h2>
      <ul>
        {data.map((l) => {
          const name = localName(locale, { nameZh: l.defectTypeZh, nameEn: l.defectTypeEn });
          return (
            <li key={l.defectTypeZh}>
              <div className="case-trace-head">
                <span>
                  {l.caseId ? <Link to={`/quality-cases?open=${l.caseId}`}>{name}</Link> : <b>{name}</b>}
                  {l.serious && <SeverityTag severity="CRITICAL" />}
                </span>
                <small className="muted">{[t('lesson.count', { n: l.count, date: l.date }), l.open > 0 && t('lesson.open', { n: l.open })].filter(Boolean).join(' · ')}</small>
              </div>
              {l.rootCause ? (
                (['rootCause', 'preventive', 'corrective'] as const)
                  // 有预防措施就不用再列解决方案
                  .filter((f) => l[f] && !(f === 'corrective' && l.preventive))
                  .map((f) => (
                    <p key={f}>
                      <b>{t(`qreport.${f}`)}</b>
                      {l[f]}
                    </p>
                  ))
              ) : (
                <p className="muted">{t('lesson.working')}</p>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
