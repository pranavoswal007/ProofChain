import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import { InviteToken, Organization, RefreshToken, Supplier, User, type UserRole } from '../models';
import { signAccessToken } from '../middleware/auth';
import { badRequest, conflict, notFound, unauthorized } from '../utils/AppError';
import { constantTimeHexEquals, generateOpaqueToken, sha256 } from '../utils/crypto';

export const DEMO_DEFAULT_PASSWORD = 'DemoPass123!';
const REFRESH_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const INVITE_TTL_MS = 72 * 60 * 60 * 1000;

export function assertDemoCredentialAllowed(email: string, password: string): void {
  const isProdDemoAllowed =
    process.env.DEMO_MODE === 'true' && process.env.ALLOW_PROD_SEED === 'true';
  if (process.env.NODE_ENV === 'production' && !isProdDemoAllowed) {
    if (password === DEMO_DEFAULT_PASSWORD || email.toLowerCase().endsWith('@proofchain.demo')) {
      throw badRequest(
        'Demo credentials and @proofchain.demo accounts cannot be created in production without DEMO_MODE=true and ALLOW_PROD_SEED=true',
      );
    }
  }
}

function slugify(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  return `${base || 'org'}-${Date.now().toString(36)}`;
}

async function buildUserSession(user: {
  _id: { toString(): string };
  name: string;
  email: string;
  role: UserRole;
  orgId: { toString(): string };
  supplierId?: { toString(): string };
}) {
  const org = await Organization.findById(user.orgId).lean();
  const token = signAccessToken({
    sub: user._id.toString(),
    orgId: user.orgId.toString(),
    role: user.role,
    email: user.email,
    name: user.name,
    supplierId: user.supplierId?.toString(),
  });

  const rawRefreshToken = generateOpaqueToken(32);
  await RefreshToken.create({
    userId: user._id.toString(),
    orgId: user.orgId.toString(),
    tokenHash: sha256(rawRefreshToken),
    expiresAt: new Date(Date.now() + REFRESH_TTL_MS),
  });

  const csrfToken = crypto.randomBytes(16).toString('hex');

  return {
    token,
    refreshToken: rawRefreshToken,
    csrfToken,
    user: {
      id: user._id.toString(),
      name: user.name,
      email: user.email,
      role: user.role,
      orgId: user.orgId.toString(),
      supplierId: user.supplierId?.toString(),
      currency: org?.settings?.currency ?? 'INR',
      blindReceiving: org?.settings?.blindReceiving ?? false,
      warehouseCanSeePrices: org?.settings?.warehouseCanSeePrices ?? false,
      requireDriverSignatureOrReason: org?.settings?.requireDriverSignatureOrReason ?? true,
      minDeliveryPhotos: org?.settings?.minDeliveryPhotos ?? 1,
    },
    organization: org
      ? {
          id: org._id.toString(),
          name: org.name,
          slug: org.slug,
          settings: org.settings,
        }
      : undefined,
  };
}

export async function registerUser(input: {
  orgName?: string;
  inviteToken?: string;
  name: string;
  email: string;
  password: string;
}) {
  assertDemoCredentialAllowed(input.email, input.password);
  const existingUser = await User.findOne({ email: input.email.toLowerCase() });
  if (existingUser) {
    throw conflict('An account with this email already exists');
  }

  const passwordHash = await bcrypt.hash(input.password, 10);

  if (input.inviteToken) {
    const incomingHash = sha256(input.inviteToken);
    const invite = await InviteToken.findOne({ tokenHash: incomingHash });
    if (!invite || !constantTimeHexEquals(invite.tokenHash, incomingHash)) {
      throw unauthorized('Invalid invite token');
    }
    if (invite.usedAt) {
      throw unauthorized('Invite token has already been used');
    }
    if (invite.expiresAt <= new Date()) {
      throw unauthorized('Invite token has expired');
    }
    if (invite.email !== input.email.toLowerCase()) {
      throw badRequest('Registration email must match the invited email address');
    }

    const user = await User.create({
      name: input.name,
      email: input.email.toLowerCase(),
      passwordHash,
      role: invite.role,
      orgId: invite.orgId,
      supplierId: invite.supplierId,
    });

    invite.usedAt = new Date();
    await invite.save();

    return buildUserSession(user);
  }

  if (!input.orgName) {
    throw badRequest('orgName is required to create a new organization');
  }

  const org = await Organization.create({
    name: input.orgName,
    slug: slugify(input.orgName),
  });

  // Creator of a brand-new organization is ALWAYS Admin (never client-chosen)
  const user = await User.create({
    name: input.name,
    email: input.email.toLowerCase(),
    passwordHash,
    role: 'Admin',
    orgId: org._id,
  });

  return buildUserSession(user);
}

export async function loginUser(input: { email: string; password: string }) {
  const user = await User.findOne({ email: input.email.toLowerCase() }).select('+passwordHash');
  if (!user || !user.isActive) {
    throw unauthorized('Invalid email or password');
  }

  const isMatch = await bcrypt.compare(input.password, user.passwordHash);
  if (!isMatch) {
    throw unauthorized('Invalid email or password');
  }

  return buildUserSession(user);
}

export async function refreshSession(rawRefreshToken: string) {
  const incomingHash = sha256(rawRefreshToken);
  const stored = await RefreshToken.findOne({ tokenHash: incomingHash });
  if (!stored || !constantTimeHexEquals(stored.tokenHash, incomingHash)) {
    throw unauthorized('Invalid refresh token');
  }
  if (stored.revokedAt || stored.expiresAt <= new Date()) {
    throw unauthorized('Refresh token expired or revoked');
  }

  const user = await User.findById(stored.userId);
  if (!user || !user.isActive) {
    throw unauthorized('Account is inactive or no longer exists');
  }

  // Rotate refresh token
  stored.revokedAt = new Date();
  await stored.save();

  return buildUserSession(user);
}

export async function logoutSession(rawRefreshToken?: string) {
  if (!rawRefreshToken) return;
  const incomingHash = sha256(rawRefreshToken);
  await RefreshToken.updateOne(
    { tokenHash: incomingHash, revokedAt: { $exists: false } },
    { $set: { revokedAt: new Date() } },
  );
}

export async function getUserWithOrgSettings(userId: string, orgId: string) {
  const org = await Organization.findById(orgId).lean();
  const user = await User.findById(userId).lean();
  if (!user) throw unauthorized('Account no longer exists');
  return {
    id: user._id.toString(),
    userId: user._id.toString(),
    name: user.name,
    email: user.email,
    role: user.role,
    orgId: user.orgId.toString(),
    supplierId: user.supplierId?.toString(),
    currency: org?.settings?.currency ?? 'INR',
    blindReceiving: org?.settings?.blindReceiving ?? false,
    warehouseCanSeePrices: org?.settings?.warehouseCanSeePrices ?? false,
    requireDriverSignatureOrReason: org?.settings?.requireDriverSignatureOrReason ?? true,
    minDeliveryPhotos: org?.settings?.minDeliveryPhotos ?? 1,
  };
}

export async function inviteUser(
  orgId: string,
  input: {
    name: string;
    email: string;
    password: string;
    role: UserRole;
    supplierId?: string;
  },
) {
  const existing = await User.findOne({ email: input.email.toLowerCase() });
  if (existing) {
    throw conflict('User email already exists');
  }

  if (input.role === 'Supplier') {
    if (!input.supplierId) {
      throw badRequest('supplierId is required when inviting a Supplier user');
    }
    const supplier = await Supplier.findOne({ _id: input.supplierId, orgId });
    if (!supplier) {
      throw notFound('Supplier');
    }
  }

  const passwordHash = await bcrypt.hash(input.password, 10);
  const user = await User.create({
    name: input.name,
    email: input.email.toLowerCase(),
    passwordHash,
    role: input.role,
    orgId,
    supplierId: input.supplierId,
  });

  return {
    id: user._id.toString(),
    name: user.name,
    email: user.email,
    role: user.role,
    orgId: user.orgId.toString(),
    supplierId: user.supplierId?.toString(),
  };
}

export async function createInviteToken(
  orgId: string,
  createdBy: string,
  input: {
    email: string;
    role: UserRole;
    supplierId?: string;
  },
) {
  const existing = await User.findOne({ email: input.email.toLowerCase() });
  if (existing) {
    throw conflict('An account with this email already exists');
  }

  if (input.role === 'Supplier') {
    if (!input.supplierId) {
      throw badRequest('supplierId is required when inviting a Supplier user');
    }
    const supplier = await Supplier.findOne({ _id: input.supplierId, orgId });
    if (!supplier) {
      throw notFound('Supplier');
    }
  }

  const rawToken = generateOpaqueToken(32);
  const expiresAt = new Date(Date.now() + INVITE_TTL_MS);

  await InviteToken.create({
    orgId,
    email: input.email.toLowerCase(),
    role: input.role,
    supplierId: input.supplierId,
    tokenHash: sha256(rawToken),
    expiresAt,
    createdBy,
  });

  return {
    inviteToken: rawToken,
    email: input.email.toLowerCase(),
    role: input.role,
    expiresAt: expiresAt.toISOString(),
  };
}
