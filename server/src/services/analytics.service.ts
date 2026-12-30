import mongoose from 'mongoose';
import {
  AnomalyDismissal,
  DEFAULT_SCORECARD_WEIGHTS,
  Dispute,
  Event,
  Evidence,
  Organization,
  PurchaseOrder,
  Shipment,
  Supplier,
  type IOrganization,
  type IScorecardWeights,
  type UserRole,
} from '../models';
import { forbidden, notFound } from '../utils/AppError';
import { getOrComputeAnalyticsCache, invalidateOrgAnalyticsCache } from './analyticsCache.service';

export interface ScoreComponentBreakdown {
  key: keyof IScorecardWeights;
  label: string;
  available: boolean;
  observationCount: number;
  rawScore: number | null;
  shrunkScore: number | null;
  orgMean: number | null;
  baseWeight: number;
  effectiveWeight: number;
  peerCount: number;
  shrinkageApplied: boolean;
}

export interface SupplierScorecardResult {
  supplierId: string;
  supplierName: string;
  currency: string;
  insufficientData: boolean;
  insufficientReason: string | null;
  score: number | null;
  closedPosCount: number;
  totalOrderedUnits: number;
  supplierFaultDisputedPosCount: number;
  supplierFaultDisputesCount: number;
  pendingAttributionCount: number;
  excludedDisputesCount: number;
  shrinkageK: number;
  minClosedPos: number;
  baselineStatus: 'org_baseline_active' | 'no org baseline yet';
  weightsFallbackUsed: boolean;
  components: Record<keyof IScorecardWeights, ScoreComponentBreakdown>;
  bounds: {
    worstDisputeRate: number;
    bestResponseHours: number;
    worstResponseHours: number;
    bestResolutionHours: number;
    worstResolutionHours: number;
  };
  disputes: Array<{
    _id: string;
    poNumber: string;
    status: string;
    financialImpact: number;
    faultParty: string;
    resolutionType: string | null;
    countsAgainstScore: boolean;
    createdAt: string;
  }>;
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

/**
 * Validates scorecardWeights both on write (org.routes) and read (here),
 * falling back to defaults and logging a warning if stored weights are corrupted.
 */
export function resolveValidatedScorecardSettings(
  org: Pick<IOrganization, '_id' | 'settings'> | null,
) {
  const s = org?.settings;
  const rawW = s?.scorecardWeights;
  let weights: IScorecardWeights = { ...DEFAULT_SCORECARD_WEIGHTS };
  let weightsFallbackUsed = false;

  if (rawW) {
    const vals = [
      rawW.accuracy,
      rawW.disputeRate,
      rawW.responseTime,
      rawW.resolutionTime,
      rawW.evidenceCooperation,
    ];
    const allValidInts = vals.every((n) => typeof n === 'number' && Number.isInteger(n) && n >= 0);
    const sum = allValidInts ? vals.reduce((a, b) => a + b, 0) : -1;
    if (allValidInts && sum === 100) {
      weights = {
        accuracy: rawW.accuracy,
        disputeRate: rawW.disputeRate,
        responseTime: rawW.responseTime,
        resolutionTime: rawW.resolutionTime,
        evidenceCooperation: rawW.evidenceCooperation,
      };
    } else {
      console.warn(
        `[Analytics] Invalid stored scorecardWeights for org ${org?._id?.toString() ?? 'unknown'} (sum=${sum}); falling back to defaults`,
      );
      weightsFallbackUsed = true;
    }
  }

  return {
    weights,
    weightsFallbackUsed,
    shrinkageK: s?.scorecardShrinkageK ?? 10,
    minClosedPos: s?.scorecardMinClosedPos ?? 5,
    worstDisputeRate: s?.scorecardWorstDisputeRate ?? 0.25,
    bestResponseHours: s?.scorecardBestResponseHours ?? 4,
    worstResponseHours: s?.scorecardWorstResponseHours ?? 72,
    bestResolutionHours: s?.scorecardBestResolutionHours ?? 24,
    worstResolutionHours: s?.scorecardWorstResolutionHours ?? 168,
    currency: s?.currency ?? 'INR',
    timezone: s?.timezone ?? 'Asia/Kolkata',
  };
}

function mapLowerBetterLinear(avg: number, best: number, worst: number): number {
  if (avg <= best) return 100;
  if (avg >= worst || worst <= best) return 0;
  return clamp(((worst - avg) / (worst - best)) * 100, 0, 100);
}

function buildDateRangeFilter(from?: Date, to?: Date): Record<string, Date> | undefined {
  if (!from && !to) return undefined;
  const r: Record<string, Date> = {};
  if (from) r.$gte = from;
  if (to) r.$lte = to;
  return r;
}

function assertAnalyticsRole(role: UserRole): void {
  if (role !== 'Admin' && role !== 'Manager') {
    throw forbidden('Analytics endpoints are restricted to Admin and Manager roles');
  }
}

export async function getAnalyticsOverview(params: {
  orgId: string;
  role: UserRole;
  from?: Date;
  to?: Date;
  supplierId?: string;
}) {
  assertAnalyticsRole(params.role);

  const queryParams = {
    from: params.from?.toISOString() ?? null,
    to: params.to?.toISOString() ?? null,
    supplierId: params.supplierId ?? null,
  };

  const { data } = await getOrComputeAnalyticsCache({
    orgId: params.orgId,
    role: params.role,
    endpoint: 'overview',
    query: queryParams,
    compute: async () => {
      const orgObjId = new mongoose.Types.ObjectId(params.orgId);
      const org = await Organization.findById(orgObjId)
        .select('name settings.currency settings.timezone')
        .lean();
      if (!org) throw notFound('Organization');

      const currency = org.settings?.currency ?? 'INR';
      const timezone = org.settings?.timezone || 'Asia/Kolkata';
      const now = new Date();
      const dateRange = buildDateRangeFilter(params.from, params.to);

      const disputeMatch: Record<string, unknown> = { orgId: orgObjId };
      const poMatch: Record<string, unknown> = { orgId: orgObjId };
      if (params.supplierId) {
        const supObjId = new mongoose.Types.ObjectId(params.supplierId);
        disputeMatch.supplierId = supObjId;
        poMatch.supplierId = supObjId;
      }
      if (dateRange) {
        disputeMatch.createdAt = dateRange;
        poMatch.createdAt = dateRange;
      }

      const [disputeStats, holdStats, closedPoStats, buckets, topSkus] = await Promise.all([
        Dispute.aggregate([
          { $match: disputeMatch },
          {
            $group: {
              _id: null,
              totalDisputes: { $sum: 1 },
              openDisputes: {
                $sum: { $cond: [{ $ne: ['$status', 'Resolved'] }, 1, 0] },
              },
              slaBreachCount: {
                $sum: {
                  $cond: [
                    {
                      $or: [
                        { $eq: ['$status', 'Escalated'] },
                        {
                          $and: [{ $ne: ['$status', 'Resolved'] }, { $lt: ['$slaDeadline', now] }],
                        },
                      ],
                    },
                    1,
                    0,
                  ],
                },
              },
              resolutionHoursSum: {
                $sum: {
                  $cond: [
                    {
                      $and: [
                        { $eq: ['$status', 'Resolved'] },
                        { $gt: ['$resolution.resolvedAt', null] },
                      ],
                    },
                    {
                      $max: [
                        0,
                        {
                          $divide: [
                            { $subtract: ['$resolution.resolvedAt', '$createdAt'] },
                            3_600_000,
                          ],
                        },
                      ],
                    },
                    0,
                  ],
                },
              },
              resolutionCount: {
                $sum: {
                  $cond: [
                    {
                      $and: [
                        { $eq: ['$status', 'Resolved'] },
                        { $gt: ['$resolution.resolvedAt', null] },
                      ],
                    },
                    1,
                    0,
                  ],
                },
              },
              responseHoursSum: {
                $sum: {
                  $cond: [
                    { $gt: ['$supplierResponse.respondedAt', null] },
                    {
                      $max: [
                        0,
                        {
                          $divide: [
                            {
                              $subtract: [
                                '$supplierResponse.respondedAt',
                                { $ifNull: ['$notifiedAt', '$createdAt'] },
                              ],
                            },
                            3_600_000,
                          ],
                        },
                      ],
                    },
                    0,
                  ],
                },
              },
              responseCount: {
                $sum: { $cond: [{ $gt: ['$supplierResponse.respondedAt', null] }, 1, 0] },
              },
            },
          },
        ]),
        PurchaseOrder.aggregate([
          { $match: { ...poMatch, 'paymentHold.active': true } },
          {
            $group: {
              _id: null,
              moneyAtRiskMinor: { $sum: { $ifNull: ['$paymentHold.heldAmount', 0] } },
            },
          },
        ]),
        PurchaseOrder.aggregate([
          { $match: { ...poMatch, status: 'Closed' } },
          {
            $project: {
              orderedUnits: { $sum: '$lineItems.orderedQty' },
            },
          },
          {
            $group: {
              _id: null,
              closedPoIds: { $push: '$_id' },
              totalOrderedUnits: { $sum: '$orderedUnits' },
              closedPosCount: { $sum: 1 },
            },
          },
        ]),
        Dispute.aggregate([
          { $match: disputeMatch },
          {
            $group: {
              _id: {
                $dateToString: {
                  format: '%Y-%m-%d',
                  date: '$createdAt',
                  timezone,
                },
              },
              count: { $sum: 1 },
              totalImpactMinor: {
                $sum: {
                  $cond: [
                    { $gt: ['$financialImpactInclTax', 0] },
                    '$financialImpactInclTax',
                    '$financialImpact',
                  ],
                },
              },
            },
          },
          { $sort: { _id: 1 } },
        ]),
        Dispute.aggregate([
          { $match: disputeMatch },
          { $unwind: '$discrepancies' },
          {
            $group: {
              _id: '$discrepancies.sku',
              name: { $first: '$discrepancies.name' },
              discrepancyQty: { $sum: { $abs: '$discrepancies.discrepancyQty' } },
              disputeCount: { $sum: 1 },
              totalImpactMinor: { $sum: '$discrepancies.financialImpact' },
            },
          },
          { $sort: { disputeCount: -1, totalImpactMinor: -1 } },
          { $limit: 10 },
        ]),
      ]);

      const closedPoIds: mongoose.Types.ObjectId[] = closedPoStats[0]?.closedPoIds ?? [];
      const totalOrderedUnits: number = closedPoStats[0]?.totalOrderedUnits ?? 0;
      let lostUnitsOnClosedPos = 0;

      if (closedPoIds.length > 0 && totalOrderedUnits > 0) {
        const closedLostAgg = await Dispute.aggregate([
          {
            $match: {
              orgId: orgObjId,
              poId: { $in: closedPoIds },
              status: 'Resolved',
              'resolution.faultParty': 'supplier',
              'resolution.type': { $ne: 'rejected' },
            },
          },
          { $unwind: '$discrepancies' },
          {
            $group: {
              _id: null,
              lostUnits: {
                $sum: {
                  $cond: [
                    { $in: ['$discrepancies.classification', ['shortage', 'damaged']] },
                    { $abs: '$discrepancies.discrepancyQty' },
                    0,
                  ],
                },
              },
            },
          },
        ]);
        lostUnitsOnClosedPos = closedLostAgg[0]?.lostUnits ?? 0;
      }

      const ds = disputeStats[0];
      const fulfilmentAccuracyPct =
        totalOrderedUnits > 0
          ? round2(
              clamp(((totalOrderedUnits - lostUnitsOnClosedPos) / totalOrderedUnits) * 100, 0, 100),
            )
          : null;

      return {
        currency,
        timezone,
        openDisputes: ds?.openDisputes ?? 0,
        totalDisputes: ds?.totalDisputes ?? 0,
        moneyAtRiskMinor: holdStats[0]?.moneyAtRiskMinor ?? 0,
        avgResolutionHours:
          ds && ds.resolutionCount > 0 ? round2(ds.resolutionHoursSum / ds.resolutionCount) : null,
        avgSupplierResponseHours:
          ds && ds.responseCount > 0 ? round2(ds.responseHoursSum / ds.responseCount) : null,
        fulfilmentAccuracyPct,
        closedPosCount: closedPoStats[0]?.closedPosCount ?? 0,
        slaBreachCount: ds?.slaBreachCount ?? 0,
        disputesOverTime: buckets.map((b) => ({
          date: String(b._id),
          count: Number(b.count),
          totalImpactMinor: Number(b.totalImpactMinor),
        })),
        topProblematicSkus: topSkus.map((s) => ({
          sku: String(s._id),
          name: String(s.name ?? s._id),
          discrepancyQty: Number(s.discrepancyQty),
          disputeCount: Number(s.disputeCount),
          totalImpactMinor: Number(s.totalImpactMinor),
        })),
      };
    },
  });

  return data;
}

interface RawSupplierStats {
  supplierId: string;
  supplierName: string;
  closedPosCount: number;
  totalOrderedUnits: number;
  supplierFaultDisputedPosCount: number;
  supplierFaultDisputesCount: number;
  supplierFaultLostUnits: number;
  pendingAttributionCount: number;
  excludedDisputesCount: number;
  responseObsCount: number;
  avgResponseHours: number | null;
  resolutionObsCount: number;
  avgResolutionHours: number | null;
  notifiedDisputesCount: number;
  evidenceCoopUploadsCount: number;
  disputes: SupplierScorecardResult['disputes'];
}

async function computeAllSupplierScorecards(params: {
  orgId: string;
  from?: Date;
  to?: Date;
  targetSupplierId?: string;
}): Promise<SupplierScorecardResult[]> {
  const orgObjId = new mongoose.Types.ObjectId(params.orgId);
  const org = await Organization.findById(orgObjId).lean();
  if (!org) throw notFound('Organization');

  const cfg = resolveValidatedScorecardSettings(org);
  const dateRange = buildDateRangeFilter(params.from, params.to);

  const poMatch: Record<string, unknown> = { orgId: orgObjId, status: 'Closed' };
  if (dateRange) poMatch.createdAt = dateRange;

  const [suppliers, closedPoAgg, supplierUploads] = await Promise.all([
    Supplier.find({ orgId: orgObjId }).select('_id name').lean(),
    PurchaseOrder.aggregate([
      { $match: poMatch },
      {
        $project: {
          supplierId: 1,
          poNumber: 1,
          orderedUnits: { $sum: '$lineItems.orderedQty' },
        },
      },
      {
        $group: {
          _id: '$supplierId',
          closedPosCount: { $sum: 1 },
          totalOrderedUnits: { $sum: '$orderedUnits' },
          closedPoIds: { $push: '$_id' },
        },
      },
    ]),
    Evidence.find({ orgId: orgObjId, uploadedByRole: 'Supplier', voidedAt: { $exists: false } })
      .select('shipmentId')
      .lean(),
  ]);

  const poAggBySupplier = new Map<
    string,
    { closedPosCount: number; totalOrderedUnits: number; closedPoIds: mongoose.Types.ObjectId[] }
  >();
  const allClosedPoIds: mongoose.Types.ObjectId[] = [];
  for (const row of closedPoAgg) {
    const sid = row._id.toString();
    poAggBySupplier.set(sid, {
      closedPosCount: row.closedPosCount,
      totalOrderedUnits: row.totalOrderedUnits,
      closedPoIds: row.closedPoIds,
    });
    allClosedPoIds.push(...row.closedPoIds);
  }

  // Fetch shipments that received supplier evidence uploads cleanly
  const uploadedShipmentIds = supplierUploads.map((e) => e.shipmentId);
  const uploadedShipments =
    uploadedShipmentIds.length > 0
      ? await Shipment.find({ _id: { $in: uploadedShipmentIds }, orgId: orgObjId })
          .select('_id poId')
          .lean()
      : [];
  const uploadedShipmentObjIds = uploadedShipments.map((s) => s._id);
  const uploadedPoObjIds = uploadedShipments.map((s) => s.poId);

  const targetSupPoIds = params.targetSupplierId
    ? (poAggBySupplier.get(params.targetSupplierId)?.closedPoIds ?? [])
    : [];

  const [disputeAggRows, targetRecentDisputes] =
    allClosedPoIds.length > 0
      ? await Promise.all([
          Dispute.aggregate<{
            _id: mongoose.Types.ObjectId;
            pendingAttributionCount: number;
            excludedDisputesCount: number;
            supplierFaultDisputesCount: number;
            faultPoIds: mongoose.Types.ObjectId[];
            supplierFaultLostUnits: number;
            responseHoursSum: number;
            responseObsCount: number;
            resolutionHoursSum: number;
            resolutionObsCount: number;
            notifiedDisputesCount: number;
            evidenceCoopUploadsCount: number;
          }>([
            { $match: { orgId: orgObjId, poId: { $in: allClosedPoIds } } },
            {
              $project: {
                supplierId: 1,
                poId: 1,
                shipmentId: 1,
                status: 1,
                countsAgainstScore: {
                  $and: [
                    { $eq: ['$status', 'Resolved'] },
                    { $eq: [{ $ifNull: ['$resolution.faultParty', 'unattributed'] }, 'supplier'] },
                    { $ne: ['$resolution.type', 'rejected'] },
                  ],
                },
                lostUnits: {
                  $reduce: {
                    input: { $ifNull: ['$discrepancies', []] },
                    initialValue: 0,
                    in: {
                      $add: [
                        '$$value',
                        {
                          $cond: [
                            { $in: ['$$this.classification', ['shortage', 'damaged']] },
                            { $abs: { $ifNull: ['$$this.discrepancyQty', 0] } },
                            0,
                          ],
                        },
                      ],
                    },
                  },
                },
                respHours: {
                  $cond: [
                    { $gt: ['$supplierResponse.respondedAt', null] },
                    {
                      $max: [
                        0,
                        {
                          $divide: [
                            {
                              $subtract: [
                                '$supplierResponse.respondedAt',
                                { $ifNull: ['$notifiedAt', '$createdAt'] },
                              ],
                            },
                            3_600_000,
                          ],
                        },
                      ],
                    },
                    null,
                  ],
                },
                resHours: {
                  $cond: [
                    { $gt: ['$resolution.resolvedAt', null] },
                    {
                      $max: [
                        0,
                        {
                          $divide: [
                            { $subtract: ['$resolution.resolvedAt', '$createdAt'] },
                            3_600_000,
                          ],
                        },
                      ],
                    },
                    null,
                  ],
                },
                wasNotified: {
                  $or: [
                    { $gt: ['$notifiedAt', null] },
                    { $gt: ['$supplierResponse.respondedAt', null] },
                    { $ne: [{ $ifNull: ['$resolution.type', null] }, null] },
                  ],
                },
                hasSupUpload: {
                  $or: [
                    { $in: ['$shipmentId', uploadedShipmentObjIds] },
                    { $in: ['$poId', uploadedPoObjIds] },
                  ],
                },
              },
            },
            {
              $group: {
                _id: '$supplierId',
                pendingAttributionCount: {
                  $sum: { $cond: [{ $ne: ['$status', 'Resolved'] }, 1, 0] },
                },
                excludedDisputesCount: {
                  $sum: {
                    $cond: [
                      {
                        $and: [{ $eq: ['$status', 'Resolved'] }, { $not: ['$countsAgainstScore'] }],
                      },
                      1,
                      0,
                    ],
                  },
                },
                supplierFaultDisputesCount: {
                  $sum: { $cond: ['$countsAgainstScore', 1, 0] },
                },
                faultPoIds: {
                  $addToSet: { $cond: ['$countsAgainstScore', '$poId', '$$REMOVE'] },
                },
                supplierFaultLostUnits: {
                  $sum: { $cond: ['$countsAgainstScore', '$lostUnits', 0] },
                },
                responseHoursSum: {
                  $sum: {
                    $cond: [
                      { $and: ['$countsAgainstScore', { $ne: ['$respHours', null] }] },
                      '$respHours',
                      0,
                    ],
                  },
                },
                responseObsCount: {
                  $sum: {
                    $cond: [{ $and: ['$countsAgainstScore', { $ne: ['$respHours', null] }] }, 1, 0],
                  },
                },
                resolutionHoursSum: {
                  $sum: {
                    $cond: [
                      { $and: ['$countsAgainstScore', { $ne: ['$resHours', null] }] },
                      '$resHours',
                      0,
                    ],
                  },
                },
                resolutionObsCount: {
                  $sum: {
                    $cond: [{ $and: ['$countsAgainstScore', { $ne: ['$resHours', null] }] }, 1, 0],
                  },
                },
                notifiedDisputesCount: {
                  $sum: { $cond: [{ $and: ['$countsAgainstScore', '$wasNotified'] }, 1, 0] },
                },
                evidenceCoopUploadsCount: {
                  $sum: {
                    $cond: [
                      { $and: ['$countsAgainstScore', '$wasNotified', '$hasSupUpload'] },
                      1,
                      0,
                    ],
                  },
                },
              },
            },
          ]),
          params.targetSupplierId && targetSupPoIds.length > 0
            ? Dispute.find({
                orgId: orgObjId,
                supplierId: new mongoose.Types.ObjectId(params.targetSupplierId),
                poId: { $in: targetSupPoIds },
              })
                .populate('poId', 'poNumber')
                .select('_id poId status financialImpact resolution createdAt')
                .sort({ createdAt: -1 })
                .limit(50)
                .lean()
            : Promise.resolve([]),
        ])
      : [[], []];

  const statsBySup = new Map(disputeAggRows.map((r) => [r._id.toString(), r]));
  const targetMappedDisputes: SupplierScorecardResult['disputes'] = targetRecentDisputes.map(
    (d) => {
      const poRef = d.poId as { _id?: mongoose.Types.ObjectId; poNumber?: string } | null;
      const faultParty = d.resolution?.faultParty ?? 'unattributed';
      const resType = d.resolution?.type ?? null;
      const countsAgainstScore =
        d.status === 'Resolved' && faultParty === 'supplier' && resType !== 'rejected';
      return {
        _id: d._id.toString(),
        poNumber: poRef?.poNumber ?? 'PO',
        status: d.status,
        financialImpact: d.financialImpact,
        faultParty,
        resolutionType: resType,
        countsAgainstScore,
        createdAt: d.createdAt.toISOString(),
      };
    },
  );

  const rawBySupplier = new Map<string, RawSupplierStats>();
  for (const sup of suppliers) {
    const sid = sup._id.toString();
    const poStats = poAggBySupplier.get(sid);
    const closedPosCount = poStats?.closedPosCount ?? 0;
    const totalOrderedUnits = poStats?.totalOrderedUnits ?? 0;
    const agg = statsBySup.get(sid);
    const responseObsCount = agg?.responseObsCount ?? 0;
    const resolutionObsCount = agg?.resolutionObsCount ?? 0;

    rawBySupplier.set(sid, {
      supplierId: sid,
      supplierName: sup.name,
      closedPosCount,
      totalOrderedUnits,
      supplierFaultDisputedPosCount: agg?.faultPoIds?.length ?? 0,
      supplierFaultDisputesCount: agg?.supplierFaultDisputesCount ?? 0,
      supplierFaultLostUnits: agg?.supplierFaultLostUnits ?? 0,
      pendingAttributionCount: agg?.pendingAttributionCount ?? 0,
      excludedDisputesCount: agg?.excludedDisputesCount ?? 0,
      responseObsCount,
      avgResponseHours: responseObsCount > 0 ? agg!.responseHoursSum / responseObsCount : null,
      resolutionObsCount,
      avgResolutionHours:
        resolutionObsCount > 0 ? agg!.resolutionHoursSum / resolutionObsCount : null,
      notifiedDisputesCount: agg?.notifiedDisputesCount ?? 0,
      evidenceCoopUploadsCount: agg?.evidenceCoopUploadsCount ?? 0,
      disputes: params.targetSupplierId === sid ? targetMappedDisputes : [],
    });
  }

  // Build qualifying peer pools per component (strictly >= minClosedPos closed POs)
  type RawCompScores = Record<
    keyof IScorecardWeights,
    { raw: number | null; obsCount: number; available: boolean }
  >;
  const rawScoresBySupplier = new Map<string, RawCompScores>();
  const peerPools: Record<keyof IScorecardWeights, number[]> = {
    accuracy: [],
    disputeRate: [],
    responseTime: [],
    resolutionTime: [],
    evidenceCooperation: [],
  };

  for (const [sid, stats] of rawBySupplier.entries()) {
    const accAvail = stats.closedPosCount > 0 && stats.totalOrderedUnits > 0;
    const accRaw = accAvail
      ? clamp(
          ((stats.totalOrderedUnits - stats.supplierFaultLostUnits) / stats.totalOrderedUnits) *
            100,
          0,
          100,
        )
      : null;

    const drAvail = stats.closedPosCount > 0;
    const drRaw = drAvail
      ? mapLowerBetterLinear(
          stats.supplierFaultDisputedPosCount / stats.closedPosCount,
          0,
          cfg.worstDisputeRate,
        )
      : null;

    const respAvail = stats.responseObsCount > 0 && stats.avgResponseHours !== null;
    const respRaw = respAvail
      ? mapLowerBetterLinear(stats.avgResponseHours!, cfg.bestResponseHours, cfg.worstResponseHours)
      : null;

    const resAvail = stats.resolutionObsCount > 0 && stats.avgResolutionHours !== null;
    const resRaw = resAvail
      ? mapLowerBetterLinear(
          stats.avgResolutionHours!,
          cfg.bestResolutionHours,
          cfg.worstResolutionHours,
        )
      : null;

    const coopAvail = stats.notifiedDisputesCount > 0;
    const coopRaw = coopAvail
      ? clamp((stats.evidenceCoopUploadsCount / stats.notifiedDisputesCount) * 100, 0, 100)
      : null;

    const comps: RawCompScores = {
      accuracy: { raw: accRaw, obsCount: stats.closedPosCount, available: accAvail },
      disputeRate: { raw: drRaw, obsCount: stats.closedPosCount, available: drAvail },
      responseTime: { raw: respRaw, obsCount: stats.responseObsCount, available: respAvail },
      resolutionTime: { raw: resRaw, obsCount: stats.resolutionObsCount, available: resAvail },
      evidenceCooperation: {
        raw: coopRaw,
        obsCount: stats.notifiedDisputesCount,
        available: coopAvail,
      },
    };
    rawScoresBySupplier.set(sid, comps);

    if (stats.closedPosCount >= cfg.minClosedPos) {
      (Object.keys(peerPools) as Array<keyof IScorecardWeights>).forEach((k) => {
        if (comps[k].available && comps[k].raw !== null) {
          peerPools[k].push(comps[k].raw!);
        }
      });
    }
  }

  // Per-component orgMean ONLY when >= 5 qualifying peers exist
  const orgMeans: Record<keyof IScorecardWeights, { mean: number | null; peerCount: number }> = {
    accuracy: { mean: null, peerCount: peerPools.accuracy.length },
    disputeRate: { mean: null, peerCount: peerPools.disputeRate.length },
    responseTime: { mean: null, peerCount: peerPools.responseTime.length },
    resolutionTime: { mean: null, peerCount: peerPools.resolutionTime.length },
    evidenceCooperation: { mean: null, peerCount: peerPools.evidenceCooperation.length },
  };
  (Object.keys(orgMeans) as Array<keyof IScorecardWeights>).forEach((k) => {
    const arr = peerPools[k];
    if (arr.length >= 5) {
      orgMeans[k].mean = arr.reduce((a, b) => a + b, 0) / arr.length;
    }
  });

  const qualifyingPeersOverall = [...rawBySupplier.values()].filter(
    (s) => s.closedPosCount >= cfg.minClosedPos,
  ).length;
  const baselineStatus: 'org_baseline_active' | 'no org baseline yet' =
    qualifyingPeersOverall >= 5 ? 'org_baseline_active' : 'no org baseline yet';

  const labels: Record<keyof IScorecardWeights, string> = {
    accuracy: 'Fulfilment Accuracy',
    disputeRate: 'Dispute Rate',
    responseTime: 'Supplier Response Time',
    resolutionTime: 'Resolution Time',
    evidenceCooperation: 'Evidence Cooperation',
  };

  const results: SupplierScorecardResult[] = [];
  for (const [sid, stats] of rawBySupplier.entries()) {
    if (params.targetSupplierId && sid !== params.targetSupplierId) continue;

    const rawComps = rawScoresBySupplier.get(sid)!;
    const isInsufficient = stats.closedPosCount < cfg.minClosedPos;

    const activeWeightSum = (Object.keys(cfg.weights) as Array<keyof IScorecardWeights>).reduce(
      (sum, k) => sum + (rawComps[k].available ? cfg.weights[k] : 0),
      0,
    );

    const componentsOut = {} as Record<keyof IScorecardWeights, ScoreComponentBreakdown>;
    let weightedComposite = 0;

    (Object.keys(cfg.weights) as Array<keyof IScorecardWeights>).forEach((k) => {
      const c = rawComps[k];
      const baseWeight = cfg.weights[k];
      const peerInfo = orgMeans[k];

      let shrunk: number | null = c.raw;
      let shrinkageApplied = false;
      if (c.available && c.raw !== null && peerInfo.mean !== null && cfg.shrinkageK > 0) {
        shrunk =
          (c.obsCount * c.raw + cfg.shrinkageK * peerInfo.mean) / (c.obsCount + cfg.shrinkageK);
        shrinkageApplied = true;
      }

      const effectiveWeight =
        c.available && activeWeightSum > 0 ? round2((baseWeight * 100) / activeWeightSum) : 0;

      if (c.available && shrunk !== null && activeWeightSum > 0) {
        weightedComposite += shrunk * (baseWeight / activeWeightSum);
      }

      componentsOut[k] = {
        key: k,
        label: labels[k],
        available: c.available,
        observationCount: c.obsCount,
        rawScore: c.raw !== null ? round2(c.raw) : null,
        shrunkScore: shrunk !== null ? round2(shrunk) : null,
        orgMean: peerInfo.mean !== null ? round2(peerInfo.mean) : null,
        baseWeight,
        effectiveWeight,
        peerCount: peerInfo.peerCount,
        shrinkageApplied,
      };
    });

    results.push({
      supplierId: sid,
      supplierName: stats.supplierName,
      currency: cfg.currency,
      insufficientData: isInsufficient,
      insufficientReason: isInsufficient
        ? `Insufficient data (${stats.closedPosCount}/${cfg.minClosedPos} closed POs required)`
        : null,
      score: isInsufficient || activeWeightSum === 0 ? null : round1(weightedComposite),
      closedPosCount: stats.closedPosCount,
      totalOrderedUnits: stats.totalOrderedUnits,
      supplierFaultDisputedPosCount: stats.supplierFaultDisputedPosCount,
      supplierFaultDisputesCount: stats.supplierFaultDisputesCount,
      pendingAttributionCount: stats.pendingAttributionCount,
      excludedDisputesCount: stats.excludedDisputesCount,
      shrinkageK: cfg.shrinkageK,
      minClosedPos: cfg.minClosedPos,
      baselineStatus,
      weightsFallbackUsed: cfg.weightsFallbackUsed,
      components: componentsOut,
      bounds: {
        worstDisputeRate: cfg.worstDisputeRate,
        bestResponseHours: cfg.bestResponseHours,
        worstResponseHours: cfg.worstResponseHours,
        bestResolutionHours: cfg.bestResolutionHours,
        worstResolutionHours: cfg.worstResolutionHours,
      },
      disputes: stats.disputes,
    });
  }

  return results.sort((a, b) => (b.score ?? -1) - (a.score ?? -1));
}

export async function getSuppliersRanking(params: {
  orgId: string;
  role: UserRole;
  from?: Date;
  to?: Date;
}) {
  assertAnalyticsRole(params.role);
  const { data } = await getOrComputeAnalyticsCache({
    orgId: params.orgId,
    role: params.role,
    endpoint: 'suppliers',
    query: { from: params.from?.toISOString() ?? null, to: params.to?.toISOString() ?? null },
    compute: () =>
      computeAllSupplierScorecards({
        orgId: params.orgId,
        from: params.from,
        to: params.to,
      }),
  });
  return data;
}

export async function getSupplierScorecardById(params: {
  orgId: string;
  role: UserRole;
  supplierId: string;
  from?: Date;
  to?: Date;
}) {
  assertAnalyticsRole(params.role);
  const { data } = await getOrComputeAnalyticsCache({
    orgId: params.orgId,
    role: params.role,
    endpoint: `scorecard:${params.supplierId}`,
    query: { from: params.from?.toISOString() ?? null, to: params.to?.toISOString() ?? null },
    compute: async () => {
      const list = await computeAllSupplierScorecards({
        orgId: params.orgId,
        from: params.from,
        to: params.to,
        targetSupplierId: params.supplierId,
      });
      if (list.length === 0) throw notFound('Supplier');
      return list[0]!;
    },
  });
  return data;
}

export async function getAnalyticsAnomalies(params: {
  orgId: string;
  role: UserRole;
  supplierId?: string;
  includeDismissed?: boolean;
  now?: Date;
}) {
  assertAnalyticsRole(params.role);

  const now = params.now ?? new Date();
  const { data } = await getOrComputeAnalyticsCache({
    orgId: params.orgId,
    role: params.role,
    endpoint: 'anomalies',
    query: {
      supplierId: params.supplierId ?? null,
      includeDismissed: Boolean(params.includeDismissed),
    },
    compute: async () => {
      const orgObjId = new mongoose.Types.ObjectId(params.orgId);
      const ninetyDaysAgo = new Date(now.getTime() - 90 * 86_400_000);
      const thirtyDaysAgo = new Date(now.getTime() - 30 * 86_400_000);

      const supFilter = params.supplierId
        ? { supplierId: new mongoose.Types.ObjectId(params.supplierId) }
        : {};

      const [skuRepeatAgg, spikeAgg, dupHashEvidences, lowPhotoEvents, suppliers, dismissals] =
        await Promise.all([
          // Rule 1: same SKU short >= 3 times by one supplier in 90 days
          Dispute.aggregate([
            { $match: { orgId: orgObjId, ...supFilter, createdAt: { $gte: ninetyDaysAgo } } },
            { $unwind: '$discrepancies' },
            { $match: { 'discrepancies.classification': 'shortage' } },
            {
              $group: {
                _id: { supplierId: '$supplierId', sku: '$discrepancies.sku' },
                count: { $sum: 1 },
                totalShortUnits: { $sum: { $abs: '$discrepancies.discrepancyQty' } },
                disputeIds: { $push: '$_id' },
              },
            },
            { $match: { count: { $gte: 3 } } },
          ]),
          // Rule 2: 30-day shortage count vs trailing 90-day daily rate (per supplier)
          Dispute.aggregate([
            { $match: { orgId: orgObjId, ...supFilter, createdAt: { $gte: ninetyDaysAgo } } },
            {
              $project: {
                supplierId: 1,
                createdAt: 1,
                hasShortage: {
                  $in: ['shortage', { $ifNull: ['$discrepancies.classification', []] }],
                },
              },
            },
            {
              $group: {
                _id: '$supplierId',
                total90: { $sum: { $cond: ['$hasShortage', 1, 0] } },
                recent30: {
                  $sum: {
                    $cond: [
                      { $and: ['$hasShortage', { $gte: ['$createdAt', thirtyDaysAgo] }] },
                      1,
                      0,
                    ],
                  },
                },
              },
            },
            { $match: { total90: { $gte: 5 }, recent30: { $gte: 2 } } },
          ]),
          // Rule 3: repeated DUPLICATE_HASH_OTHER_SHIPMENT flags per supplier
          Evidence.find({
            orgId: orgObjId,
            createdAt: { $gte: ninetyDaysAgo },
            'suspiciousFlags.code': 'DUPLICATE_HASH_OTHER_SHIPMENT',
            voidedAt: { $exists: false },
          })
            .select('_id shipmentId')
            .lean(),
          // Rule 4: repeated LOW_PHOTO_COUNT_EXPLAINED events
          Event.find({
            orgId: orgObjId,
            type: 'LOW_PHOTO_COUNT_EXPLAINED',
            createdAt: { $gte: ninetyDaysAgo },
          })
            .select('chainId shipmentId actor')
            .lean(),
          Supplier.find({ orgId: orgObjId }).select('_id name').lean(),
          AnomalyDismissal.find({ orgId: orgObjId }).lean(),
        ]);

      const supNameMap = new Map(suppliers.map((s) => [s._id.toString(), s.name]));
      const dismissalMap = new Map(dismissals.map((d) => [d.anomalyKey, d]));

      const anomalies: Array<{
        anomalyKey: string;
        type: string;
        severity: 'info' | 'warning';
        supplierId: string | null;
        supplierName: string | null;
        sku: string | null;
        summary: string;
        explanation: string;
        evidenceLinks: string[];
        dismissed: boolean;
        dismissReason: string | null;
        dismissedAt: string | null;
      }> = [];

      for (const row of skuRepeatAgg) {
        const sid = row._id.supplierId.toString();
        const sku = String(row._id.sku);
        const key = `REPEATED_SKU_SHORTAGE:${sid}:${sku}`;
        const dism = dismissalMap.get(key);
        anomalies.push({
          anomalyKey: key,
          type: 'REPEATED_SKU_SHORTAGE',
          severity: 'warning',
          supplierId: sid,
          supplierName: supNameMap.get(sid) ?? 'Supplier',
          sku,
          summary: `${sku} experienced ${row.count} shortages in 90 days (${supNameMap.get(sid) ?? 'Supplier'})`,
          explanation: `Threshold: >= 3 shortage occurrences on SKU ${sku} within trailing 90 days (${row.totalShortUnits} cumulative units). Indicator for operational review.`,
          evidenceLinks: (row.disputeIds as mongoose.Types.ObjectId[])
            .slice(0, 5)
            .map((id) => `/disputes/${id.toString()}`),
          dismissed: Boolean(dism),
          dismissReason: dism?.reason ?? null,
          dismissedAt: dism ? dism.dismissedAt.toISOString() : null,
        });
      }

      for (const row of spikeAgg) {
        const sid = row._id.toString();
        const rate30 = row.recent30 / 30;
        const rate90 = row.total90 / 90;
        if (rate90 > 0 && rate30 > rate90 * 2) {
          const key = `SHORTAGE_SPIKE_VS_BASELINE:${sid}`;
          const dism = dismissalMap.get(key);
          anomalies.push({
            anomalyKey: key,
            type: 'SHORTAGE_SPIKE_VS_BASELINE',
            severity: 'warning',
            supplierId: sid,
            supplierName: supNameMap.get(sid) ?? 'Supplier',
            sku: null,
            summary: `Recent 30-day shortage frequency exceeds 2x trailing 90-day baseline`,
            explanation: `Observed ${row.recent30} shortages in the last 30 days vs ${row.total90} across 90 days (${(rate30 / rate90).toFixed(1)}x trailing pace).`,
            evidenceLinks: [`/analytics/suppliers/${sid}`],
            dismissed: Boolean(dism),
            dismissReason: dism?.reason ?? null,
            dismissedAt: dism ? dism.dismissedAt.toISOString() : null,
          });
        }
      }

      if (dupHashEvidences.length >= 2) {
        const shipIds = dupHashEvidences.map((e) => e.shipmentId);
        const ships = await Shipment.find({ _id: { $in: shipIds } })
          .populate('poId', 'supplierId')
          .select('poId')
          .lean();
        const dupBySup = new Map<string, string[]>();
        for (const s of ships) {
          const poObj = s.poId as {
            _id?: mongoose.Types.ObjectId;
            supplierId?: mongoose.Types.ObjectId;
          } | null;
          const sid = poObj?.supplierId?.toString();
          if (!sid) continue;
          if (params.supplierId && sid !== params.supplierId) continue;
          const arr = dupBySup.get(sid) ?? [];
          if (poObj?._id) arr.push(`/purchase-orders/${poObj._id.toString()}`);
          dupBySup.set(sid, arr);
        }
        for (const [sid, links] of dupBySup.entries()) {
          if (links.length >= 2) {
            const key = `REPEATED_DUPLICATE_HASH:${sid}`;
            const dism = dismissalMap.get(key);
            anomalies.push({
              anomalyKey: key,
              type: 'REPEATED_DUPLICATE_HASH',
              severity: 'warning',
              supplierId: sid,
              supplierName: supNameMap.get(sid) ?? 'Supplier',
              sku: null,
              summary: `${links.length} deliveries flagged with reused file hashes`,
              explanation: `Threshold: >= 2 DUPLICATE_HASH_OTHER_SHIPMENT indicators in trailing 90 days. Verify original dock photo capture workflow.`,
              evidenceLinks: Array.from(new Set(links)).slice(0, 5),
              dismissed: Boolean(dism),
              dismissReason: dism?.reason ?? null,
              dismissedAt: dism ? dism.dismissedAt.toISOString() : null,
            });
          }
        }
      }

      // Low photo anomalies (supplier level + Admin-only aggregated staff pattern)
      const staffLowPhotoCounts = new Map<string, number>();
      if (lowPhotoEvents.length > 0) {
        const poIds = lowPhotoEvents.map((e) => e.chainId);
        const pos = await PurchaseOrder.find({ _id: { $in: poIds } })
          .select('_id supplierId')
          .lean();
        const poSupMap = new Map(pos.map((p) => [p._id.toString(), p.supplierId.toString()]));
        const lowBySup = new Map<string, string[]>();
        for (const evt of lowPhotoEvents) {
          staffLowPhotoCounts.set(evt.actor, (staffLowPhotoCounts.get(evt.actor) ?? 0) + 1);
          const sid = poSupMap.get(evt.chainId.toString());
          if (!sid) continue;
          if (params.supplierId && sid !== params.supplierId) continue;
          const arr = lowBySup.get(sid) ?? [];
          arr.push(`/purchase-orders/${evt.chainId.toString()}`);
          lowBySup.set(sid, arr);
        }
        for (const [sid, links] of lowBySup.entries()) {
          if (links.length >= 3) {
            const key = `REPEATED_LOW_PHOTO_REASON:${sid}`;
            const dism = dismissalMap.get(key);
            anomalies.push({
              anomalyKey: key,
              type: 'REPEATED_LOW_PHOTO_REASON',
              severity: 'info',
              supplierId: sid,
              supplierName: supNameMap.get(sid) ?? 'Supplier',
              sku: null,
              summary: `${links.length} deliveries submitted below minimum photo policy`,
              explanation: `Threshold: >= 3 deliveries with documented low-photo explanations in trailing 90 days.`,
              evidenceLinks: Array.from(new Set(links)).slice(0, 5),
              dismissed: Boolean(dism),
              dismissReason: dism?.reason ?? null,
              dismissedAt: dism ? dism.dismissedAt.toISOString() : null,
            });
          }
        }
      }

      const staffPatterns =
        params.role === 'Admin'
          ? [...staffLowPhotoCounts.entries()]
              .filter(([, cnt]) => cnt >= 3)
              .map(([actorId, count]) => ({
                patternType: 'REPEATED_LOW_PHOTO_SUBMISSIONS',
                actorId,
                count,
                note: 'Aggregated count only; verify receiving SOP equipment availability.',
              }))
          : undefined;

      const filteredAnomalies = params.includeDismissed
        ? anomalies
        : anomalies.filter((a) => !a.dismissed);

      return {
        anomalies: filteredAnomalies,
        ...(staffPatterns !== undefined ? { staffPatterns } : {}),
      };
    },
  });

  return data;
}

const VALID_ANOMALY_PREFIXES = new Set([
  'REPEATED_SKU_SHORTAGE',
  'SHORTAGE_SPIKE_VS_BASELINE',
  'REPEATED_DUPLICATE_HASH',
  'REPEATED_LOW_PHOTO_REASON',
]);

export async function dismissAnalyticsAnomaly(params: {
  orgId: string;
  role: UserRole;
  userId: string;
  anomalyKey: string;
  reason: string;
}) {
  assertAnalyticsRole(params.role);
  const parts = params.anomalyKey.split(':');
  const anomalyType = parts[0] || '';
  const maybeSupplierId = parts[1];
  const maybeSku = parts[2] || undefined;

  if (
    !VALID_ANOMALY_PREFIXES.has(anomalyType) ||
    !maybeSupplierId ||
    !mongoose.isValidObjectId(maybeSupplierId)
  ) {
    throw notFound('Anomaly');
  }

  const ownedSupplier = await Supplier.exists({ _id: maybeSupplierId, orgId: params.orgId });
  if (!ownedSupplier) {
    throw notFound('Anomaly');
  }

  const doc = await AnomalyDismissal.findOneAndUpdate(
    { orgId: params.orgId, anomalyKey: params.anomalyKey },
    {
      $set: {
        anomalyType,
        supplierId: maybeSupplierId,
        ...(maybeSku ? { sku: maybeSku } : {}),
        reason: params.reason.trim(),
        dismissedBy: params.userId,
        dismissedAt: new Date(),
      },
    },
    { upsert: true, new: true },
  ).lean();

  await invalidateOrgAnalyticsCache(params.orgId);
  return {
    anomalyKey: doc.anomalyKey,
    dismissed: true,
    reason: doc.reason,
    dismissedAt: doc.dismissedAt.toISOString(),
  };
}
