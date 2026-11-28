import type { Metadata } from "next";
import { TeamPanel } from "../../_components/account/TeamPanel";

export const metadata: Metadata = { title: "Shop team", robots: { index: false } };

export default function Page() {
  return <TeamPanel />;
}
