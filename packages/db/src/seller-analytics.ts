/**
 * Seller analytics and exports (migration 0120, decisions.md #20): coupon performance and the
 * delivery-speed mix of the last complete days, and the rows behind the earnings and orders CSVs,
 * for the signed-in OWNER of a company (a worker gets COMPANY_FEE_REQUIRED, as for every other
 * owner read). Whole days only, no buyer identity, cells below the minimum size suppressed in the
 * database. Money is bigint paise.
 */
import type { Pool } from "pg";
import { asWeb, one } from "./command";

type Json = Record<string, unknown>;

interface Session {
  authSessionId: string;
}

const paise = (v: unknown): bigint => BigInt(String(v));
const paiseOrNull = (v: unknown): bigint | null => (v === null || v === undefined ? null : paise(v));
const numberOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

export type Speed = "STANDARD" | "EXPRESS" | "ZAP";

export interface CouponPerformance {
  couponId: string;
  code: string;
  kind: "PERCENT" | "FLAT";
  isPublic: boolean;
  status: string;
  /** True when too few orders to show the figures; they are then null. */
  suppressed: boolean;
  redemptions: number | null;
  orders: number | null;
  discountGivenPaise: bigint | null;
  /** Gross revenue after the seller's discount. */
  revenuePaise: bigint | null;
}

export interface SpeedCell {
  speed: Speed;
  suppressed: boolean;
  orders: number | null;
  revenuePaise: bigint | null;
}

export interface SellerAnalytics {
  periodDays: number;
  /** First and last reported local day (YYYY-MM-DD); today is never included. */
  from: string;
  to: string;
  timeZone: string;
  minCell: number;
  coupons: CouponPerformance[];
  speedMix: SpeedCell[];
}

export async function mySellerAnalytics(
  pool: Pool,
  input: Session & { days?: number },
): Promise<SellerAnalytics> {
  const r = await asWeb(pool, input.authSessionId, (c) =>
    one<Json>(c, "SELECT core.my_seller_analytics($1) AS r", [input.days ?? 7]),
  );
  return {
    periodDays: Number(r.periodDays),
    from: String(r.from),
    to: String(r.to),
    timeZone: String(r.timeZone),
    minCell: Number(r.minCell),
    coupons: (r.coupons as Json[]).map((c) => ({
      couponId: String(c.couponId),
      code: String(c.code),
      kind: c.kind as "PERCENT" | "FLAT",
      isPublic: c.isPublic === true,
      status: String(c.status),
      suppressed: c.suppressed === true,
      redemptions: numberOrNull(c.redemptions),
      orders: numberOrNull(c.orders),
      discountGivenPaise: paiseOrNull(c.discountGivenPaise),
      revenuePaise: paiseOrNull(c.revenuePaise),
    })),
    speedMix: (r.speedMix as Json[]).map((s) => ({
      speed: s.speed as Speed,
      suppressed: s.suppressed === true,
      orders: numberOrNull(s.orders),
      revenuePaise: paiseOrNull(s.revenuePaise),
    })),
  };
}

export interface EarningsExportRow {
  date: string;
  orders: number;
  grossPaise: bigint;
  discountPaise: bigint;
  feesPaise: bigint;
  merchantDeliveryPaise: bigint;
  netPaise: bigint;
}

export interface EarningsExport {
  periodDays: number;
  from: string;
  to: string;
  timeZone: string;
  rows: EarningsExportRow[];
}

export async function myEarningsExport(
  pool: Pool,
  input: Session & { days?: number },
): Promise<EarningsExport> {
  const r = await asWeb(pool, input.authSessionId, (c) =>
    one<Json>(c, "SELECT core.my_earnings_export($1) AS r", [input.days ?? 7]),
  );
  return {
    periodDays: Number(r.periodDays),
    from: String(r.from),
    to: String(r.to),
    timeZone: String(r.timeZone),
    rows: (r.rows as Json[]).map((x) => ({
      date: String(x.date),
      orders: Number(x.orders),
      grossPaise: paise(x.grossPaise),
      discountPaise: paise(x.discountPaise),
      feesPaise: paise(x.feesPaise),
      merchantDeliveryPaise: paise(x.merchantDeliveryPaise),
      netPaise: paise(x.netPaise),
    })),
  };
}

export interface OrdersExportRow {
  orderRef: string;
  /** The local reporting day: never a time. */
  date: string;
  status: string;
  speed: Speed | null;
  couponCode: string | null;
  listPaise: bigint;
  discountPaise: bigint;
  grossPaise: bigint;
  feePaise: bigint;
  deliveryFeeBuyerPaise: bigint;
  deliveryFeeSellerPaise: bigint;
  netPaise: bigint;
}

export interface OrdersExport {
  periodDays: number;
  from: string;
  to: string;
  timeZone: string;
  rows: OrdersExportRow[];
  /** More orders matched than the configured row limit; the CSV holds the earliest days. */
  truncated: boolean;
}

export async function myOrdersExport(pool: Pool, input: Session & { days?: number }): Promise<OrdersExport> {
  const r = await asWeb(pool, input.authSessionId, (c) =>
    one<Json>(c, "SELECT core.my_orders_export($1) AS r", [input.days ?? 7]),
  );
  return {
    periodDays: Number(r.periodDays),
    from: String(r.from),
    to: String(r.to),
    timeZone: String(r.timeZone),
    truncated: r.truncated === true,
    rows: (r.rows as Json[]).map((x) => ({
      orderRef: String(x.orderRef),
      date: String(x.date),
      status: String(x.status),
      speed: x.speed === null || x.speed === undefined ? null : (x.speed as Speed),
      couponCode: x.couponCode === null || x.couponCode === undefined ? null : String(x.couponCode),
      listPaise: paise(x.listPaise),
      discountPaise: paise(x.discountPaise),
      grossPaise: paise(x.grossPaise),
      feePaise: paise(x.feePaise),
      deliveryFeeBuyerPaise: paise(x.deliveryFeeBuyerPaise),
      deliveryFeeSellerPaise: paise(x.deliveryFeeSellerPaise),
      netPaise: paise(x.netPaise),
    })),
  };
}
