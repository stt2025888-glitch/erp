import { useState } from 'react';
import { Alert, App, Button, type FormInstance } from 'antd';
import { useQueryClient } from '@tanstack/react-query';
import { ApiFailure, type Row } from './api';
import { errorText, useI18n } from './i18n';

export const namePath = (path: string) => path.split('.').map((p) => (/^\d+$/.test(p) ? Number(p) : p));

interface Schema {
  safeParse(input: unknown): {
    success: boolean;
    error?: { issues: { path: PropertyKey[]; message: string }[] };
  };
}

/**
 * 所有表单共用的提交流程:先用共用规则检查,再发给服务器,
 * 两边的字段错误都标在对应的格子上,其他错误显示在表单上方。
 */
export function useSubmit(form: FormInstance) {
  const { t } = useI18n();
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const showFields = (fields: { path: string; code: string }[]) => {
    form.setFields(fields.map((f) => ({ name: namePath(f.path), errors: [errorText(t, f.code)] })) as never);
    const first = fields[0];
    if (first) form.scrollToField(namePath(first.path), { block: 'center' });
    // 出错的字段不在表单上时,直接在上方写明原因,不能让人找不到标红的地方
    const shown = new Set(form.getFieldsError().map((f) => f.name.join('.')));
    setFailure(fields.find((f) => !shown.has(f.path))?.code ?? 'validation');
  };

  async function submit<R>(schema: Schema | null, values: Row, send: () => Promise<R>, saved = true) {
    if (busy) return undefined;
    setFailure(null);
    form.setFields(form.getFieldsError().map(({ name }) => ({ name, errors: [] })) as never);
    const checked = schema?.safeParse(values);
    if (checked && !checked.success) {
      showFields(checked.error!.issues.map((i) => ({ path: i.path.join('.'), code: i.message })));
      return undefined;
    }
    setBusy(true);
    try {
      const result = await send();
      if (saved) void message.success({ key: 'saved', content: t('ui.saved') });
      await queryClient.invalidateQueries();
      return { result };
    } catch (e) {
      if (!(e instanceof ApiFailure)) throw e;
      if (e.error.fields?.length) showFields(e.error.fields);
      else setFailure(e.error.code);
      if (['unauthenticated', 'forbidden'].includes(e.error.code)) await queryClient.invalidateQueries({ queryKey: ['me'] });
      return undefined;
    } finally {
      setBusy(false);
    }
  }

  /** 改过的格子不再标红。放在表单的 onValuesChange 里 */
  const clearErrors = (changed: Row) => {
    const touched = (path: (string | number)[]) => path.reduce<unknown>((v, key) => (v as Row | undefined)?.[key], changed) !== undefined;
    const fixed = form.getFieldsError().filter((f) => f.errors.length > 0 && touched(f.name as (string | number)[]));
    if (fixed.length) form.setFields(fixed.map(({ name }) => ({ name, errors: [] })) as never);
  };

  return { submit, busy, failure, clearErrors, clearFailure: () => setFailure(null) };
}

export function FailureAlert({ code, onReload }: { code: string | null; onReload?: () => void }) {
  const { t } = useI18n();
  if (!code) return null;
  return (
    <Alert
      type={code === 'validation' ? 'warning' : 'error'}
      showIcon
      style={{ marginBottom: 16 }}
      title={errorText(t, code)}
      action={
        code === 'conflict' && onReload ? (
          <Button size="small" onClick={onReload}>
            {t('act.refresh')}
          </Button>
        ) : undefined
      }
    />
  );
}

/** 不在表单里的操作(停用、启用等)出错时弹出提示 */
export function useAction() {
  const { t } = useI18n();
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  return async (run: () => Promise<unknown>) => {
    try {
      await run();
      void message.success({ key: 'saved', content: t('ui.saved') });
      return true;
    } catch (e) {
      if (!(e instanceof ApiFailure)) throw e;
      void message.error(errorText(t, e.error.fields?.[0]?.code ?? e.error.code));
      return false;
    } finally {
      await queryClient.invalidateQueries();
    }
  };
}

/** 复制一段文字 */
export function useCopy() {
  const { t } = useI18n();
  const { message } = App.useApp();
  return async (text: string) => {
    try {
      // 没有 HTTPS 的内网地址上 navigator.clipboard 不存在
      await navigator.clipboard.writeText(text);
      void message.success(t('quality.copied'));
    } catch {
      void message.info(t('quality.copyFailed'));
    }
  };
}
