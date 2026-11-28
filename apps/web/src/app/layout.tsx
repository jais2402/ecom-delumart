import type { Metadata } from "next";
import { Inter, JetBrains_Mono } from "next/font/google";
import type { ReactNode } from "react";
import { siteOrigin } from "@/server/site-origin";
import { CartSync } from "./_components/CartSync";
import { CookieNotice } from "./_components/CookieNotice";
import "./globals.css";

const inter = Inter({ subsets: ["latin"], variable: "--font-inter", display: "swap" });
const mono = JetBrains_Mono({ subsets: ["latin"], variable: "--font-jetbrains-mono", display: "swap" });

/**
 * Every page is rendered per request: the Content-Security-Policy nonce (src/proxy.ts) is new for
 * each response, and Next.js can put it on its scripts only while rendering. Public data stays
 * cacheable at the API (/api/v1/catalog, /api/v1/products).
 */
export const dynamic = "force-dynamic";

/** `metadataBase` (APP_ORIGIN) turns every page's relative canonical and image paths into full addresses. */
export function generateMetadata(): Metadata {
  const origin = siteOrigin();
  return {
    ...(origin ? { metadataBase: new URL(origin) } : {}),
    title: { default: "DeluluMart", template: "%s · DeluluMart" },
    description: "Start with ₹100 crore of fictional money. Buy things that don't exist.",
  };
}

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${inter.variable} ${mono.variable}`}>
      <body>
        <CartSync />
        {children}
        <CookieNotice />
      </body>
    </html>
  );
}
