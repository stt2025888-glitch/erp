import { DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import { Button, Checkbox, Col, DatePicker, Form, Input, InputNumber, Row as GridRow, Select } from 'antd';
import dayjs from 'dayjs';
import { newId, useCan, useLookups, useMe, type Option, type Row } from '../api';
import { countryName, countryOptions } from '../countries';
import { localName, useI18n, type Key } from '../i18n';
import { grouped, Info } from '../ui';
import type { Field, Source } from './pages';

const NO_OPTIONS: Option[] = [];

/** 下拉选单。已停用的只在目前就选着它时显示,不能新选 */
export function SourceSelect({
  source,
  includeInactive,
  value,
  ...props
}: {
  source: Source;
  includeInactive?: boolean;
  value?: string | null;
  onChange?: (value: string | null) => void;
  allowClear?: boolean;
  disabled?: boolean;
  placeholder?: string;
  style?: React.CSSProperties;
  id?: string;
  'aria-label'?: string;
}) {
  const { t, locale } = useI18n();
  const lookups = useLookups();
  const me = useMe().data;

  let options: { value: string; label: string; search?: string }[];
  if (source === 'countries') options = countryOptions(locale);
  else if ('enum' in source) {
    options = source.enum.map((v) => ({ value: v, label: source.prefix ? t(`${source.prefix}.${v}` as Key) : v }));
  } else {
    options = (lookups.data?.[source.lookup] ?? NO_OPTIONS)
      .filter((o) => o[source.by] === value || ((includeInactive || o.active) && (!source.filter || (me && source.filter(o, me)))))
      .map((o) => {
        const name = o.name ?? localName(locale, o);
        return {
          value: o[source.by],
          label: `${o.code ? `${o.code} ` : ''}${name}${o.active ? '' : ` (${t('ui.inactive')})`}`,
          search: `${o.code ?? ''} ${o.name ?? ''} ${o.nameZh ?? ''} ${o.nameEn ?? ''}`,
        };
      });
  }
  return (
    <Select
      placeholder={t('ui.select')}
      {...props}
      value={value ?? undefined}
      onChange={(v?: string) => props.onChange?.(v ?? null)}
      options={options.map((o) => ({ ...o, search: o.search ?? o.label }))}
      showSearch={{ optionFilterProp: 'search' }}
      popupMatchSelectWidth={false}
    />
  );
}

/** Form.Item 会把 id、value、onChange 传进来,必须原样交给真正的输入框 */
function Control({ field, ...props }: { field: Field; id?: string; placeholder?: string }) {
  switch (field.kind) {
    case 'area':
      return <Input.TextArea {...props} autoSize={{ minRows: 2, maxRows: 6 }} />;
    case 'decimal':
      return <InputNumber {...props} stringMode controls={false} style={{ width: '100%' }} />;
    case 'int':
      return <InputNumber {...props} style={{ width: '100%' }} />;
    case 'date':
      return <DatePicker {...props} style={{ width: '100%' }} />;
    case 'select':
      return <SourceSelect {...props} source={field.source!} allowClear={!field.required} />;
    default:
      return <Input {...props} />;
  }
}

function FieldItem({ field, creating, prefix }: { field: Field; creating: boolean; prefix?: number }) {
  const { t } = useI18n();
  const can = useCan();
  const base = useMe().data?.company.baseCurrencyCode ?? '';
  const readOnly = Boolean((field.createOnly && !creating) || (field.permission && !field.permission.some(can)));
  const label = t(field.label ?? (`f.${field.name}` as Key));
  const name = prefix === undefined ? field.name : [prefix, field.name];
  // “留空自动编号”写在格子里;其他说明写在格子下面
  const placeholder = field.hint === 'ui.autoCode' && creating ? t('ui.autoCode') : undefined;
  const extra = field.hint && field.hint !== 'ui.autoCode' ? t(field.hint, { base }) : undefined;
  // undefined 会继承表单自己的禁用状态(没有编辑权限时整张表单只读)
  const disabled = readOnly || undefined;

  if (field.kind === 'check') {
    return (
      <Col xs={24} md={field.span ?? 12}>
        <Form.Item name={name} valuePropName="checked" extra={extra}>
          <Checkbox disabled={disabled}>{label}</Checkbox>
        </Form.Item>
      </Col>
    );
  }
  const date = field.kind === 'date';
  return (
    <Col xs={24} md={field.span ?? 12}>
      <Form.Item
        name={name}
        label={label}
        required={field.required}
        extra={extra}
        getValueProps={date ? (v?: string) => ({ value: v ? dayjs(v) : undefined }) : undefined}
        normalize={date ? (v: dayjs.Dayjs | null) => v?.format('YYYY-MM-DD') ?? null : undefined}
      >
        {readOnly ? <ReadOnly field={field} /> : <Control field={field} {...(placeholder && { placeholder })} />}
      </Form.Item>
    </Col>
  );
}

/** 单个格子只读:仍参与表单的值,只是不能编辑 */
function ReadOnly({ field, value, id }: { field: Field; value?: string | null; id?: string }) {
  if (field.kind === 'select') return <SourceSelect id={id} source={field.source!} value={value} disabled />;
  return <Input id={id} value={value ?? ''} disabled />;
}

export function Fields({ fields, creating, editable }: { fields: Field[]; creating: boolean; editable: boolean }) {
  const { t } = useI18n();
  return (
    <GridRow gutter={16}>
      {fields.map((field) =>
        field.kind === 'list' ? (
          <Col span={24} key={field.name}>
            <Form.List name={field.name}>
              {(rows, { add, remove }) => (
                <>
                  {rows.map((row) => (
                    <div className="form-list-row" key={row.key}>
                      {/* 每一行的内部编号要登记在表单里,提交时才会带上 */}
                      <Form.Item name={[row.name, 'id']} hidden noStyle>
                        <Input />
                      </Form.Item>
                      <GridRow gutter={12}>
                        {field.rows!.map((f) => (
                          <FieldItem key={f.name} field={f} creating={creating} prefix={row.name} />
                        ))}
                      </GridRow>
                      {editable && (
                        <Button
                          type="text"
                          icon={<DeleteOutlined />}
                          aria-label={t('act.remove')}
                          title={t('act.remove')}
                          onClick={() => remove(row.name)}
                        />
                      )}
                    </div>
                  ))}
                  {editable ? (
                    <Button icon={<PlusOutlined />} onClick={() => add({ id: newId() })} style={{ marginBottom: 8 }}>
                      {t('act.add')}
                    </Button>
                  ) : (
                    rows.length === 0 && <span className="muted">{t('ui.none')}</span>
                  )}
                </>
              )}
            </Form.List>
          </Col>
        ) : (
          <FieldItem key={field.name} field={field} creating={creating} />
        ),
      )}
    </GridRow>
  );
}

const isEmpty = (field: Field, value: unknown) =>
  field.kind === 'list' ? !(value as Row[] | undefined)?.length : value === null || value === undefined || value === '';

/** 只看不改时的内容:下拉选单显示名称,金额加千分位 */
function Value({ field, value }: { field: Field; value: unknown }) {
  const { t, locale } = useI18n();
  const lookups = useLookups().data;
  if (field.kind === 'check') return t(value ? 'ui.yes' : 'ui.no');
  if (field.kind === 'decimal') return <span className="num">{grouped(String(value))}</span>;
  const { source } = field;
  if (!source) return String(value);
  if (source === 'countries') return countryName(locale, String(value));
  if ('enum' in source) return source.prefix ? t(`${source.prefix}.${value}` as Key) : String(value);
  const option = lookups?.[source.lookup].find((o) => o[source.by] === value);
  if (!option) return source.by === 'code' ? String(value) : '…';
  const name = option.name ?? localName(locale, option);
  return source.by === 'code' ? `${option.code} ${name}` : name;
}

function Infos({ fields, row }: { fields: Field[]; row: Row }) {
  const { t } = useI18n();
  return (
    <dl className="infos">
      {fields
        .filter((f) => !isEmpty(f, row[f.name]))
        .map((f) => (
          <Info key={f.name} label={t(f.label ?? (`f.${f.name}` as Key))} wide={f.span === 24}>
            <Value field={f} value={row[f.name]} />
          </Info>
        ))}
    </dl>
  );
}

/** 资料卡:只列有内容的格子,整段都空就不显示 */
export function RecordView({ sections, row }: { sections: { title: Key; fields: Field[] }[]; row: Row }) {
  const { t } = useI18n();
  return sections
    .filter((s) => s.fields.some((f) => !isEmpty(f, row[f.name])))
    .map((s) => (
      <section key={s.title} className="form-card">
        <h2>{t(s.title)}</h2>
        {s.fields.map(
          (f) =>
            f.kind === 'list' &&
            (row[f.name] as Row[]).map((item) => (
              <div className="info-row" key={item.id}>
                <Infos fields={f.rows!} row={item} />
              </div>
            )),
        )}
        {s.fields.some((f) => f.kind !== 'list') && <Infos fields={s.fields.filter((f) => f.kind !== 'list')} row={row} />}
      </section>
    ));
}
