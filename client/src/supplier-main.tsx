import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { SupplierPortalApp } from '@/pages/SupplierPortalApp';
import './index.css';

const supplierQueryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      retry: false,
    },
  },
});

createRoot(document.getElementById('supplier-root')!).render(
  <StrictMode>
    <QueryClientProvider client={supplierQueryClient}>
      <SupplierPortalApp />
    </QueryClientProvider>
  </StrictMode>,
);
