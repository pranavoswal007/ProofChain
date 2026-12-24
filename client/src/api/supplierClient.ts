import createClient from 'openapi-fetch';
import type { components, paths } from './schema';

export type SupplierDisputeDTO = components['schemas']['SupplierPortalDispute'];

export interface SupplierTimelineItemDTO {
  _id: string;
  displayIndex: number;
  type: string;
  timestamp: string;
  summary: string;
  actorLabel: string;
  shortHash: string;
  body?: string;
}

export interface SupplierVerifyDTO {
  valid: boolean;
  checkedAt: string;
}

export class SupplierApiError extends Error {
  status: number;
  code: string;
  details?: unknown;

  constructor(message: string, status: number, code: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

let inMemoryCsrfToken: string | null = null;

export function setSupplierCsrfToken(token: string | null) {
  inMemoryCsrfToken = token;
}

const supplierFetch = createClient<paths>({
  baseUrl: '/api/v1',
  credentials: 'include',
});

async function unwrapSupplier<T>(
  runner: (headers: Record<string, string>) => Promise<{
    data?: unknown;
    error?: unknown;
    response: Response;
  }>,
  isMutation = false,
): Promise<T> {
  const headers: Record<string, string> = {};
  if (isMutation) {
    headers['X-Requested-With'] = 'ProofChainPortal';
    if (inMemoryCsrfToken) {
      headers['X-Supplier-CSRF'] = inMemoryCsrfToken;
    }
  }

  let resObj: { data?: unknown; error?: unknown; response: Response };
  try {
    resObj = await runner(headers);
  } catch {
    throw new SupplierApiError(
      'Network unreachable — you appear to be offline.',
      0,
      'NETWORK_ERROR',
    );
  }

  const csrfFromHeader = resObj.response.headers.get('X-Supplier-CSRF');
  if (csrfFromHeader) {
    inMemoryCsrfToken = csrfFromHeader;
  }

  if (!resObj.response.ok) {
    const errBody = (resObj.error ?? {}) as {
      error?: { code?: string; message?: string; details?: unknown };
      message?: string;
    };
    throw new SupplierApiError(
      errBody.error?.message ?? errBody.message ?? `Request failed (${resObj.response.status})`,
      resObj.response.status,
      errBody.error?.code ?? 'PORTAL_ERROR',
      errBody.error?.details,
    );
  }

  const envelope = resObj.data as { success?: boolean; data?: T } | undefined;
  return envelope?.data as T;
}

export const supplierClient = {
  exchangeSession: async (token: string) => {
    const data = await unwrapSupplier<{
      disputeId: string;
      supplierName: string;
      expiresAt: string;
      csrfToken: string;
    }>((headers) => supplierFetch.POST('/supplier/session', { headers, body: { token } }), false);
    if (data?.csrfToken) {
      inMemoryCsrfToken = data.csrfToken;
    }
    return data;
  },

  getDispute: () =>
    unwrapSupplier<SupplierDisputeDTO>((headers) =>
      supplierFetch.GET('/supplier/dispute', { headers }),
    ),

  getTimeline: () =>
    unwrapSupplier<{ items: SupplierTimelineItemDTO[]; serverNow: string }>((headers) =>
      supplierFetch.GET('/supplier/dispute/timeline', { headers }),
    ),

  verifyChain: () =>
    unwrapSupplier<SupplierVerifyDTO>((headers) =>
      supplierFetch.GET('/supplier/dispute/verify', { headers }),
    ),

  requestStepUp: () =>
    unwrapSupplier<{ sent: boolean; expiresAt: string; devCode?: string }>(
      (headers) => supplierFetch.POST('/supplier/dispute/step-up/request', { headers }),
      true,
    ),

  verifyStepUp: (code: string) =>
    unwrapSupplier<{ verified: boolean; verifiedAt: string }>(
      (headers) =>
        supplierFetch.POST('/supplier/dispute/step-up/verify', { headers, body: { code } }),
      true,
    ),

  performAction: (
    body: paths['/supplier/dispute/actions']['post']['requestBody']['content']['application/json'],
  ) =>
    unwrapSupplier<SupplierDisputeDTO>(
      (headers) => supplierFetch.POST('/supplier/dispute/actions', { headers, body }),
      true,
    ),

  uploadCounterEvidenceWithProgress: (
    params: {
      file: File | Blob;
      type: 'photo' | 'invoice' | 'document';
      sku?: string;
    },
    onProgress?: (percent: number) => void,
  ): Promise<{ _id: string; filename: string; sha256: string }> =>
    new Promise((resolve, reject) => {
      const form = new FormData();
      form.append('type', params.type);
      if (params.sku) form.append('sku', params.sku);
      const name = params.file instanceof File ? params.file.name : 'counter-evidence.bin';
      form.append('file', params.file, name);

      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/api/v1/supplier/dispute/evidence');
      xhr.withCredentials = true;
      xhr.setRequestHeader('X-Requested-With', 'ProofChainPortal');
      if (inMemoryCsrfToken) {
        xhr.setRequestHeader('X-Supplier-CSRF', inMemoryCsrfToken);
      }

      xhr.upload.onprogress = (evt) => {
        if (evt.lengthComputable && onProgress) {
          onProgress(Math.round((evt.loaded / evt.total) * 100));
        }
      };

      xhr.onload = () => {
        try {
          const parsed = JSON.parse(xhr.responseText || '{}');
          if (xhr.status >= 200 && xhr.status < 300) {
            onProgress?.(100);
            resolve(parsed.data as { _id: string; filename: string; sha256: string });
          } else {
            reject(
              new SupplierApiError(
                parsed.error?.message ?? `Upload failed (${xhr.status})`,
                xhr.status,
                parsed.error?.code ?? 'UPLOAD_ERROR',
                parsed.error?.details,
              ),
            );
          }
        } catch {
          reject(new SupplierApiError('Invalid upload response', xhr.status, 'PARSE_ERROR'));
        }
      };

      xhr.onerror = () =>
        reject(new SupplierApiError('Network error during upload', 0, 'NETWORK_ERROR'));
      xhr.send(form);
    }),

  fetchEvidenceBlob: async (
    evidenceId: string,
    variant?: 'preview' | 'original',
  ): Promise<Blob> => {
    const res = await supplierFetch.GET('/supplier/dispute/evidence/{id}/file', {
      params: {
        path: { id: evidenceId },
        ...(variant ? { query: { variant } } : {}),
      } as never,
      parseAs: 'blob',
    });
    if (!res.response.ok || !res.data) {
      throw new SupplierApiError(
        'Unable to load evidence media',
        res.response.status,
        'MEDIA_ERROR',
      );
    }
    return res.data as unknown as Blob;
  },
};
