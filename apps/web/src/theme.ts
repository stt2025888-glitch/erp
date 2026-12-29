import type { ThemeConfig } from 'antd';

export const NAVY = '#0c2c4e';

export const theme: ThemeConfig = {
  token: {
    colorPrimary: '#1c5d99',
    colorInfo: '#1c5d99',
    colorSuccess: '#2e7d5b',
    colorSuccessBg: '#e7f4ed',
    colorSuccessBorder: '#b5dac7',
    colorWarning: '#c77d14',
    colorError: '#c0392f',
    colorTextBase: '#1b2838',
    colorBgLayout: '#f2f5f8',
    colorBorderSecondary: '#e3e9ef',
    borderRadius: 4,
    fontSize: 14,
    fontFamily:
      '"Segoe UI", -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", "Noto Sans SC", "Helvetica Neue", Arial, sans-serif',
  },
  components: {
    Layout: { siderBg: NAVY, triggerBg: NAVY, headerBg: '#ffffff', headerHeight: 52, headerPadding: '0 20px' },
    Menu: {
      darkItemBg: NAVY,
      darkSubMenuItemBg: NAVY,
      darkItemColor: '#c3d1df',
      darkItemSelectedBg: '#1c5d99',
      darkGroupTitleColor: '#7f98b0',
      itemHeight: 36,
    },
    Table: { headerBg: '#eaf0f6', headerColor: '#33475b', headerSplitColor: 'transparent', rowHoverBg: '#f5f9fc' },
    Form: { itemMarginBottom: 22, verticalLabelPadding: '0 0 4px' },
  },
};
