const env = process.env;

const required = (name: string) => {
  const value = env[name];
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
};

export const config = {
  databaseUrl: required('DATABASE_URL'),
  port: Number(env.PORT ?? 3000),
  /** 设为 127.0.0.1 时只有本机能打开;不设则所有网卡都能访问 */
  host: env.HOST,
  /** 只有用 HTTPS 访问时浏览器才会保存 Secure cookie;内网 HTTP 部署需设为 false */
  cookieSecure: (env.COOKIE_SECURE ?? String(env.NODE_ENV === 'production')) === 'true',
  /** 前端构建产物目录;设置后由后端直接提供页面 */
  webDir: env.WEB_DIR,
  sessionHours: 12,
};
