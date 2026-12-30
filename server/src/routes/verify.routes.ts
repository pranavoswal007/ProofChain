import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { publicVerifyRateLimiter } from '../middleware/rateLimit';
import { validate } from '../middleware/validate';
import { EvidencePack, PurchaseOrder } from '../models';
import { verifyAnchorForPO } from '../services/anchor.service';
import { verifyChain } from '../services/ledger.service';
import { asyncHandler } from '../utils/asyncHandler';
import { notFound } from '../utils/AppError';
import { constantTimeHexEquals } from '../utils/crypto';

const router = Router();
const packParamSchema = z.object({
  packId: z
    .string()
    .trim()
    .regex(/^[a-f0-9]{32}$/i, 'Invalid pack ID format'),
});

/**
 * Public Evidence Pack verification endpoint.
 * Strictly returns ONLY verification attestation metadata (no PO/supplier/price/PII, no currentSeq).
 */
router.get(
  '/:packId',
  publicVerifyRateLimiter,
  validate({ params: packParamSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const pack = await EvidencePack.findOne({ packId: String(req.params.packId) }).lean();
    if (!pack) {
      throw notFound('EvidencePack');
    }

    const queryHash =
      typeof req.query.hash === 'string' ? req.query.hash.trim().toLowerCase() : undefined;
    const packHashMatch =
      queryHash && pack.packSha256 && /^[a-f0-9]{64}$/.test(queryHash)
        ? constantTimeHexEquals(pack.packSha256.toLowerCase(), queryHash)
        : Boolean(pack.packSha256 && pack.status === 'ready');

    const [po, chainAtGeneration, anchorVerify] = await Promise.all([
      PurchaseOrder.findById(pack.poId).select('ledgerHead orgId').lean(),
      verifyChain(pack.poId, pack.attestedValidAtSeq),
      verifyAnchorForPO(pack.orgId, pack.poId).catch(() => null),
    ]);

    const chainAdvanced =
      po?.ledgerHead?.seq !== null &&
      po?.ledgerHead?.seq !== undefined &&
      po.ledgerHead.seq > pack.attestedValidAtSeq;

    const attestedValidAtSeq = Boolean(
      chainAtGeneration.valid &&
      chainAtGeneration.headHash &&
      constantTimeHexEquals(chainAtGeneration.headHash, pack.attestedHeadHash),
    );

    res.json({
      success: true,
      data: {
        generatedAt: pack.generatedAt.toISOString(),
        packHashMatch,
        attestedValidAtSeq: attestedValidAtSeq && (pack.integrityValid ?? true),
        attestedHeadHash: pack.attestedHeadHash,
        chainAdvanced,
        anchorStatus: anchorVerify
          ? {
              anchored: anchorVerify.anchored,
              valid: anchorVerify.valid,
              status: anchorVerify.status,
              anchoredSeq: anchorVerify.anchoredSeq,
              genTime: anchorVerify.genTime,
              newerUnanchoredCount: anchorVerify.newerUnanchoredCount,
              epoch: anchorVerify.epoch ?? null,
            }
          : null,
      },
    });
  }),
);

export default router;
