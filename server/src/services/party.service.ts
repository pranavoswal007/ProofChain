import mongoose from 'mongoose';
import { MutableNote, Party, type IParty, type MutableNoteKind, type PartyKind } from '../models';
import { notFound } from '../utils/AppError';
import { sha256 } from '../utils/crypto';

export async function ensureUserParty(params: {
  orgId: mongoose.Types.ObjectId | string;
  userId: string;
  name: string;
  email?: string;
}): Promise<IParty> {
  if (!mongoose.isValidObjectId(params.userId)) {
    return ensureSystemParty({
      orgId: params.orgId,
      name: params.name || 'ProofChain System',
    });
  }
  const existing = await Party.findOne({
    orgId: params.orgId,
    kind: 'user',
    userId: params.userId,
  });
  if (existing) return existing;

  return Party.findOneAndUpdate(
    { orgId: params.orgId, kind: 'user', userId: params.userId },
    {
      $setOnInsert: {
        orgId: params.orgId,
        kind: 'user',
        userId: params.userId,
        name: params.name,
        ...(params.email ? { email: params.email.toLowerCase() } : {}),
      },
    },
    { upsert: true, new: true },
  );
}

export async function ensureSupplierParty(params: {
  orgId: mongoose.Types.ObjectId | string;
  supplierId: mongoose.Types.ObjectId | string;
  name: string;
  email?: string;
}): Promise<IParty> {
  const existing = await Party.findOne({
    orgId: params.orgId,
    kind: 'supplier',
    supplierId: params.supplierId,
  });
  if (existing) return existing;

  return Party.findOneAndUpdate(
    { orgId: params.orgId, kind: 'supplier', supplierId: params.supplierId },
    {
      $setOnInsert: {
        orgId: params.orgId,
        kind: 'supplier',
        supplierId: params.supplierId,
        name: params.name,
        ...(params.email ? { email: params.email.toLowerCase() } : {}),
      },
    },
    { upsert: true, new: true },
  );
}

export async function ensureSystemParty(params: {
  orgId: mongoose.Types.ObjectId | string;
  name: string;
}): Promise<IParty> {
  const existing = await Party.findOne({
    orgId: params.orgId,
    kind: 'system',
    name: params.name,
  });
  if (existing) return existing;
  return Party.create({
    orgId: params.orgId,
    kind: 'system',
    name: params.name,
  });
}

export async function createExternalParty(params: {
  orgId: mongoose.Types.ObjectId | string;
  kind: Extract<PartyKind, 'driver' | 'receiver' | 'supplier'>;
  name: string;
  email?: string;
  supplierId?: mongoose.Types.ObjectId | string;
}): Promise<IParty> {
  if (params.kind === 'supplier' && params.supplierId) {
    return ensureSupplierParty({
      orgId: params.orgId,
      supplierId: params.supplierId,
      name: params.name,
      email: params.email,
    });
  }
  return Party.create({
    orgId: params.orgId,
    kind: params.kind,
    name: params.name.trim(),
    ...(params.email ? { email: params.email.trim().toLowerCase() } : {}),
    ...(params.supplierId ? { supplierId: params.supplierId } : {}),
  });
}

/**
 * GDPR / PII Erasure: removes all personally identifying attributes from the mutable Party record
 * and marks authored free-text notes redacted without mutating the HMAC-chained Event ledger.
 */
export async function erasePartyPii(orgId: string, partyId: string) {
  const party = await Party.findOne({ _id: partyId, orgId });
  if (!party) throw notFound('Party');

  const now = new Date();
  party.name = '[PII Erased]';
  party.email = undefined;
  party.erasedAt = now;
  await party.save();

  await MutableNote.updateMany(
    { orgId, partyId: party._id },
    { $set: { body: '[Redacted per PII erasure]', erasedAt: now } },
  );

  return party;
}

export async function createMutableNote(params: {
  orgId: mongoose.Types.ObjectId | string;
  poId: mongoose.Types.ObjectId | string;
  disputeId?: mongoose.Types.ObjectId | string;
  shipmentId?: mongoose.Types.ObjectId | string;
  partyId?: mongoose.Types.ObjectId | string;
  kind: MutableNoteKind;
  visibility?: 'internal' | 'shared';
  body: string;
}) {
  const trimmed = params.body.trim();
  const contentSha256 = sha256(trimmed);
  return MutableNote.create({
    orgId: params.orgId,
    poId: params.poId,
    ...(params.disputeId ? { disputeId: params.disputeId } : {}),
    ...(params.shipmentId ? { shipmentId: params.shipmentId } : {}),
    ...(params.partyId ? { partyId: params.partyId } : {}),
    kind: params.kind,
    visibility: params.visibility ?? 'internal',
    body: trimmed,
    contentSha256,
  });
}
