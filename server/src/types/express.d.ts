import type { UserRole } from '../models';

export interface AuthPrincipal {
  userId: string;
  orgId: string;
  role: UserRole;
  email: string;
  name: string;
  supplierId?: string;
  /** Present when authenticated via opaque Supplier magic-link for a single dispute */
  magicLinkDisputeId?: string;
  magicLinkShipmentId?: string;
  magicLinkPoId?: string;
  magicLinkTokenId?: string;
  supplierSessionId?: string;
  supplierCsrfToken?: string;
  supplierStepUpVerified?: boolean;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthPrincipal;
      requestId?: string;
    }
  }
}
