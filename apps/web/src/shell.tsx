import { useEffect, useMemo, useState } from 'react';
import {
  AccountBookOutlined,
  ApartmentOutlined,
  AppstoreOutlined,
  FileTextOutlined,
  GlobalOutlined,
  HomeOutlined,
  SafetyCertificateOutlined,
  SendOutlined,
  SettingOutlined,
  ShoppingCartOutlined,
  TeamOutlined,
  ToolOutlined,
} from '@ant-design/icons';
import { Button, Dropdown, Result, Spin } from 'antd';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, Route, Routes, useLocation, useNavigate } from 'react-router';
import { can, CASH_PERMISSIONS, RESOURCE_KEYS, RESOURCES, type Permission } from '@erp/shared';
import { api, ApiFailure, useMe, type Row } from './api';
import { errorText, localName, useI18n, type Key } from './i18n';
import { ExpensesPage } from './finance/ExpensesPage';
import { BankEntriesPage, BankPage } from './finance/BankPage';
import { CashPage } from './finance/CashPage';
import { ReconcilePage } from './finance/ReconcilePage';
import { OVERVIEW_PERMISSIONS, OverviewPage } from './finance/OverviewPage';
import { AgingPage } from './finance/AgingPage';
import { PlanPage } from './finance/PlanPage';
import { PayablesPage } from './finance/PayablesPage';
import { PaymentsPage } from './finance/PaymentsPage';
import { ProfitPage } from './finance/ProfitPage';
import { ProductionPage } from './production/ProductionPage';
import { ProductionPrint } from './production/ProductionPrint';
import { BoardPage } from './production/BoardPage';
import { SchedulePage } from './production/SchedulePage';
import { TracePage } from './production/TracePage';
import { BookingsPage } from './customs/BookingsPage';
import { CreditsPage } from './customs/CreditsPage';
import { LoadingPage } from './customs/LoadingPage';
import { SailingsPage } from './customs/SailingsPage';
import { BookingPrint, DeclarationPrint, FilingPrint } from './customs/CustomsPrint';
import { DeclarationsPage } from './customs/DeclarationsPage';
import { DocumentsPage as TradeDocumentsPage } from './customs/Documents';
import { RefundClaimsPage } from './customs/RefundClaimsPage';
import { CustomsStatsPage } from './customs/CustomsStatsPage';
import { RefundTrackingPage } from './customs/RefundTrackingPage';
import { MissingInvoicesPage, TaxInvoicesPage } from './customs/TaxInvoicesPage';
import { WorkPage } from './production/WorkPage';
import { BomPage } from './bom/BomPage';
import { FollowUpsPage } from './master/FollowUpsPage';
import { MasterPage } from './master/MasterPage';
import { ChangePassword, Login, Setup } from './pages/gate';
import { AuditPage } from './pages/AuditPage';
import { CompanyPage } from './pages/CompanyPage';
import { HomePage } from './pages/HomePage';
import { RolesPage } from './pages/RolesPage';
import { UsersPage } from './pages/UsersPage';
import { QualityReportPrint } from './quality/QualityReportPrint';
import { QualityPage } from './quality/QualityPage';
import { StatsPage } from './quality/StatsPage';
import { NeedsPage } from './purchase/NeedsPage';
import { PriceRequestsPage } from './purchase/PriceRequestsPage';
import { PurchasePage } from './purchase/PurchasePage';
import { PurchasePrint } from './purchase/PurchasePrint';
import { RequestPrint } from './purchase/RequestPrint';
import { ReceivingPage } from './purchase/ReceivingPage';
import { CostsPage } from './sales/CostsPage';
import { ReceivablesPage } from './sales/ReceivablesPage';
import { SalesPage } from './sales/SalesPage';
import { InquiriesPage } from './sales/InquiriesPage';
import { GapsPage } from './master/GapsPage';
import { WeekPage } from './sales/WeekPage';
import { SalesComparePage } from './sales/SalesComparePage';
import { CommissionPage } from './sales/CommissionPage';
import { TrackingPage } from './sales/TrackingPage';
import { SampleStockPage } from './sales/SampleStockPage';
import { SamplesPage } from './sales/SamplesPage';
import { TargetsPage } from './sales/TargetsPage';
import { SalesStatsPage } from './sales/SalesStatsPage';
import { SalesPrint } from './sales/SalesPrint';
import { CreditNotePrint } from './returns/CreditNotePrint';
import { ReturnPage } from './returns/ReturnPage';
import { ReturnReceivingPage } from './returns/ReturnReceivingPage';
import { DeliveryPage } from './shipping/DeliveryPage';
import { ShipmentPage } from './shipping/ShipmentPage';
import { ShipmentPrint } from './shipping/ShipmentPrint';
import { DocumentsPage } from './stock/DocumentsPage';
import { LabelsPage } from './stock/LabelsPage';
import { StockAgingPage } from './stock/StockAgingPage';
import { StockReportPage } from './stock/StockReportPage';
import { StockDocumentPrint } from './stock/StockDocumentPrint';
import { StockPage } from './stock/StockPage';
import { IncomePage } from './finance/IncomePage';
import { MonthCheckPage } from './finance/MonthCheckPage';
import { SupplierPerformancePage } from './purchase/SupplierPerformancePage';
import { ExpenseClaimPrint } from './finance/ExpenseClaimPrint';
import { ExpenseClaimsPage } from './finance/ExpenseClaimsPage';
import { PaymentRequestPrint } from './finance/PaymentRequestPrint';
import { PaymentRequestsPage } from './finance/PaymentRequestsPage';
import { PieceRatesPage } from './production/PieceRatesPage';
import { WagePrint } from './production/WagePrint';
import { WagesPage } from './production/WagesPage';
import { InspectionPrint } from './inspection/InspectionPrint';
import { InspectionsPage } from './inspection/InspectionsPage';
import { SamplePrint } from './sales/SamplePrint';
import { CatalogPrint } from './sales/CatalogPrint';
import { StatementPrint } from './sales/StatementPrint';
import { SupplierStatementPrint } from './finance/SupplierStatementPrint';
import { Monogram } from './ui';

interface Page {
  key: Key;
  /** 几个权限都要有才看得到 */
  permission: Permission | readonly Permission[];
  /** 有其中一个权限就能打开,例如从别的模块也会点进来的工具。只有这种页面的模块不放在左边 */
  any?: true;
  element: React.ReactNode;
  /** 从哪一页点进来的。这样的页面顶部不单独列,免得太多 */
  inside?: Key;
}

const master = (key: (typeof RESOURCE_KEYS)[number]): Page => ({
  key,
  permission: `${RESOURCES[key].permission}.view`,
  element: <MasterPage key={key} resource={key} />,
});

/** 菜单和页面的唯一清单。新模块在这里加一组 */
const MENU: { group: Key; icon: React.ReactNode; pages: Page[] }[] = [
  {
    group: 'nav.sales',
    icon: <FileTextOutlined />,
    pages: [
      { key: 'inquiries', permission: 'inquiry.view', element: <InquiriesPage /> },
      { key: 'quotations', permission: 'quotation.view', element: <SalesPage key="quotations" kind="quotations" /> },
      { key: 'orders', permission: 'order.view', element: <SalesPage key="orders" kind="orders" /> },
      { key: 'order-tracking', permission: ['order.view', 'stock.view'], element: <TrackingPage />, inside: 'orders' },
      { key: 'samples', permission: 'sample.view', element: <SamplesPage /> },
      { key: 'shipments', permission: 'shipment.view', element: <ShipmentPage /> },
      { key: 'customer-returns', permission: 'shipment.view', element: <ReturnPage /> },
      { key: 'receivables', permission: 'order.view', element: <ReceivablesPage /> },
      { key: 'receivable-aging', permission: 'order.view', element: <AgingPage key="in" side="IN" />, inside: 'receivables' },
      { key: 'sales-stats', permission: 'order.view', element: <SalesStatsPage /> },
      { key: 'sales-week', permission: 'order.view', element: <WeekPage />, inside: 'sales-stats' },
      { key: 'sales-compare', permission: 'order.view', element: <SalesComparePage />, inside: 'sales-stats' },
      { key: 'sales-targets', permission: 'order.view', element: <TargetsPage /> },
      { key: 'sales-commission', permission: 'order.view', element: <CommissionPage />, inside: 'sales-targets' },
      { key: 'sales-costs', permission: 'sales.margin', element: <CostsPage /> },
    ],
  },
  {
    group: 'nav.quality',
    icon: <SafetyCertificateOutlined />,
    pages: [
      { key: 'quality-cases', permission: 'quality.view', element: <QualityPage /> },
      { key: 'quality-stats', permission: 'quality.view', element: <StatsPage /> },
      { key: 'inspections', permission: 'inspection.view', element: <InspectionsPage /> },
    ],
  },
  {
    group: 'nav.purchase',
    icon: <ShoppingCartOutlined />,
    pages: [
      { key: 'purchase-orders', permission: 'purchase.view', element: <PurchasePage /> },
      { key: 'purchase-needs', permission: 'purchase.view', element: <NeedsPage /> },
      { key: 'price-requests', permission: 'purchase.view', element: <PriceRequestsPage /> },
      { key: 'supplier-performance', permission: 'purchase.view', element: <SupplierPerformancePage /> },
    ],
  },
  { group: 'nav.partners', icon: <TeamOutlined />, pages: [master('customers'), { key: 'follow-ups', permission: 'customer.view', element: <FollowUpsPage /> }, master('suppliers')] },
  {
    group: 'nav.goods',
    icon: <AppstoreOutlined />,
    pages: [
      { key: 'stock', permission: 'stock.view', element: <StockPage /> },
      { key: 'stock-documents', permission: 'stock.view', element: <DocumentsPage /> },
      { key: 'stock-aging', permission: 'stock.view', element: <StockAgingPage />, inside: 'stock' },
      { key: 'stock-report', permission: 'stock.view', element: <StockReportPage />, inside: 'stock' },
      { key: 'labels', permission: 'stock.view', element: <LabelsPage />, inside: 'stock' },
      { key: 'receiving', permission: 'purchase.receive', element: <ReceivingPage /> },
      { key: 'deliveries', permission: 'shipment.ship', element: <DeliveryPage /> },
      { key: 'return-receiving', permission: 'shipment.ship', element: <ReturnReceivingPage /> },
      { key: 'sample-stock', permission: 'stock.edit', element: <SampleStockPage /> },
      { key: 'trace', permission: 'stock.view', element: <TracePage /> },
      master('products'),
      { key: 'data-check', permission: 'product.view', element: <GapsPage />, inside: 'products' },
      master('warehouses'),
      master('locations'),
    ],
  },
  {
    group: 'nav.production',
    icon: <ApartmentOutlined />,
    pages: [
      { key: 'production-orders', permission: 'production.view', element: <ProductionPage /> },
      { key: 'production-schedule', permission: 'production.view', element: <SchedulePage /> },
      { key: 'production-needs', permission: 'production.edit', element: <NeedsPage key="making" making /> },
      { key: 'boms', permission: 'bom.view', element: <BomPage /> },
      { key: 'production-work', permission: 'production.view', element: <WorkPage /> },
      { key: 'wages', permission: 'wage.view', element: <WagesPage /> },
      { key: 'piece-rates', permission: 'wage.view', element: <PieceRatesPage />, inside: 'wages' },
      master('work-centers'),
      master('calendar-days'),
    ],
  },
  {
    group: 'nav.customs',
    icon: <SendOutlined />,
    pages: [
      { key: 'bookings', permission: 'customs.view', element: <BookingsPage /> },
      { key: 'sailings', permission: 'customs.view', element: <SailingsPage />, inside: 'bookings' },
      { key: 'customs-stats', permission: 'customs.view', element: <CustomsStatsPage />, inside: 'declarations' },
      { key: 'container-loading', permission: ['customs.view', 'shipment.view', 'order.view', 'quotation.view'], any: true, element: <LoadingPage />, inside: 'bookings' },
      { key: 'declarations', permission: 'customs.view', element: <DeclarationsPage /> },
      { key: 'trade-documents', permission: 'customs.view', element: <TradeDocumentsPage /> },
      { key: 'letters-of-credit', permission: 'customs.view', element: <CreditsPage /> },
      { key: 'tax-invoices', permission: 'taxInvoice.view', element: <TaxInvoicesPage /> },
      { key: 'missing-invoices', permission: 'taxInvoice.view', element: <MissingInvoicesPage />, inside: 'tax-invoices' },
      { key: 'refund-tracking', permission: 'refund.view', element: <RefundTrackingPage /> },
      { key: 'refund-claims', permission: 'refund.view', element: <RefundClaimsPage /> },
      master('refund-rates'),
    ],
  },
  {
    group: 'nav.finance',
    icon: <AccountBookOutlined />,
    pages: [
      { key: 'overview', permission: OVERVIEW_PERMISSIONS, element: <OverviewPage /> },
      { key: 'income-statement', permission: OVERVIEW_PERMISSIONS, element: <IncomePage />, inside: 'overview' },
      { key: 'money-plan', permission: CASH_PERMISSIONS, element: <PlanPage /> },
      { key: 'payables', permission: 'payment.view', element: <PayablesPage /> },
      { key: 'payable-aging', permission: 'payment.view', element: <AgingPage key="out" side="OUT" />, inside: 'payables' },
      { key: 'payment-requests', permission: 'payment.request', element: <PaymentRequestsPage /> },
      { key: 'expense-claims', permission: 'claim.view', element: <ExpenseClaimsPage /> },
      { key: 'payments', permission: 'payment.view', element: <PaymentsPage /> },
      { key: 'month-check', permission: 'period.lock', element: <MonthCheckPage />, inside: 'payments' },
      { key: 'expenses', permission: 'expense.view', element: <ExpensesPage /> },
      { key: 'bank', permission: CASH_PERMISSIONS, element: <BankPage /> },
      { key: 'bank-entries', permission: CASH_PERMISSIONS, element: <BankEntriesPage />, inside: 'bank' },
      { key: 'bank-reconcile', permission: CASH_PERMISSIONS, element: <ReconcilePage />, inside: 'bank' },
      { key: 'cash-flow', permission: CASH_PERMISSIONS, element: <CashPage /> },
      { key: 'order-profit', permission: 'sales.margin', element: <ProfitPage /> },
    ],
  },
  {
    group: 'nav.settings',
    icon: <ToolOutlined />,
    pages: [
      master('exchange-rates'),
      master('currencies'),
      master('units'),
      master('ports'),
      master('payment-terms'),
      master('product-categories'),
      master('defect-types'),
      master('bank-accounts'),
      { key: 'company', permission: 'company.view', element: <CompanyPage /> },
    ],
  },
  {
    group: 'nav.system',
    icon: <SettingOutlined />,
    pages: [
      { key: 'users', permission: 'user.view', element: <UsersPage /> },
      master('departments'),
      { key: 'roles', permission: 'role.view', element: <RolesPage /> },
      { key: 'audit', permission: 'audit.view', element: <AuditPage /> },
    ],
  },
];

const Centered = ({ children }: { children: React.ReactNode }) => (
  <div style={{ height: '100%', display: 'grid', placeItems: 'center' }}>{children}</div>
);

/** 依次判断:要不要首次设置 → 有没有登录 → 是不是临时密码 → 进入系统 */
export function Root() {
  const { t, setLocale } = useI18n();
  const setup = useQuery({
    queryKey: ['setup'],
    queryFn: () => api<{ needed: boolean; currencies: Row[] }>('GET', '/setup'),
  });
  const me = useMe();
  const savedLocale = me.data?.locale;
  useEffect(() => {
    if (savedLocale) setLocale(savedLocale);
  }, [savedLocale, setLocale]);

  const error = setup.error ?? (me.error instanceof ApiFailure && me.error.status !== 401 ? me.error : null);
  if (error) {
    return (
      <Centered>
        <Result
          status="warning"
          title={errorText(t, error.message)}
          extra={
            <Button type="primary" onClick={() => void Promise.all([setup.refetch(), me.refetch()])}>
              {t('act.retry')}
            </Button>
          }
        />
      </Centered>
    );
  }
  if (!setup.data || me.isPending) return <Centered><Spin size="large" /></Centered>;
  if (setup.data?.needed) return <Setup currencies={setup.data.currencies} />;
  if (!me.data) return <Login />;
  if (me.data.mustChangePassword) return <ChangePassword forced />;
  return (
    <Routes>
      <Route path="/print/purchase-orders/:id" element={<PurchasePrint />} />
      <Route path="/print/price-requests/:id" element={<RequestPrint />} />
      <Route path="/print/inspections/:id" element={<InspectionPrint />} />
      <Route path="/board" element={<BoardPage />} />
      <Route path="/print/payment-requests/:id" element={<PaymentRequestPrint />} />
      <Route path="/print/expense-claims/:id" element={<ExpenseClaimPrint />} />
      <Route path="/print/wages/:id" element={<WagePrint />} />
      <Route path="/print/stock-documents/:id" element={<StockDocumentPrint />} />
      <Route path="/print/production-orders/:id" element={<ProductionPrint />} />
      <Route path="/print/shipments/:id/:kind" element={<ShipmentPrint />} />
      <Route path="/print/customer-returns/:id" element={<CreditNotePrint />} />
      <Route path="/print/bookings/:id" element={<BookingPrint />} />
      <Route path="/print/declarations/:id" element={<DeclarationPrint />} />
      <Route path="/print/refund-claims/:id" element={<FilingPrint />} />
      <Route path="/print/catalog" element={<CatalogPrint />} />
      <Route path="/print/statement/:id" element={<StatementPrint />} />
      <Route path="/print/supplier-statement/:id" element={<SupplierStatementPrint />} />
      <Route path="/print/quality-report/:id" element={<QualityReportPrint />} />
      <Route path="/print/sample/:id" element={<SamplePrint />} />
      <Route path="/print/:kind/:id" element={<SalesPrint />} />
      <Route path="*" element={<Shell />} />
    </Routes>
  );
}

function Shell() {
  const { t, locale, setLocale } = useI18n();
  const me = useMe().data!;
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [passwordOpen, setPasswordOpen] = useState(false);

  const allowed = useMemo(() => {
    const has = (x: Permission) => can(me.permissions, x);
    return MENU.map((g) => ({ ...g, pages: g.pages.filter((p) => (p.any ? [p.permission].flat().some(has) : [p.permission].flat().every(has))) }));
  }, [me.permissions]);
  const groups = allowed.filter((g) => g.pages.some((p) => !p.any));
  const isCurrent = (p: Page) => pathname === `/${p.key}`;
  const group = groups.find((g) => g.pages.some(isCurrent));
  const current = allowed.flatMap((g) => g.pages).find(isCurrent);
  useEffect(() => {
    document.title = `${t(current?.key ?? 'nav.home')} · ${t('app.name')}`;
    // 手机上页面多、放不下时,把当前这一页移到看得见的地方
    document.querySelector('.topbar-pages [aria-current]')?.scrollIntoView({ block: 'nearest', inline: 'center' });
  }, [current, t]);

  const changeLocale = async () => {
    const next = locale === 'zh' ? 'en' : 'zh';
    setLocale(next);
    await api('POST', '/auth/locale', { locale: next }).catch(() => undefined);
    await queryClient.invalidateQueries({ queryKey: ['me'] });
  };
  const logout = async () => {
    await api('POST', '/auth/logout').catch(() => undefined);
    void queryClient.resetQueries();
    void navigate('/');
  };

  return (
    <div className="shell">
      <nav className="rail" aria-label={t('nav.modules')}>
        <div className="rail-brand">
          <img src="/icon.svg" alt={t('app.name')} />
        </div>
        <Link to="/" aria-current={pathname === '/' ? 'page' : undefined}>
          <HomeOutlined />
          {t('nav.home')}
        </Link>
        {groups.map((g) => (
          <Link key={g.group} to={`/${g.pages[0]!.key}`} aria-current={g === group ? 'true' : undefined}>
            {g.icon}
            {t(g.group)}
          </Link>
        ))}
      </nav>
      <div>
        <header className="topbar">
          <nav className="topbar-pages" aria-label={t(group?.group ?? 'nav.home')}>
            {group ? (
              group.pages.filter((p) => !p.inside).map((p) => (
                <Link key={p.key} to={`/${p.key}`} aria-current={p === current || p.key === current?.inside ? 'page' : undefined}>
                  {t(p.key)}
                </Link>
              ))
            ) : (
              <span className="topbar-company">{localName(locale, me.company)}</span>
            )}
          </nav>
          <div className="topbar-tools">
            <Button type="text" icon={<GlobalOutlined />} onClick={() => void changeLocale()}>
              {t('act.language')}
            </Button>
            <Dropdown
              trigger={['click']}
              menu={{
                items: [
                  { key: 'password', label: t('act.changePassword'), onClick: () => setPasswordOpen(true) },
                  { key: 'logout', label: t('act.logout'), onClick: () => void logout() },
                ],
              }}
            >
              <button type="button" className="account" aria-label={me.name}>
                <Monogram text={me.name} round />
                <span className="hide-small">{me.name}</span>
              </button>
            </Dropdown>
          </div>
        </header>
        <main className="content">
          <Routes>
            <Route path="/" element={<HomePage />} />
            {allowed
              .flatMap((g) => g.pages)
              .map((p) => (
                <Route key={p.key} path={`/${p.key}`} element={p.element} />
              ))}
            <Route
              path="*"
              element={
                <Result status="404" title={t('ui.notFound')} extra={<Link to="/">{t('ui.backHome')}</Link>} />
              }
            />
          </Routes>
        </main>
      </div>
      {passwordOpen && <ChangePassword onClose={() => setPasswordOpen(false)} />}
    </div>
  );
}
