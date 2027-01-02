import type { ThemeConfig } from 'antd';

/** 全站配色。styles.css 里的 CSS 变量和这里一一对应,改颜色时两边一起改 */
export const COLORS = {
  ink: '#16263a', // 正文
  soft: '#66788c', // 次要文字
  line: '#e6ebf1',
  canvas: '#f3f6fa',
  navy: '#0b2440',
  blue: '#1a5fb4',
  brass: '#d29a3a', // 只用来强调:当前模块、待办
  green: '#1f8a5b',
  red: '#c8372d',
};

export const theme: ThemeConfig = {
  token: {
    colorPrimary: COLORS.blue,
    colorInfo: COLORS.blue,
    colorLink: COLORS.blue,
    colorSuccess: COLORS.green,
    colorSuccessBg: '#eef8f2',
    colorSuccessBorder: '#b7dfca',
    colorWarning: COLORS.brass,
    colorError: COLORS.red,
    colorTextBase: COLORS.ink,
    colorTextSecondary: COLORS.soft,
    colorTextPlaceholder: '#a3b0be',
    colorBgLayout: COLORS.canvas,
    colorBorder: '#d5dde6',
    colorBorderSecondary: COLORS.line,
    borderRadius: 8,
    borderRadiusLG: 12,
    borderRadiusSM: 6,
    controlHeight: 36,
    fontSize: 14,
    fontFamily:
      '"Segoe UI Variable Text", "Segoe UI", -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei UI", "Microsoft YaHei", "Noto Sans SC", sans-serif',
    colorBgMask: 'rgba(11, 36, 64, 0.38)',
    boxShadowSecondary: '0 12px 32px rgba(11, 36, 64, 0.14), 0 2px 6px rgba(11, 36, 64, 0.06)',
  },
  components: {
    Button: { primaryShadow: 'none', defaultShadow: 'none', dangerShadow: 'none', fontWeight: 500, paddingInline: 16 },
    Table: {
      headerBg: '#ffffff',
      headerColor: COLORS.soft,
      headerSplitColor: 'transparent',
      borderColor: '#edf1f6',
      rowHoverBg: '#f6f9fd',
      rowSelectedBg: '#eef4fc',
      rowSelectedHoverBg: '#e6effa',
      cellPaddingBlock: 10,
      cellPaddingInline: 16,
      cellPaddingBlockSM: 9,
      cellPaddingInlineSM: 12,
    },
    Form: { itemMarginBottom: 20, verticalLabelPadding: '0 0 6px', labelColor: '#46586c' },
    Segmented: { trackBg: '#eef2f7', trackPadding: 3 },
    Tabs: { titleFontSize: 14, horizontalMargin: '0 0 16px' },
    Drawer: { paddingLG: 24 },
  },
};
