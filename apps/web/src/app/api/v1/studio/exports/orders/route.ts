import { EARNINGS_RULES, paiseDecimal, toCsv } from "@delulu/core";
import { myOrdersExport } from "@delulu/db/runtime";
import { z } from "zod";
import { webPool } from "@/server/db";
import { route } from "@/server/http";
import { RATE_RULES } from "@/server/rate-limit";

const query = z.object({
  days: z
    .string()
    .regex(/^\d{1,4}$/)
    .transform(Number)
    .pipe(z.number().int().min(1))
    .optional(),
});

/**
 * GET /api/v1/studio/exports/orders?days=: the completed seller orders of the last `days` complete
 * days as CSV (owner only), one row per order: reference, day (never a time), speed, public coupon
 * code, price, discount, gross, fee, delivery fees, net, in rupees. No buyer; private, uncached.
 */
export const GET = route(
  { auth: "session", query, rateLimits: [{ rule: RATE_RULES.studioReadActor }] },
  async ({ session, query: q }) => {
    const data = await myOrdersExport(webPool(), {
      authSessionId: session.id,
      days: Math.min(q.days ?? EARNINGS_RULES.defaultDays, EARNINGS_RULES.maxDays),
    });
    const csv = toCsv(
      [
        "order_ref",
        "date",
        "speed",
        "public_coupon",
        "price_rupees",
        "discount_rupees",
        "gross_rupees",
        "fee_rupees",
        "delivery_fee_buyer_rupees",
        "delivery_fee_merchant_rupees",
        "net_rupees",
      ],
      data.rows.map((r) => [
        r.orderRef,
        r.date,
        r.speed,
        r.couponCode,
        paiseDecimal(r.listPaise),
        paiseDecimal(r.discountPaise),
        paiseDecimal(r.grossPaise),
        paiseDecimal(r.feePaise),
        paiseDecimal(r.deliveryFeeBuyerPaise),
        paiseDecimal(r.deliveryFeeSellerPaise),
        paiseDecimal(r.netPaise),
      ]),
    );
    return {
      json: null,
      file: {
        body: csv,
        contentType: "text/csv; charset=utf-8",
        filename: `orders-${data.from}-to-${data.to}.csv`,
        headers: { "x-export-truncated": data.truncated ? "1" : "0" },
      },
    };
  },
);
