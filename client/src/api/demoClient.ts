import { typedApi, unwrapTypedCall } from './client';

/**
 * Isolated Demo-Mode API helper. Dynamically imported ONLY when `__PROOFCHAIN_DEMO_MODE__`
 * is true so Vite production builds strip all demo/tamper code and strings cleanly.
 */
export const demoApi = {
  tamperDemoPO: (poId: string) =>
    unwrapTypedCall<{
      tampered: boolean;
      poId: string;
      seqAffected?: number;
      alreadyTampered?: boolean;
    }>('/demo/tamper', (headers) => typedApi.POST('/demo/tamper', { headers, body: { poId } })),

  restoreDemoPO: (poId: string) =>
    unwrapTypedCall<{ restored: boolean; poId: string }>('/demo/tamper/restore', (headers) =>
      typedApi.POST('/demo/tamper/restore', { headers, body: { poId } }),
    ),
};
