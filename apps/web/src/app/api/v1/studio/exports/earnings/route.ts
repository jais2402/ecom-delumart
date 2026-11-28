import { EARNINGS_RULES, paiseDecimal, toCsv } from "@delulu/core";
import { myEarningsExport } from "@delulu/db/runtime";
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
 * GET /api/v1/studio/exports/earnings?days=: the daily earnings of the last `days` complete days as
 * CSV (owner only): date, orders, gross, discount given, fees, merchant-funded delivery, net, in
 * rupees. Whole days; no buyer; private and never cached.
 */
export const GET = route(
  { auth: "session", query, rateLimits: [{ rule: RATE_RULES.studioReadActor }] },
  async ({ session, query: q }) => {
    const data = await myEarningsExport(webPool(), {
      authSessionId: session.id,
      days: Math.min(q.days ?? EARNINGS_RULES.defaultDays, EARNINGS_RULES.maxDays),
    });
    const csv = toCsv(
      [
        "date",
        "orders",
        "gross_rupees",
        "discount_given_rupees",
        "fees_rupees",
        "merchant_delivery_rupees",
        "net_rupees",
      ],
      data.rows.map((r) => [
        r.date,
        r.orders,
        paiseDecimal(r.grossPaise),
        paiseDecimal(r.discountPaise),
        paiseDecimal(r.feesPaise),
        paiseDecimal(r.merchantDeliveryPaise),
        paiseDecimal(r.netPaise),
      ]),
    );
    return {
      json: null,
      file: {
        body: csv,
        contentType: "text/csv; charset=utf-8",
        filename: `earnings-${data.from}-to-${data.to}.csv`,
      },
    };
  },
);
