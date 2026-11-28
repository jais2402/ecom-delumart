import { setSubCategory } from "@delulu/db/runtime";
import { z } from "zod";
import { webPool } from "@/server/db";
import { pathId, route } from "@/server/http";
import { RATE_RULES } from "@/server/rate-limit";
import { listingDetailView } from "@/server/views";

/**
 * POST /api/v1/studio/products/{id}/sub-category {subCategory}: puts the owner's listing (a draft or a
 * live one) in a sub-category of its category (decision #27). The database refuses a sub-category of
 * another category (VALIDATION_FAILED) and anyone but the owner. A choice from a fixed list: no
 * screening, no moderation, no price or stock change.
 */
export const POST = route(
  {
    auth: "session",
    body: z.strictObject({
      subCategory: z
        .string()
        .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/)
        .max(40),
    }),
    rateLimits: [{ rule: RATE_RULES.studioActor }],
  },
  async ({ body, params, session }) => {
    const product = await setSubCategory(webPool(), {
      authSessionId: session.id,
      productId: pathId(params),
      subCategory: body.subCategory,
    });
    return { json: { product: listingDetailView(product) } };
  },
);
