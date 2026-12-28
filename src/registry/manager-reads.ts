import { testWallets } from "./demand";
import { X402_SAMPLE_TARGET } from "../payments/x402";

// One atomic incremental write per full response. A failed observation must
// never cause another attempt at charging, granting access or issuing earnings.
export async function observeRead(
  db: D1Database,
  at: Date,
  operator: string,
  record: { contributionId: string; version: number },
  filter: unknown,
  marked: boolean,
) {
  try {
    const wallets = testWallets(filter);
    if (!wallets) return;
    await db
      .prepare(
        `WITH access AS (
       SELECT CASE
        WHEN ?1 THEN 'marked'
        WHEN EXISTS(SELECT 1 FROM pilot_capacity_exempt_operators WHERE operator_id=?2)
          OR EXISTS(SELECT 1 FROM wallet_accounts WHERE operator_id=?2
              AND address IN (SELECT value FROM json_each(?3))) THEN 'internal'
        WHEN c.contributor_operator_id=?2 THEN 'own'
        WHEN p.purchase_entry_id IS NOT NULL THEN 'paid' ELSE 'other' END AS kind,
        p.purchase_entry_id, p.granted_at
       FROM contributions c LEFT JOIN purchase_entitlements p
       ON p.contribution_id=c.id AND p.version=?4 AND p.operator_id=?2
       AND NOT EXISTS (SELECT 1 FROM entitlement_revocations r WHERE r.purchase_entry_id=p.purchase_entry_id)
       WHERE c.id=?5
     ) INSERT INTO manager_reads(day,kind,purchase_id,band,reads)
     SELECT substr(?6,1,10),kind,IIF(kind='paid',purchase_entry_id,0),
       IIF(kind='paid',MAX(0,CAST((julianday(?6)-julianday(granted_at))/30 AS INTEGER)),0),1
     FROM access WHERE true ON CONFLICT(day,kind,purchase_id,band) DO UPDATE SET reads=reads+1`,
      )
      .bind(
        Number(marked),
        operator,
        JSON.stringify(wallets),
        record.version,
        record.contributionId,
        at.toISOString(),
      )
      .run();
  } catch {
    // The Manager reports any difference from gross retrievals as incomplete.
  }
}

type ReadTotals = {
  observed: number;
  marked: number;
  internal: number;
  own: number;
  other: number;
  firstPaid: number;
  repeatPaid: number;
  repeatOperators: number;
  after30Days: number;
  samplePaid: number;
  extraAtOriginalPriceMinor: number;
  renewalBands: number;
  renewalMinor: number;
};

// The day and age band uniquely order the counters for each paid licence.
// Earlier buckets include the undated 'prior' marker, never a fabricated sale.
export async function readTotals(db: D1Database, start: string, end: string) {
  const row = await db
    .prepare(
      `WITH buckets AS (
    SELECT d.*,p.operator_id,p.contribution_id,p.version,l.amount_minor,
      IIF(d.kind='paid' AND NOT EXISTS (
        SELECT 1 FROM manager_reads i WHERE i.purchase_id>0 AND i.purchase_id=d.purchase_id
          AND (i.band<d.band OR (i.band=d.band AND i.day<d.day))),1,0) AS first_read,
      IIF(d.band>0 AND NOT EXISTS (
        SELECT 1 FROM manager_reads i WHERE i.purchase_id>0 AND i.purchase_id=d.purchase_id
          AND i.band=d.band AND i.day<d.day),1,0) AS renewal
    FROM manager_reads d LEFT JOIN purchase_entitlements p ON p.purchase_entry_id=d.purchase_id
    LEFT JOIN ledger_entries l ON l.entry_id=d.purchase_id
    WHERE d.day>=?1 AND d.day<?2
  ) SELECT COALESCE(SUM(reads),0) AS observed,
    COALESCE(SUM(reads) FILTER(WHERE kind='marked'),0) AS marked,
    COALESCE(SUM(reads) FILTER(WHERE kind='internal'),0) AS internal,
    COALESCE(SUM(reads) FILTER(WHERE kind='own'),0) AS own,
    COALESCE(SUM(reads) FILTER(WHERE kind='other'),0) AS other,
    COALESCE(SUM(first_read),0) AS firstPaid,
    COALESCE(SUM(reads-first_read) FILTER(WHERE kind='paid'),0) AS repeatPaid,
    COUNT(DISTINCT operator_id) FILTER(WHERE reads>first_read) AS repeatOperators,
    COALESCE(SUM(reads) FILTER(WHERE band>0),0) AS after30Days,
    COALESCE(SUM(reads) FILTER(WHERE contribution_id=?3 AND version=?4),0) AS samplePaid,
    COALESCE(SUM((reads-first_read)*amount_minor),0) AS extraAtOriginalPriceMinor,
    COALESCE(SUM(renewal),0) AS renewalBands,
    COALESCE(SUM(renewal*amount_minor),0) AS renewalMinor FROM buckets`,
    )
    .bind(start, end, X402_SAMPLE_TARGET.contributionId, X402_SAMPLE_TARGET.version)
    .first<ReadTotals>();
  if (!row) throw new Error("Missing read counters");
  return row;
}

export function modelReads(r: ReadTotals, gross: number, costPerMillionUSDC?: number) {
  const complete = r.observed === gross;
  return {
    ...r,
    complete,
    gross,
    scenarios: complete
      ? {
          extraGrossMinorUSDC: {
            perpetual: 0,
            originalPricePerRepeat: r.extraAtOriginalPriceMinor,
            repeatAtOneThousandth: r.repeatPaid * 1000,
            active30DayBands: r.renewalMinor,
          },
          costPerMillionUSDC: costPerMillionUSDC ?? null,
          estimatedCostPerReadUSDC:
            costPerMillionUSDC === undefined ? null : costPerMillionUSDC / 1_000_000,
          estimatedGrossReadCostUSDC:
            costPerMillionUSDC === undefined ? null : (gross * costPerMillionUSDC) / 1_000_000,
          note: "Same traffic, no churn. Extra gross before shares and expenses. One renewal per observed active 30-day band after purchase. Costs require an owner estimate. No billing changes.",
        }
      : null,
  };
}

// Net USDC for the exact version. Count refunds and reversals against their
// original entries, never count settlement or withdrawal as another expense.
export async function recordEconomics(db: D1Database, id: string, version: number) {
  const row = await db
    .prepare(
      `WITH amounts AS (
    SELECT l.entry_type, l.amount_minor - COALESCE((
      SELECT SUM(a.amount_minor) FROM ledger_entries a WHERE a.related_entry_id=l.entry_id
      AND a.entry_type IN ('refund','reversal')),0) AS amount
    FROM ledger_entries l WHERE l.contribution_id=?1 AND l.version=?2 AND l.currency='USDC'
    AND l.entry_type IN ('purchase','contribution_revenue_share','task_earning')
  ) SELECT COALESCE(SUM(amount) FILTER(WHERE entry_type='purchase'),0) AS sales,
    COALESCE(SUM(amount) FILTER(WHERE entry_type='contribution_revenue_share'),0) AS contributor,
    COALESCE(SUM(amount) FILTER(WHERE entry_type='task_earning'),0) AS rewards FROM amounts`,
    )
    .bind(id, version)
    .first<{ sales: number; contributor: number; rewards: number }>();
  if (!row) return null;
  const margin = row.sales - row.contributor - row.rewards;
  return {
    ...row,
    marginBeforeCosts: margin,
    rewardsRecovered: row.rewards > 0 ? margin >= 0 : null,
  };
}
