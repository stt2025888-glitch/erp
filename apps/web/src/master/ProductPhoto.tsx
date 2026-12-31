import { api, newId, type Row } from '../api';
import { useI18n } from '../i18n';
import { ImagePicker } from '../ImagePicker';

/** 产品图片:选一张就换上,报价单和形式发票可以带着打印 */
export function ProductPhoto({ product, editable }: { product: Row; editable: boolean }) {
  const { t } = useI18n();
  if (!product.imageId && !editable) return null;
  const target = { productId: product.id as string, version: product.version as number };
  return (
    <section className="form-card product-photo">
      <ImagePicker
        src={product.imageId && `/api/product-images/${product.imageId}`}
        alt={product.nameZh}
        text={t(product.imageId ? 'photo.used' : 'photo.none')}
        removeText={t('photo.removeTitle')}
        path={(name) => `/product-images?${new URLSearchParams({ ...target, version: String(target.version), id: newId(), name })}`}
        onRemove={editable ? () => api('POST', '/product-images/remove', target) : undefined}
      />
    </section>
  );
}
