import { Router } from 'express';
import { z } from 'zod';
import * as disputeController from '../controllers/dispute.controller';
import { authenticate, requireRole } from '../middleware/auth';
import { objectIdSchema, validate } from '../middleware/validate';
import {
  addDisputeCommentSchema,
  listDisputesQuerySchema,
  proposeResolutionSchema,
  reopenDisputeSchema,
  resolveDisputeSchema,
  transitionDisputeSchema,
  updateDisputeStatusSchema,
} from '../validators/dispute.validator';

const router = Router();
const idParamSchema = z.object({ id: objectIdSchema });
const noteParamSchema = z.object({ id: objectIdSchema, noteId: objectIdSchema });
const revokeTokenParamSchema = z.object({ id: objectIdSchema, tokenId: objectIdSchema });

router.use(authenticate);

// Warehouse and Supplier JWT accounts get flat 403 on all /disputes routes
router.get(
  '/',
  requireRole('Admin', 'Manager'),
  validate({ query: listDisputesQuerySchema }),
  disputeController.list,
);
router.get(
  '/:id',
  requireRole('Admin', 'Manager'),
  validate({ params: idParamSchema }),
  disputeController.getById,
);
router.post(
  '/:id/transition',
  requireRole('Admin', 'Manager'),
  validate({ params: idParamSchema, body: transitionDisputeSchema }),
  disputeController.transition,
);
router.patch(
  '/:id/status',
  requireRole('Admin', 'Manager'),
  validate({ params: idParamSchema, body: updateDisputeStatusSchema }),
  disputeController.updateStatus,
);
router.post(
  '/:id/propose-resolution',
  requireRole('Admin', 'Manager'),
  validate({ params: idParamSchema, body: proposeResolutionSchema }),
  disputeController.proposeResolution,
);
router.post(
  '/:id/resolve',
  requireRole('Admin', 'Manager'),
  validate({ params: idParamSchema, body: resolveDisputeSchema }),
  disputeController.resolve,
);
router.post(
  '/:id/reopen',
  requireRole('Admin'),
  validate({ params: idParamSchema, body: reopenDisputeSchema }),
  disputeController.reopen,
);
router.post(
  '/:id/comments',
  requireRole('Admin', 'Manager'),
  validate({ params: idParamSchema, body: addDisputeCommentSchema }),
  disputeController.addComment,
);
router.post(
  '/:id/comments/:noteId/share',
  requireRole('Admin', 'Manager'),
  validate({ params: noteParamSchema }),
  disputeController.shareComment,
);
router.get(
  '/:id/outbox',
  requireRole('Admin', 'Manager'),
  validate({ params: idParamSchema }),
  disputeController.listOutbox,
);
router.post(
  '/:id/outbox/resend',
  requireRole('Admin', 'Manager'),
  validate({ params: idParamSchema }),
  disputeController.resendOutbox,
);
router.post(
  '/:id/magic-link',
  requireRole('Admin', 'Manager'),
  validate({ params: idParamSchema }),
  disputeController.issueMagicLink,
);
router.post(
  '/:id/magic-link/revoke',
  requireRole('Admin', 'Manager'),
  validate({ params: idParamSchema }),
  disputeController.revokeMagicLink,
);
router.post(
  '/:id/magic-link/:tokenId/revoke',
  requireRole('Admin', 'Manager'),
  validate({ params: revokeTokenParamSchema }),
  disputeController.revokeMagicLink,
);

export default router;
