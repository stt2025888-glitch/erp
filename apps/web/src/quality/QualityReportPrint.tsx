import { useState } from 'react';
import { TranslationOutlined } from '@ant-design/icons';
import { Alert, Button, Checkbox, Form, Input, Modal, Segmented } from 'antd';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useParams } from 'react-router';
import { QUALITY_REPORT_FIELDS, qualityReportSchema, type Locale } from '@erp/shared';
import { api, useCan, type Row } from '../api';
import { FailureAlert, useSubmit } from '../forms';
import { localName, translator, useI18n } from '../i18n';
import { englishDate, PrintFrame } from '../print';
import { SheetHead } from '../sales/common';
import { grouped } from '../ui';

type Field = (typeof QUALITY_REPORT_FIELDS)[number];
const chinese = (s: string) => /[\u4e00-\u9fff]/.test(s);

/** 给客户的处理报告,A4 纸,中文或英文。责任归类、客户原话和跟进记录是内部的,不印 */
export function QualityReportPrint() {
  const { t } = useI18n();
  const can = useCan();
  const { id } = useParams();
  const [lang, setLang] = useState<Locale>('en');
  const [photos, setPhotos] = useState(true);
  const [writing, setWriting] = useState(false);
  const key = ['quality', 'report', id];
  const record = useQuery({ queryKey: key, queryFn: () => api('GET', `/quality/cases/${id}/report`) });
  const row = record.data;
  const canWrite = can('quality.edit') || can('quality.solve');
  const p = translator(lang);
  /** 英文报告优先用写好的英文;原文本来就是英文的直接用 */
  const text = (d: Row, f: Field): string => (lang === 'en' && d.english[f]) || d[f];
  const missing = (d: Row) =>
    lang === 'zh'
      ? []
      : [
          ...(d.seller.nameEn ? [] : [t('sales.missing.seller')]),
          ...(d.seller.addressEn ? [] : [t('sales.missing.address')]),
          ...(d.productCode && !d.productNameEn ? [t('sales.missing.names')] : []),
          ...QUALITY_REPORT_FIELDS.filter((f) => chinese(text(d, f))).map((f) => t(`qreport.${f === 'title' ? 'titleField' : f}`)),
          ...d.outdated.filter((f: Field) => !chinese(text(d, f))).map((f: Field) => t('qreport.check', { name: t(`qreport.${f === 'title' ? 'titleField' : f}`) })),
        ];
  return (
    <PrintFrame
      doc={row}
      error={record.error?.message}
      ready={row && row.status !== 'VOID'}
      name={row && `${row.code} ${p('qreport.title')}`}
      notReady={t('qreport.notPrintable')}
      missing={row && missing(row)}
      missingHow={t('qreport.missingHow')}
      tools={
        row && (
          <>
            <Segmented
              aria-label={t('qreport.language')}
              value={lang}
              onChange={(v) => setLang(v as Locale)}
              options={[
                { value: 'en', label: 'English' },
                { value: 'zh', label: '中文' },
              ]}
            />
            {canWrite && lang === 'en' && (
              <Button icon={<TranslationOutlined />} onClick={() => setWriting(true)}>
                {t('qreport.write')}
              </Button>
            )}
            {row.files.length > 0 && (
              <Checkbox checked={photos} onChange={(e) => setPhotos(e.target.checked)}>
                {t('qreport.photos')}
              </Checkbox>
            )}
          </>
        )
      }
    >
      {(d) => {
        const date = (v: string) => (lang === 'en' ? englishDate(v.slice(0, 10)) : v.slice(0, 10));
        const product = d.productCode && [localName(lang, { nameZh: d.productNameZh, nameEn: d.productNameEn }), d.productCode, d.productSpec].filter(Boolean).join(' · ');
        const facts = [
          [p('qreport.no'), d.code],
          [p('qreport.date'), date(d.date)],
          [p('qreport.order'), d.orderCode],
          [p('qreport.product'), product],
          [p('qreport.batch'), d.batchNo],
          [p('qreport.quantity'), d.quantity && `${grouped(d.quantity)} ${d.unitCode}`],
          [p('qreport.type'), localName(lang, { nameZh: d.defectTypeZh, nameEn: d.defectTypeEn })],
          [p('qreport.closed'), d.closedAt && date(d.closedAt)],
        ].filter(([, v]) => v);
        // 没提交的方案还没定,不印给客户
        const answered = d.status === 'REVIEW' || d.status === 'CLOSED';
        const parts = (answered ? (['description', 'containment', 'rootCause', 'corrective', 'preventive'] as const) : (['description'] as const)).filter((f) => d[f]);
        const wall = (stage: string, title: string) => {
          const files: Row[] = photos ? d.files.filter((f: Row) => f.stage === stage) : [];
          return files.length > 0 && (
            <section>
              <h3>{title}</h3>
              <div className="report-photos">
                {files.map((f) => (
                  <img key={f.id} src={`/api/quality/cases/${d.id}/files/${f.id}`} alt={f.name} />
                ))}
              </div>
            </section>
          );
        };
        const s = d.seller;
        // 抬头默认印英文,中文报告换成中文的
        const seller = lang === 'zh' ? { ...s, nameEn: s.nameZh || s.nameEn, addressEn: s.addressZh || s.addressEn } : s;
        return (
          <article className="sheet quality-report" lang={lang}>
            <SheetHead seller={seller} />
            <h2>{p('qreport.title')}</h2>
            <div className="sheet-two">
              <div>
                <h3>{p('qreport.to')}</h3>
                <b>{d.customerName}</b>
                {d.contactName && <p>{p('qreport.attn', { name: d.contactName })}</p>}
              </div>
              <dl>{facts.map(([name, value]) => [<dt key={name}>{name}</dt>, <dd key={`${name}-v`}>{value}</dd>])}</dl>
            </div>
            <p className="report-title">{text(d, 'title')}</p>
            {parts.map((f, i) => (
              <section key={f} className="report-part">
                <h3>{`${i + 1}. ${p(`qreport.${f}`)}`}</h3>
                <p>{text(d, f)}</p>
              </section>
            ))}
            {!answered && <p className="report-part">{p('qreport.working')}</p>}
            <footer className="sheet-two keep">
              <div />
              <div>{p('qreport.signed')}</div>
            </footer>
            {wall('FEEDBACK', p('qreport.feedbackPhotos'))}
            {answered && wall('SOLUTION', p('qreport.solutionPhotos'))}
            {writing && <EnglishModal row={d} queryKey={key} onClose={() => setWriting(false)} />}
          </article>
        );
      }}
    </PrintFrame>
  );
}

function EnglishModal({ row, queryKey, onClose }: { row: Row; queryKey: unknown[]; onClose: () => void }) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const [form] = Form.useForm();
  const [version] = useState<number>(row.english.version);
  const [outdated] = useState<string[]>(row.outdated);
  const { submit, busy, failure, clearErrors } = useSubmit(form);
  const fields = QUALITY_REPORT_FIELDS.filter((f) => row[f] || row.english[f]);
  const save = async () => {
    const values = { ...Object.fromEntries(QUALITY_REPORT_FIELDS.map((f) => [f, row.english[f]])), ...form.getFieldsValue() };
    const saved = await submit(qualityReportSchema, values, () => api('PATCH', `/quality/cases/${row.id}/report`, { ...values, version }));
    if (!saved) return;
    queryClient.setQueryData(queryKey, saved.result);
    onClose();
  };
  return (
    <Modal open width={920} title={t('qreport.write')} okText={t('act.save')} okButtonProps={{ loading: busy }} mask={{ closable: false }} onOk={() => form.submit()} onCancel={onClose}>
      <p className="muted">{t('qreport.writeText')}</p>
      <FailureAlert code={failure === 'validation' ? null : failure} />
      <Form form={form} layout="vertical" initialValues={row.english} onFinish={() => void save()} onValuesChange={clearErrors}>
        {fields.map((f) => (
          <div className="translate-row" key={f}>
            <div>
              <div className="field-label">{t(`qreport.${f === 'title' ? 'titleField' : f}`)}</div>
              <p>{row[f]}</p>
            </div>
            <div>
              <Form.Item name={f} label={t(`f.english.${f}`)}>
                <Input.TextArea lang="en" autoSize={{ minRows: f === 'title' ? 1 : 3, maxRows: 14 }} />
              </Form.Item>
              {outdated.includes(f) && <Alert type="warning" showIcon title={t('qreport.outdated')} />}
            </div>
          </div>
        ))}
      </Form>
    </Modal>
  );
}
