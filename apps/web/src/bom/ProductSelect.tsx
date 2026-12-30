import type { BomProduct } from '@erp/shared';
import { localName, useI18n } from '../i18n';
import { RemoteSelect, type RemoteSelectProps } from '../RemoteSelect';

export function ProductSelect({
  makeable,
  url = '/boms/options/products',
  ...props
}: RemoteSelectProps<BomProduct> & {
  /** 只列能建 BOM 的 */
  makeable?: boolean;
  /** 各模块有自己的产品选项接口,权限不同 */
  url?: string;
}) {
  const { locale } = useI18n();
  return (
    <RemoteSelect
      {...props}
      url={url}
      params={makeable ? { makeable: 'true' } : undefined}
      label={(p) => [p.code, localName(locale, p), p.spec]}
    />
  );
}
