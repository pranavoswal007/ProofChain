import crypto from 'crypto';
import { connectDB, disconnectDB } from '../config/db';
import {
  AnalyticsCache,
  AnchorBatch,
  AnchorKey,
  AnomalyDismissal,
  Dispute,
  DistributedLock,
  EmailOutbox,
  Event,
  Evidence,
  EvidencePack,
  InviteToken,
  MagicLinkToken,
  Migration,
  MutableNote,
  Notification,
  Organization,
  Party,
  PurchaseOrder,
  RateLimitBucket,
  RefreshToken,
  ScheduledJob,
  SecurityEvent,
  Shipment,
  Supplier,
  SupplierAccessLog,
  SupplierSession,
  TamperBackup,
  User,
} from '../models';
import { migrateFaultParty } from '../scripts/migrateFaultParty';

export interface MigrationDefinition {
  version: string;
  name: string;
  preview: () => Promise<string>;
  up: () => Promise<string>;
}

function migrationChecksum(version: string, name: string): string {
  return crypto.createHash('sha256').update(`${version}:${name}`).digest('hex');
}

export const MIGRATIONS: MigrationDefinition[] = [
  {
    version: '001',
    name: '001_fault_party_backfill',
    async preview() {
      const pendingCount = await Dispute.countDocuments({
        status: 'Resolved',
        resolution: { $exists: true },
        $or: [{ 'resolution.faultParty': { $exists: false } }, { 'resolution.faultParty': null }],
      });
      return `Would backfill resolution.faultParty='unattributed' on ${pendingCount} legacy resolved dispute(s)`;
    },
    async up() {
      const res = await migrateFaultParty();
      return `Matched=${res.matchedCount}, Modified=${res.modifiedCount}`;
    },
  },
  {
    version: '002',
    name: '002_sync_production_indexes',
    async preview() {
      return 'Would synchronize MongoDB indexes across all 26 Mongoose models (non-destructive)';
    },
    async up() {
      const models = [
        Organization,
        User,
        Supplier,
        PurchaseOrder,
        Shipment,
        Evidence,
        Dispute,
        Event,
        SecurityEvent,
        MagicLinkToken,
        RefreshToken,
        InviteToken,
        SupplierSession,
        SupplierAccessLog,
        RateLimitBucket,
        DistributedLock,
        ScheduledJob,
        EvidencePack,
        TamperBackup,
        Party,
        MutableNote,
        Notification,
        EmailOutbox,
        AnchorKey,
        AnchorBatch,
        AnomalyDismissal,
        AnalyticsCache,
        Migration,
      ];
      await Promise.all(models.map((m) => m.syncIndexes()));
      return `Synchronized indexes across ${models.length} collections`;
    },
  },
];

export interface RunMigrationsResult {
  dryRun: boolean;
  applied: Array<{ version: string; name: string; detail: string }>;
  skipped: Array<{ version: string; name: string }>;
}

/**
 * Executes pending database migrations in version order and records them idempotently
 * in the `migrations` collection. When `dryRun=true`, reports pending changes without mutating DB state.
 */
export async function runMigrations(
  options: { dryRun?: boolean } = {},
): Promise<RunMigrationsResult> {
  const dryRun = Boolean(options.dryRun);
  const existing = await Migration.find().lean();
  const appliedVersions = new Set(existing.map((m) => m.version));

  const applied: Array<{ version: string; name: string; detail: string }> = [];
  const skipped: Array<{ version: string; name: string }> = [];

  for (const mig of MIGRATIONS) {
    if (appliedVersions.has(mig.version)) {
      skipped.push({ version: mig.version, name: mig.name });
      continue;
    }

    if (dryRun) {
      const detail = await mig.preview();
      applied.push({ version: mig.version, name: mig.name, detail });
      continue;
    }

    const detail = await mig.up();
    await Migration.create({
      version: mig.version,
      name: mig.name,
      checksum: migrationChecksum(mig.version, mig.name),
      appliedAt: new Date(),
    });
    applied.push({ version: mig.version, name: mig.name, detail });
  }

  return { dryRun, applied, skipped };
}

async function runCli() {
  const dryRun = process.argv.includes('--dry-run');
  await connectDB();
  try {
    const res = await runMigrations({ dryRun });
    console.log(JSON.stringify(res, null, 2));
  } finally {
    await disconnectDB();
  }
}

if (require.main === module) {
  runCli().catch((err) => {
    console.error('[migrate] Failed:', err);
    process.exit(1);
  });
}
