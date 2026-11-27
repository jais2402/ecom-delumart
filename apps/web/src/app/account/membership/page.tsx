import type { Metadata } from "next";
import { MembershipPanel } from "../../_components/account/MembershipPanel";

export const metadata: Metadata = { title: "Delulu Plus", robots: { index: false } };

export default function Page() {
  return <MembershipPanel />;
}
