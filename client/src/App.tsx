import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MotionConfig } from 'framer-motion';
import type { ReactNode } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { AppShell } from '@/components/AppShell';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { ServiceWorkerUpdater } from '@/components/ServiceWorkerUpdater';
import { AuthProvider, useAuth, type UserRole } from '@/context/AuthContext';
import { ThemeProvider } from '@/context/ThemeContext';
import { CreatePurchaseOrderPage } from '@/pages/CreatePurchaseOrderPage';
import { DashboardPage } from '@/pages/DashboardPage';
import { DisputeDetailPage } from '@/pages/DisputeDetailPage';
import { DisputesPage } from '@/pages/DisputesPage';
import { LoginPage } from '@/pages/LoginPage';
import { NotAvailablePage } from '@/pages/NotAvailablePage';
import { PurchaseOrderDetailPage } from '@/pages/PurchaseOrderDetailPage';
import { PurchaseOrdersPage } from '@/pages/PurchaseOrdersPage';
import { ReceiveShipmentPage } from '@/pages/ReceiveShipmentPage';
import { RegisterPage } from '@/pages/RegisterPage';
import { VerifyPackPage } from '@/pages/VerifyPackPage';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      retry: 1,
    },
  },
});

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
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 text-sm text-slate-500 dark:bg-slate-950">
        Loading workspace…
      </div>
    );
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
            <MotionConfig reducedMotion="user">
              <BrowserRouter>
                <Routes>
                  <Route path="/login" element={<LoginPage />} />
                  <Route path="/register" element={<RegisterPage />} />
                  <Route
                    path="/"
                    element={
                      <ProtectedRoute>
                        <DashboardPage />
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
              </BrowserRouter>
              <ServiceWorkerUpdater />
            </MotionConfig>
          </AuthProvider>
        </QueryClientProvider>
      </ThemeProvider>
    </ErrorBoundary>
  );
}

export default App;
