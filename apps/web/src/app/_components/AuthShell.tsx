"use client";

import { Alert, AuthLayout, Heading, ShieldCheckIcon, StoreIcon, Text, TrustItem, ZapIcon } from "@delulu/ui";
import type { ReactNode } from "react";
import { useDevProvider } from "../_lib/dev-mode";
import { GatewayProvider } from "../_lib/gateway-context";
import { arrivalPhrase } from "../_lib/speeds";

const FOOTER_LINKS = [
  { name: "Help", href: "/help" },
  { name: "Delivery", href: "/help#delivery" },
  { name: "Payments", href: "/help#buying" },
  { name: "Terms", href: "/legal/terms" },
] as const;

/** Frame of the sign-in pages: the two-column auth layout, with the "Why DeluluMart" panel on desktop. */
export function AuthShell({ children }: { children: ReactNode }) {
  const dev = useDevProvider();
  return (
    <GatewayProvider>
      <AuthLayout
        footerLinks={FOOTER_LINKS}
        storeLink={{ name: "Go to the store", href: "/" }}
        banner={
          dev ? (
            <Alert tone="info">Local development sign-in: no email or text message is really sent.</Alert>
          ) : (
            <Alert tone="info">
              A game account with fictional money. Never enter real card or bank details.
            </Alert>
          )
        }
        aside={
          <div className="flex flex-col gap-6">
            <Heading level={2} size="lg">
              Why DeluluMart
            </Heading>
            <TrustItem
              icon={ZapIcon}
              title="Delivery in minutes with Zap"
              text={`Zap-eligible products arrive in ${arrivalPhrase("ZAP")}.`}
            />
            <TrustItem
              icon={ShieldCheckIcon}
              title="Secure checkout"
              text="Every payment is confirmed with your game PIN."
            />
            <TrustItem
              icon={StoreIcon}
              title="Independent shops"
              text="Shops made by players sit beside DeluluMart Originals."
            />
            <Text size="sm" muted>
              DeluluMart is a game: all money here is fictional, and nothing real is bought or shipped.
            </Text>
          </div>
        }
      >
        {children}
      </AuthLayout>
    </GatewayProvider>
  );
}
