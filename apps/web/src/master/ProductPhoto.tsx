import { useState } from 'react';
import { CameraOutlined } from '@ant-design/icons';
import { App, Button, Image, Popconfirm } from 'antd';
import { PRODUCT_IMAGE_MAX, PRODUCT_IMAGE_TYPES } from '@erp/shared';
import { api, newId, upload, type Row } from '../api';
import { useAction } from '../forms';
import { errorText, useI18n } from '../i18n';
import { shrink } from '../images';

/** 产品图片:选一张就换上,报价单和形式发票可以带着打印 */
export function ProductPhoto({ product, editable }: { product: Row; editable: boolean }) {
  const { t } = useI18n();
  const { message } = App.useApp();
  const act = useAction();
  const [busy, setBusy] = useState(false);
  if (!product.imageId && !editable) return null;

  const pick = async (file: File | undefined) => {
    if (!file) return;
    if (!(PRODUCT_IMAGE_TYPES as readonly string[]).includes(file.type)) return void message.error(errorText(t, 'fileType'));
    setBusy(true);
    try {
      const blob = await shrink(file, 900, 150_000);
      if (blob.size > PRODUCT_IMAGE_MAX) return void message.error(errorText(t, 'tooLarge'));
      const query = new URLSearchParams({ id: newId(), productId: product.id, version: String(product.version), name: file.name });
      await act(() => upload(`/product-images?${query}`, blob));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="form-card product-photo">
      {product.imageId ? (
        <Image src={`/api/product-images/${product.imageId}`} alt={product.nameZh} width={120} height={120} />
      ) : (
        <span className="no-photo" aria-hidden>
          <CameraOutlined />
        </span>
      )}
      <div>
        <p className="muted">{t(product.imageId ? 'photo.used' : 'photo.none')}</p>
        {editable && (
          <span className="tags">
            <label className={`photo-pick${busy ? ' busy' : ''}`}>
              {t(product.imageId ? 'photo.replace' : 'photo.add')}
              <input
                type="file"
                disabled={busy}
                accept={PRODUCT_IMAGE_TYPES.join(',')}
                onChange={(e) => {
                  void pick(e.target.files?.[0]);
                  e.target.value = '';
                }}
              />
            </label>
            {product.imageId && (
              <Popconfirm
                title={t('photo.removeTitle')}
                okText={t('act.remove')}
                onConfirm={() => act(() => api('POST', '/product-images/remove', { productId: product.id, version: product.version }))}
              >
                <Button type="link" danger>
                  {t('act.remove')}
                </Button>
              </Popconfirm>
            )}
          </span>
        )}
      </div>
    </section>
  );
}
