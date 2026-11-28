import "./server-only";
import { looksLikeRealPaymentData } from "@delulu/core";
import { cartWithPreview, catalogProduct } from "@delulu/db/runtime";
import { z } from "zod";
import { SERVER_CONFIG } from "./config";
import { payPool, webPool } from "./db";
import { cartView } from "./views";

/** A delivery speed per seller key ("SEED" or a company id). */
export const speedBySellerSchema = z.record(
  z.string().min(1).max(64),
  z.enum(["STANDARD", "EXPRESS", "ZAP"]),
);

/**
 * A coupon code is a free-text field in checkout, so it is screened like every other (PRD R4.5, US-37):
 * a card number, a real UPI handle, a CVV, an expiry or a password is refused before it goes anywhere.
 */
export const couponCodeSchema = z
  .string()
  .min(1)
  .max(64)
  .refine((v) => !looksLikeRealPaymentData(v), {
    message: "That is not a coupon code. Never type card or bank details here.",
  });

/**
 * The response of GET /api/v1/cart and of every cart change: the caller's cart grouped by seller
 * with its priced preview at the default options (STANDARD for every seller, no coupon), read in
 * one transaction as the checkout role, since the preview takes the checkout's own pricing path.
 */
export async function cartResponse(authSessionId: string) {
  const { cart, preview, previewError } = await cartWithPreview(payPool(), { authSessionId });
  const usual = await usualPrices(cart.lines.map((line) => line.productId));
  return cartView(cart, preview, previewError?.code ?? null, SERVER_CONFIG.http.maxCartLines, usual);
}

/**
 * The usual (reference) price of the cart's products, from the same public catalogue read the
 * product pages use: only for lines with one. A cart holds at most `maxCartLines` lines, so this is
 * a small fixed number of reads, run together. It is shown beside the line, never charged.
 */
async function usualPrices(productIds: readonly string[]): Promise<Map<string, bigint>> {
  const found = await Promise.all(productIds.map((id) => catalogProduct(webPool(), id)));
  const out = new Map<string, bigint>();
  for (const product of found) {
    if (product?.referencePricePaise != null) out.set(product.productId, product.referencePricePaise);
  }
  return out;
}
