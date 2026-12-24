import { Router } from 'express';
import * as authController from '../controllers/auth.controller';
import { authenticate, requireRole } from '../middleware/auth';
import { validate } from '../middleware/validate';
import {
  createInviteTokenSchema,
  inviteUserSchema,
  loginSchema,
  registerSchema,
} from '../validators/auth.validator';

const router = Router();

router.post('/register', validate({ body: registerSchema }), authController.register);
router.post('/login', validate({ body: loginSchema }), authController.login);
router.post('/refresh', authController.refresh);
router.post('/logout', authController.logout);
router.get('/me', authenticate, authController.me);
router.post(
  '/invite',
  authenticate,
  requireRole('Admin'),
  validate({ body: inviteUserSchema }),
  authController.inviteUser,
);
router.post(
  '/invite-token',
  authenticate,
  requireRole('Admin'),
  validate({ body: createInviteTokenSchema }),
  authController.createInviteToken,
);

export default router;
