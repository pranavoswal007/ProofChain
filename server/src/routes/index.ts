import { Router } from 'express';
import mongoose from 'mongoose';
import aiRoutes from './ai.routes';
import analyticsRoutes from './analytics.routes';
import anchorRoutes from './anchor.routes';
import authRoutes from './auth.routes';
import demoRoutes from './demo.routes';
import disputeRoutes from './dispute.routes';
import evidenceRoutes from './evidence.routes';
import internalRoutes from './internal.routes';
import notificationRoutes from './notification.routes';
import orgRoutes from './org.routes';
import poRoutes from './po.routes';
import reportRoutes from './report.routes';
import shipmentRoutes from './shipment.routes';
import supplierRoutes from './supplier.routes';
import supplierPortalRoutes from './supplierPortal.routes';
import verifyRoutes from './verify.routes';

const router = Router();

router.get('/health', (_req, res) => {
  const configuredUri = process.env.MONGODB_URI ?? '';
  const hasRemoteUri = Boolean(configuredUri && !/127\.0\.0\.1|localhost/.test(configuredUri));
  const database =
    mongoose.connection.readyState === 1
      ? 'connected'
      : process.env.VERCEL && !hasRemoteUri
        ? 'not_configured'
        : 'disconnected';

  res.json({
    success: true,
    data: {
      service: 'proofchain-api',
      status: 'ok',
      database,
      timestamp: new Date().toISOString(),
    },
  });
});

router.use('/auth', authRoutes);
router.use('/anchors', anchorRoutes);
router.use('/analytics', analyticsRoutes);
router.use('/anchors', anchorRoutes);
router.use('/organization', orgRoutes);
router.use('/ai', aiRoutes);
router.use('/suppliers', supplierRoutes);
router.use('/supplier', supplierPortalRoutes);
router.use('/purchase-orders', poRoutes);
router.use('/shipments', shipmentRoutes);
router.use('/evidence', evidenceRoutes);
router.use('/disputes', disputeRoutes);
router.use('/notifications', notificationRoutes);
router.use('/reports', reportRoutes);
router.use('/verify', verifyRoutes);
router.use('/demo', demoRoutes);
router.use('/internal', internalRoutes);

export default router;
