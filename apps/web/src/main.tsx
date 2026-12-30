import { StrictMode, useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { App as AntApp, ConfigProvider } from 'antd';
import enUS from 'antd/locale/en_US';
import zhCN from 'antd/locale/zh_CN';
import dayjs from 'dayjs';
import 'dayjs/locale/zh-cn';
import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter } from 'react-router';
import type { Locale } from '@erp/shared';
import { ApiFailure } from './api';
import { LocaleContext, translator } from './i18n';
import { Root } from './shell';
import { theme } from './theme';
import './styles.css';

// 登录过期时重新读取身份,界面随即回到登录页
const onError = (e: unknown) => {
  if (!(e instanceof ApiFailure) || !queryClient.getQueryData(['me'])) return;
  if (e.status === 401) void queryClient.resetQueries();
  // 权限刚被调整:重新读取,菜单和按钮随即更新
  if (e.error.code === 'forbidden') void queryClient.invalidateQueries({ queryKey: ['me'] });
};
const queryClient: QueryClient = new QueryClient({
  queryCache: new QueryCache({ onError }),
  mutationCache: new MutationCache({ onError }),
  defaultOptions: {
    queries: {
      retry: (count, e) => count < 2 && e instanceof ApiFailure && (e.status === 0 || e.status >= 500),
    },
  },
});

function LocaleProvider({ children }: { children: React.ReactNode }) {
  const [locale, setLocale] = useState<Locale>(() => (localStorage.getItem('locale') === 'en' ? 'en' : 'zh'));
  useEffect(() => {
    localStorage.setItem('locale', locale);
    document.documentElement.lang = locale === 'zh' ? 'zh-CN' : 'en';
    dayjs.locale(locale === 'zh' ? 'zh-cn' : 'en');
  }, [locale]);
  const value = useMemo(() => ({ locale, t: translator(locale), setLocale }), [locale]);
  return (
    <LocaleContext value={value}>
      <ConfigProvider locale={locale === 'zh' ? zhCN : enUS} theme={theme} button={{ autoInsertSpace: false }}>
        <AntApp>{children}</AntApp>
      </ConfigProvider>
    </LocaleContext>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <LocaleProvider>
        <BrowserRouter>
          <Root />
        </BrowserRouter>
      </LocaleProvider>
    </QueryClientProvider>
  </StrictMode>,
);
