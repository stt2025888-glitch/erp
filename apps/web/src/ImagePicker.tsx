import { useState } from 'react';
import { CameraOutlined } from '@ant-design/icons';
import { App, Button, Image, Popconfirm } from 'antd';
import { PRODUCT_IMAGE_MAX, PRODUCT_IMAGE_TYPES } from '@erp/shared';
import { upload } from './api';
import { useAction } from './forms';
import { errorText, useI18n } from './i18n';
import { shrink } from './images';

/** 一张可以更换和移除的图片:产品图片、公司标志和印章。不传 onRemove 就是只看 */
export function ImagePicker({
  src,
  alt,
  text,
  removeText,
  keepTransparent,
  path,
  onRemove,
}: {
  src: string | null;
  alt: string;
  text: string;
  removeText: string;
  /** 印章的透明底色要留着,所以不缩小,太大就请使用者自己缩 */
  keepTransparent?: boolean;
  /** 上传到哪里 */
  path: (fileName: string) => string;
  onRemove?: () => Promise<unknown>;
}) {
  const { t } = useI18n();
  const { message } = App.useApp();
  const act = useAction();
  const [busy, setBusy] = useState(false);

  const pick = async (file: File | undefined) => {
    if (!file) return;
    if (!(PRODUCT_IMAGE_TYPES as readonly string[]).includes(file.type)) return void message.error(errorText(t, 'fileType'));
    setBusy(true);
    try {
      const blob = keepTransparent ? file : await shrink(file, 900, 150_000);
      if (blob.size > PRODUCT_IMAGE_MAX) return void message.error(errorText(t, 'tooLarge'));
      await act(() => upload(path(file.name), blob));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="one-photo">
      {src ? (
        <Image src={src} alt={alt} width={120} height={120} />
      ) : (
        <span className="no-photo" aria-hidden>
          <CameraOutlined />
        </span>
      )}
      <div>
        <p className="muted">{text}</p>
        {onRemove && (
          <span className="tags">
            <label className={`photo-pick${busy ? ' busy' : ''}`}>
              {t(src ? 'photo.replace' : 'photo.add')}
              <input
                type="file"
                disabled={busy}
                aria-label={alt}
                accept={PRODUCT_IMAGE_TYPES.join(',')}
                onChange={(e) => {
                  void pick(e.target.files?.[0]);
                  e.target.value = '';
                }}
              />
            </label>
            {src && (
              <Popconfirm title={removeText} okText={t('act.remove')} onConfirm={() => act(onRemove)}>
                <Button type="link" danger>
                  {t('act.remove')}
                </Button>
              </Popconfirm>
            )}
          </span>
        )}
      </div>
    </div>
  );
}
