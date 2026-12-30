import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { lazy, Suspense, type ReactNode } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { ServiceWorkerUpdater } from '@/components/ServiceWorkerUpdater';
import { AuthProvider, useAuth, type UserRole } from '@/context/AuthContext';
import { ThemeProvider } from '@/context/ThemeContext';

const AppShell = lazy(() => import('@/components/AppShell').then((m) => ({ default: m.AppShell })));
const NotAvailablePage = lazy(() =>
  import('@/pages/NotAvailablePage').then((m) => ({ default: m.NotAvailablePage })),
);
const LandingPage = lazy(() =>
  import('@/pages/LandingPage').then((m) => ({ default: m.LandingPage })),
);
const LoginPage = lazy(() => import('@/pages/LoginPage').then((m) => ({ default: m.LoginPage })));
const RegisterPage = lazy(() =>
  import('@/pages/RegisterPage').then((m) => ({ default: m.RegisterPage })),
);
const DashboardPage = lazy(() =>
  import('@/pages/DashboardPage').then((m) => ({ default: m.DashboardPage })),
);
const AnalyticsPage = lazy(() =>
  import('@/pages/AnalyticsPage').then((m) => ({ default: m.AnalyticsPage })),
);
const SupplierScorecardPage = lazy(() =>
  import('@/pages/SupplierScorecardPage').then((m) => ({ default: m.SupplierScorecardPage })),
);
const PurchaseOrdersPage = lazy(() =>
  import('@/pages/PurchaseOrdersPage').then((m) => ({ default: m.PurchaseOrdersPage })),
);
const CreatePurchaseOrderPage = lazy(() =>
  import('@/pages/CreatePurchaseOrderPage').then((m) => ({ default: m.CreatePurchaseOrderPage })),
);
const PurchaseOrderDetailPage = lazy(() =>
  import('@/pages/PurchaseOrderDetailPage').then((m) => ({ default: m.PurchaseOrderDetailPage })),
);
const ReceiveShipmentPage = lazy(() =>
  import('@/pages/ReceiveShipmentPage').then((m) => ({ default: m.ReceiveShipmentPage })),
);
const DisputesPage = lazy(() =>
  import('@/pages/DisputesPage').then((m) => ({ default: m.DisputesPage })),
);
const DisputeDetailPage = lazy(() =>
  import('@/pages/DisputeDetailPage').then((m) => ({ default: m.DisputeDetailPage })),
);
const VerifyPackPage = lazy(() =>
  import('@/pages/VerifyPackPage').then((m) => ({ default: m.VerifyPackPage })),
);

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      retry: 1,
    },
  },
});

function RouteFallback() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-50 text-sm text-slate-500 dark:bg-slate-950">
      Loading ProofChain…
    </div>
  );
}

function ProtectedRoute({
  children,
  allowedRoles,
}: {
  children: ReactNode;
  allowedRoles?: UserRole[];
}) {
  const { user, isLoading } = useAuth();
  const location = useLocation();

  if (isLoading) {
    return <RouteFallback />;
  }

  if (!user) {
    const target = `${location.pathname}${location.search}`;
    const loginPath =
      target && target !== '/' && target !== '/login'
        ? `/login?redirect=${encodeURIComponent(target)}`
        : '/login';
    return <Navigate to={loginPath} replace />;
  }

  if (allowedRoles && !allowedRoles.includes(user.role)) {
    return (
      <AppShell>
        <NotAvailablePage />
      </AppShell>
    );
  }

  return <AppShell>{children}</AppShell>;
}

export function App() {
  return (
    <ErrorBoundary>
      <ThemeProvider>
        <QueryClientProvider client={queryClient}>
          <AuthProvider>
            <BrowserRouter>
              <Suspense fallback={<RouteFallback />}>
                <Routes>
                  <Route path="/" element={<LandingPage />} />
                  <Route path="/login" element={<LoginPage />} />
                  <Route path="/register" element={<RegisterPage />} />
                  <Route
                    path="/dashboard"
                    element={
                      <ProtectedRoute>
                        <DashboardPage />
                      </ProtectedRoute>
                    }
                  />
                  <Route
                    path="/analytics"
                    element={
                      <ProtectedRoute allowedRoles={['Admin', 'Manager']}>
                        <AnalyticsPage />
                      </ProtectedRoute>
                    }
                  />
                  <Route
                    path="/analytics/suppliers/:id"
                    element={
                      <ProtectedRoute allowedRoles={['Admin', 'Manager']}>
                        <SupplierScorecardPage />
                      </ProtectedRoute>
                    }
                  />
                  <Route
                    path="/purchase-orders"
                    element={
                      <ProtectedRoute allowedRoles={['Admin', 'Manager', 'Warehouse']}>
                        <PurchaseOrdersPage />
                      </ProtectedRoute>
                    }
                  />
                  <Route
                    path="/purchase-orders/new"
                    element={
                      <ProtectedRoute allowedRoles={['Admin', 'Manager']}>
                        <CreatePurchaseOrderPage />
                      </ProtectedRoute>
                    }
                  />
                  <Route
                    path="/purchase-orders/:id"
                    element={
                      <ProtectedRoute allowedRoles={['Admin', 'Manager', 'Warehouse']}>
                        <PurchaseOrderDetailPage />
                      </ProtectedRoute>
                    }
                  />
                  <Route
                    path="/receive"
                    element={
                      <ProtectedRoute allowedRoles={['Admin', 'Manager', 'Warehouse']}>
                        <ReceiveShipmentPage />
                      </ProtectedRoute>
                    }
                  />
                  <Route
                    path="/disputes"
                    element={
                      <ProtectedRoute allowedRoles={['Admin', 'Manager']}>
                        <DisputesPage />
                      </ProtectedRoute>
                    }
                  />
                  <Route
                    path="/disputes/:id"
                    element={
                      <ProtectedRoute allowedRoles={['Admin', 'Manager']}>
                        <DisputeDetailPage />
                      </ProtectedRoute>
                    }
                  />
                  <Route path="/verify/:packId" element={<VerifyPackPage />} />
                  <Route path="*" element={<Navigate to="/" replace />} />
                </Routes>
              </Suspense>
            </BrowserRouter>
            <ServiceWorkerUpdater />
          </AuthProvider>
        </QueryClientProvider>
      </ThemeProvider>
    </ErrorBoundary>
  );
}

export default App;
