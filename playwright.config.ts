import { defineConfig } from '@playwright/test';

const port = 3199;
export const E2E_DATABASE = 'erp_e2e';
const admin = process.env.TEST_DATABASE_URL ?? 'postgresql://erp:erp@localhost:5432/postgres';
const url = new URL(admin);
url.pathname = `/${E2E_DATABASE}`;

export default defineConfig({
  testDir: 'e2e',
  timeout: 60_000,
  workers: 1,
  reporter: 'list',
  use: {
    baseURL: `http://localhost:${port}`,
    locale: 'zh-CN',
    timezoneId: 'Asia/Bangkok',
    viewport: { width: 1366, height: 820 },
    actionTimeout: 8_000,
    trace: 'retain-on-failure',
    launchOptions: { executablePath: process.env.CHROME_PATH || undefined },
  },
  // phase1 要看到“首次设置”,必须排在所有会自动设置的文件前面
  projects: [
    { name: 'setup', testMatch: 'phase1.spec.ts' },
    { name: 'modules', testIgnore: 'phase1.spec.ts' },
  ],
  // 每次都从空数据库开始,用构建好的正式版本测试
  webServer: {
    command: 'tsx e2e/prepare-db.ts && npm run db:migrate && npm start',
    url: `http://localhost:${port}/api/health`,
    reuseExistingServer: false,
    env: {
      ADMIN_URL: admin,
      E2E_DATABASE,
      DATABASE_URL: url.toString(),
      PORT: String(port),
      WEB_DIR: new URL('apps/web/dist', import.meta.url).pathname,
    },
  },
});
