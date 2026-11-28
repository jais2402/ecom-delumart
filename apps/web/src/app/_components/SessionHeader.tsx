"use client";

import { formatInrCompact } from "@delulu/core";
import {
  type AccountMenuLink,
  type MiniCartLine,
  MobileTabBar,
  type MobileTabKey,
  SiteHeader,
} from "@delulu/ui";

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { CATEGORIES } from "../../data/seed-catalog";
import { useBlockedSellerKeys, withoutBlocked } from "../_lib/blocks-store";
import { useCart } from "../_lib/cart-store";
import { storeNameOf } from "../_lib/catalog";
import { CATEGORY_LINKS } from "../_lib/category-style";
import { parsePaise, parsePaiseOrNull } from "../_lib/money";
import { photoSrcOf } from "../_lib/product-photos";
import { suggestionResult } from "../_lib/search-suggestions";
import { signOut, useSession } from "../_lib/session-store";
import { SHOP_CONFIG } from "../_lib/shop-config";
import { DELIVERY_PILL } from "../_lib/speeds";
import { useFullCatalog } from "../_lib/use-full-catalog";
import { useProducts } from "../_lib/use-products";
import { QuickCart } from "./QuickCart";

const SERVICES = [
  { name: "Deals", href: "/deals" },
  { name: "Sell on DeluluMart", href: "/sell" },
  { name: "How it works", href: "/help#how-it-works" },
  { name: "Help centre", href: "/help" },
  { name: "Your orders", href: "/account/orders" },
  { name: "Your wallet", href: "/account/wallet" },
] as const;

const QUICK_LINKS = CATEGORY_LINKS.slice(0, SHOP_CONFIG.subNav.textLinks).map(({ name, href }) => ({
  name,
  href,
}));

/** The account menu's links; the selling row is the Studio for players with creator access, else the way in. */
function accountLinks(creatorUnlocked: boolean): AccountMenuLink[] {
  return [
    { id: "orders", label: "Orders", href: "/account/orders" },
    { id: "addresses", label: "Addresses", href: "/account/addresses" },
    { id: "profile", label: "Profile", href: "/account/profile" },
    { id: "wallet", label: "Wallet", href: "/account/wallet" },
    { id: "payments", label: "Payments", href: "/account/payments" },
    { id: "plus", label: "Delulu Plus", href: "/account/membership" },
    { id: "saved", label: "Saved", href: "/account/saved" },
    creatorUnlocked
      ? { id: "selling", label: "Seller Studio", href: "/studio" }
      : { id: "selling", label: "Sell on DeluluMart", href: "/sell" },
  ];
}

function currentTab(pathname: string): MobileTabKey | undefined {
  if (pathname === "/") return "home";
  if (pathname.startsWith("/cart")) return "cart";
  if (pathname.startsWith("/account") || pathname.startsWith("/sign-in")) return "account";
  return undefined;
}

/**
 * The site header with the signed-in state filled in after the page has rendered: balance and
 * "Account" when signed in, "Sign in" otherwise. Until the browser has asked, the header shows no
 * personal data (the static HTML never contains any). It also looks up search suggestions: when the
 * shopper has typed three characters and paused, the public catalogue is read once (the route the
 * search page uses) and matched in the browser, so what was typed is never sent anywhere. On phones
 * the cart and account links also live in the fixed tab bar rendered right after the header.
 */
export function SessionHeader({ searchDefaultValue }: { searchDefaultValue?: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const session = useSession();
  const cart = useCart();
  const blocked = useBlockedSellerKeys();
  const signedIn = session.status === "signedIn";
  const accountHref = signedIn ? "/account" : "/sign-in";
  const accountLabel = signedIn ? "Account" : "Sign in";
  const tab = currentTab(pathname);

  // the cart's total, only when the signed-in cart already carries the server's own figure
  const total = cart.serverMode ? parsePaiseOrNull(cart.server?.preview?.totalPaise) : null;

  const [typed, setTyped] = useState("");
  const [settled, setSettled] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setSettled(typed), SHOP_CONFIG.suggest.debounceMs);
    return () => clearTimeout(timer);
  }, [typed]);
  const wanted = settled.trim().length >= SHOP_CONFIG.suggest.minChars;
  const { products } = useFullCatalog(wanted);
  const suggested = useMemo(
    () => suggestionResult(settled, withoutBlocked(products, blocked), CATEGORIES),
    [settled, products, blocked],
  );

  // the mini cart: the account cart as the server holds it, else the signed-out ids read from the public product route
  const { products: localProducts } = useProducts(cart.serverMode ? [] : cart.ids);
  const miniLines: MiniCartLine[] = useMemo(() => {
    if (cart.serverMode) {
      return (cart.server?.groups ?? []).flatMap((group) =>
        group.lines.map((line) => ({
          id: line.productId,
          name: line.name,
          sellerName: group.sellerName,
          href: `/p/${line.productId}`,
          hue: line.templateId,
          imageSrc: photoSrcOf({
            name: line.name,
            sellerKey: group.sellerKey,
            sellerName: group.sellerKey === "SEED" ? null : group.sellerName,
          }),
          imageAlt: line.altText,
          pricePaise: parsePaise(line.pricePaise),
        })),
      );
    }
    return cart.ids.flatMap((id) => {
      const product = localProducts.get(id);
      if (!product) return [];
      return [
        {
          id,
          name: product.name,
          sellerName: storeNameOf(product),
          href: `/p/${id}`,
          hue: product.templateId,
          imageSrc: photoSrcOf(product),
          imageAlt: product.altText,
          pricePaise: parsePaise(product.pricePaise),
          ...(product.referencePricePaise
            ? { referencePricePaise: parsePaise(product.referencePricePaise) }
            : {}),
        },
      ];
    });
  }, [cart.serverMode, cart.server, cart.ids, localProducts]);
  const creatorUnlocked = session.status === "signedIn" && session.account?.creatorUnlocked === true;

  return (
    <>
      <SiteHeader
        balancePaise={signedIn ? session.balancePaise : null}
        balanceLoading={session.status === "loading"}
        savedHref="/account/saved"
        accountHref={accountHref}
        accountLabel={accountLabel}
        cartCount={cart.count}
        {...(total !== null && cart.count > 0 ? { cartTotalLabel: formatInrCompact(total) } : {})}
        categories={CATEGORY_LINKS}
        services={SERVICES}
        quickLinks={QUICK_LINKS}
        delivery={DELIVERY_PILL}
        withTabBar
        searchAction="/search"
        suggestions={suggested.rows}
        {...(suggested.notice ? { suggestionsNotice: suggested.notice } : {})}
        onQueryChange={setTyped}
        onSelectSuggestion={(suggestion) => router.push(suggestion.href)}
        onSearch={(query) => router.push(query ? `/search?q=${encodeURIComponent(query)}` : "/search")}
        {...(signedIn
          ? {
              accountMenu: {
                username: session.handle,
                links: accountLinks(creatorUnlocked),
                onSignOut: () => {
                  void signOut().finally(() => router.push("/"));
                },
              },
            }
          : {})}
        miniCart={{
          lines: miniLines,
          totalPaise: total,
          loading: cart.count > 0 && miniLines.length === 0,
          checkoutHref: cart.serverMode ? "/cart" : "/sign-in?next=%2Fcart",
          shopHref: "/",
          noTotalNote: "Totals appear after you sign in.",
          onRemove: (id) => void cart.remove(id).catch(() => undefined),
        }}
        {...(searchDefaultValue !== undefined ? { searchDefaultValue } : {})}
      />
      <MobileTabBar
        cartCount={cart.count}
        accountHref={accountHref}
        accountLabel={accountLabel}
        {...(tab ? { current: tab } : {})}
      />
      <QuickCart />
    </>
  );
}
