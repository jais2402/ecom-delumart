import type { ReactNode } from "react";
import { AuthShell } from "../_components/AuthShell";

/** Private: rendered per request and sent `Cache-Control: private, no-store` (src/proxy.ts). */
export const dynamic = "force-dynamic";

export default function AuthLayout({ children }: { children: ReactNode }) {
  return <AuthShell>{children}</AuthShell>;
}
