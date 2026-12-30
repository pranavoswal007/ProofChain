import { connectDB, disconnectDB } from '../config/db';
import { Dispute } from '../models';

/**
 * Backfills `resolution.faultParty = 'unattributed'` on legacy resolved disputes
 * created prior to Phase 4 Checkpoint A2. Excluded from supplier scorecards.
 */
export async function migrateFaultParty(orgId?: string): Promise<{
  matchedCount: number;
  modifiedCount: number;
}> {
  const filter: Record<string, unknown> = {
    status: 'Resolved',
    resolution: { $exists: true },
    $or: [{ 'resolution.faultParty': { $exists: false } }, { 'resolution.faultParty': null }],
  };
  if (orgId) {
    filter.orgId = orgId;
  }

  const res = await Dispute.updateMany(filter, {
    $set: { 'resolution.faultParty': 'unattributed' },
  });

  return {
    matchedCount: res.matchedCount ?? 0,
    modifiedCount: res.modifiedCount ?? 0,
  };
}

async function runCli() {
  await connectDB();
  const result = await migrateFaultParty();
  console.log(
    `[migrateFaultParty] Matched=${result.matchedCount}, Modified=${result.modifiedCount}`,
  );
  await disconnectDB();
}

if (require.main === module) {
  runCli().catch((err) => {
    console.error('[migrateFaultParty] Failed:', err);
    process.exit(1);
  });
}
