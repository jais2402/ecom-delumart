/** Pages that are operator surfaces or part of a flow: the quick cart bar never shows on them. */
const HIDDEN_ON = [
  "/cart",
  "/checkout",
  "/sign-in",
  "/onboarding",
  "/console",
  "/studio",
  "/workspace",
] as const;

const under = (pathname: string, base: string) => pathname === base || pathname.startsWith(`${base}/`);

export function quickCartHiddenOn(pathname: string): boolean {
  return HIDDEN_ON.some((base) => under(pathname, base));
}

/** The product page has its own sticky price bar on phones, so the quick cart only shows from 768px there. */
export function quickCartHiddenOnPhoneOn(pathname: string): boolean {
  return under(pathname, "/p");
}

export function addedAnnouncement(count: number, totalLabel: string | null): string {
  const items = `${count} ${count === 1 ? "item" : "items"}`;
  return totalLabel === null ? `Added to cart. ${items}.` : `Added to cart. ${items}, total ${totalLabel}`;
}
