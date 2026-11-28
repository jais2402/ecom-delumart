import { membershipPlan } from "@delulu/db/runtime";
import { Heading, Text } from "@delulu/ui";
import type { Metadata } from "next";
import { webPool } from "@/server/db";
import { membershipPlanView } from "@/server/membership";
import { MembershipBenefits } from "../_components/membership/MembershipBenefits";
import { MembershipStatusCard } from "../_components/membership/MembershipStatusCard";
import { ShopShell } from "../_components/ShopShell";

export const metadata: Metadata = {
  title: "Delulu Plus",
  description: "Free Standard and Express delivery, half-price Zap and a profile badge, for fictional money.",
  alternates: { canonical: "/membership" },
};

/**
 * Public: what Delulu Plus costs and gives, the same for everyone (the price, period, benefits and delivery fees from
 * configuration). It never reads a session, so the HTML holds no one's status; the signed-in player's own status arrives
 * in the browser after the page renders (the private GET /api/v1/memberships).
 */
export default async function Page() {
  const plan = membershipPlanView(await membershipPlan(webPool()));
  return (
    <ShopShell>
      <div className="flex max-w-reading flex-col gap-6">
        <div className="flex flex-col gap-2">
          <Heading level={1} size="xl">
            Delulu Plus
          </Heading>
          <Text muted>Delivery that costs nothing, for a month at a time.</Text>
        </div>
        <MembershipStatusCard />
        <MembershipBenefits plan={plan} />
      </div>
    </ShopShell>
  );
}
