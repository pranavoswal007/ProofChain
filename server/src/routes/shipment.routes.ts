import { Router } from 'express';
import { z } from 'zod';
import * as eventController from '../controllers/event.controller';
import * as shipmentController from '../controllers/shipment.controller';
import { authenticate, extractMagicToken, requireRole } from '../middleware/auth';
import { createRateLimiter } from '../middleware/rateLimit';
import { objectIdSchema, validate } from '../middleware/validate';
import {
  checkDeliveryNoQuerySchema,
  createDraftShipmentSchema,
  createShipmentSchema,
  listShipmentsQuerySchema,
  submitShipmentSchema,
} from '../validators/shipment.validator';

const router = Router();
const idParamSchema = z.object({ id: objectIdSchema });
const shipmentIdParamSchema = z.object({ shipmentId: objectIdSchema });

const magicTokenShipmentRateLimit = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 30,
  keyPrefix: 'shipment-magic',
  when: (req) => Boolean(extractMagicToken(req)),
});

router.use(magicTokenShipmentRateLimit);
router.use(authenticate);

router.get(
  '/check-delivery-no',
  requireRole('Admin', 'Manager', 'Warehouse'),
  validate({ query: checkDeliveryNoQuerySchema }),
  shipmentController.checkDeliveryNo,
);
router.get(
  '/',
  requireRole('Admin', 'Manager', 'Warehouse'),
  validate({ query: listShipmentsQuerySchema }),
  shipmentController.list,
);
router.post(
  '/draft',
  requireRole('Admin', 'Manager', 'Warehouse'),
  validate({ body: createDraftShipmentSchema }),
  shipmentController.createDraft,
);
router.post(
  '/:id/submit',
  requireRole('Admin', 'Manager', 'Warehouse'),
  validate({ params: idParamSchema, body: submitShipmentSchema }),
  shipmentController.submitDraft,
);
router.post(
  '/',
  requireRole('Admin', 'Manager', 'Warehouse'),
  validate({ body: createShipmentSchema }),
  shipmentController.create,
);
router.get(
  '/:id',
  requireRole('Admin', 'Manager', 'Warehouse'),
  validate({ params: idParamSchema }),
  shipmentController.getById,
);
router.get(
  '/:shipmentId/events',
  requireRole('Admin', 'Manager', 'Warehouse'),
  validate({ params: shipmentIdParamSchema }),
  eventController.listByShipment,
);
router.get(
  '/:shipmentId/verify',
  requireRole('Admin', 'Manager'),
  validate({ params: shipmentIdParamSchema }),
  eventController.verifyShipmentChain,
);

export default router;
