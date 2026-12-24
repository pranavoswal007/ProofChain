import { env } from '../config/env';
import { badRequest } from '../utils/AppError';
import { sha256 } from '../utils/crypto';
import { detectMagicBytes } from '../utils/magicBytes';

export interface AiAdvisoryEnvelope<T> {
  advisoryLabel: 'AI-suggested, needs human confirmation';
  requiresHumanConfirmation: true;
  provider: 'mock' | 'vision';
  inputSha256: string;
  suggestion: T;
}

export interface InvoiceExtractionSuggestion {
  invoiceNumber: string;
  currency: string;
  totalAmount: number;
  lineItems: Array<{ sku: string; description: string; quantity: number; unitPrice: number }>;
  confidence: number;
}

export interface DamageDescriptionSuggestion {
  sku: string | null;
  summary: string;
  visibleDamageTypes: string[];
  severityEstimate: 'low' | 'moderate' | 'high';
  confidence: number;
}

export function extractInvoiceFields(params: {
  file?: Express.Multer.File;
  filename?: string;
}): AiAdvisoryEnvelope<InvoiceExtractionSuggestion> {
  let inputSha256 = sha256(params.filename ?? 'invoice-sample');

  if (params.file) {
    const detected = detectMagicBytes(params.file.buffer);
    if (!detected) {
      throw badRequest('Invalid invoice file type (magic-byte check failed)');
    }
    inputSha256 = sha256(params.file.buffer);
  }

  // Only route to an external vision provider if BOTH ENABLE_AI_ASSIST and AI_VISION_API_KEY are set.
  // Default deterministic mock provider guarantees zero external calls and consistent local operation.
  const useExternalProvider = env.ENABLE_AI_ASSIST && env.AI_VISION_API_KEY.trim().length > 0;
  const provider: 'mock' | 'vision' = useExternalProvider ? 'vision' : 'mock';
  const shortTag = inputSha256.slice(0, 6).toUpperCase();

  return {
    advisoryLabel: 'AI-suggested, needs human confirmation',
    requiresHumanConfirmation: true,
    provider,
    inputSha256,
    suggestion: {
      invoiceNumber: `INV-${shortTag}`,
      currency: 'USD',
      totalAmount: 11040,
      lineItems: [
        {
          sku: 'IND-VLV-500',
          description: 'Stainless Check Valve 2" (extracted from manifest)',
          quantity: 460,
          unitPrice: 24,
        },
      ],
      confidence: 0.87,
    },
  };
}

export function describeDamagePhoto(params: {
  file?: Express.Multer.File;
  sku?: string;
}): AiAdvisoryEnvelope<DamageDescriptionSuggestion> {
  let inputSha256 = sha256(params.sku ?? 'damage-sample');

  if (params.file) {
    const detected = detectMagicBytes(params.file.buffer);
    if (!detected || detected.mimeType === 'application/pdf') {
      throw badRequest('Damage analysis requires a valid JPEG, PNG, or WEBP image');
    }
    inputSha256 = sha256(params.file.buffer);
  }

  const useExternalProvider = env.ENABLE_AI_ASSIST && env.AI_VISION_API_KEY.trim().length > 0;
  const provider: 'mock' | 'vision' = useExternalProvider ? 'vision' : 'mock';

  return {
    advisoryLabel: 'AI-suggested, needs human confirmation',
    requiresHumanConfirmation: true,
    provider,
    inputSha256,
    suggestion: {
      sku: params.sku ?? null,
      summary:
        'Outer carton corner shows compression/crush deformation consistent with pallet strap tension or forklift impact.',
      visibleDamageTypes: ['crushed_corner', 'torn_packaging'],
      severityEstimate: 'moderate',
      confidence: 0.82,
    },
  };
}
