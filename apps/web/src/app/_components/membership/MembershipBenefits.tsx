import { Badge, FictionLabel, Heading, Price, Text } from "@delulu/ui";
import type { MembershipPlanResponse } from "../../_lib/membership";
import { parsePaise } from "../../_lib/money";

const FEE_ROWS = [
  { speed: "Standard", fee: "standardPaise", member: null },
  { speed: "Express", fee: "expressPaise", member: null },
  { speed: "Zap", fee: "zapPaise", member: "zapMemberPaise" },
] as const;

/**
 * What Delulu Plus costs and gives (PRD R5.5): the price and period from configuration, the four benefits and the
 * delivery fees they change. Public data only: it never knows who is looking. Free Standard and Express delivery,
 * half-price Zap and a profile badge; no purchasing advantage, no early access, no currency reward.
 */
export function MembershipBenefits({ plan }: { plan: MembershipPlanResponse }) {
  return (
    <section aria-labelledby="plus-benefits" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-baseline gap-3">
        <Heading level={2} size="md" id="plus-benefits">
          What you get
        </Heading>
        <Badge tone="highlight">{plan.name}</Badge>
      </div>
      <Text>
        <Price amountPaise={parsePaise(plan.pricePaise)} display="exact" className="font-display text-xl" />{" "}
        for {plan.periodDays} days. You renew it yourself in the last {plan.renewalWindowDays}{" "}
        {plan.renewalWindowDays === 1 ? "day" : "days"}; it never renews on its own.
      </Text>
      <ul className="flex flex-col gap-3">
        {plan.benefits.map((b) => (
          <li key={b.id} className="rounded-lg bg-surface p-4">
            <p className="font-medium text-fg">{b.title}</p>
            <p className="text-fg-muted">{b.text}</p>
          </li>
        ))}
      </ul>
      <div className="overflow-x-auto rounded-lg bg-surface p-4">
        <table className="w-full min-w-[20rem] text-left text-base">
          <caption className="pb-2 text-left font-medium text-fg">Delivery fee per seller order</caption>
          <thead>
            <tr className="text-fg-muted">
              <th scope="col" className="py-1 pr-3 font-normal">
                Speed
              </th>
              <th scope="col" className="py-1 pr-3 font-normal">
                Everyone
              </th>
              <th scope="col" className="py-1 font-normal">
                With {plan.name}
              </th>
            </tr>
          </thead>
          <tbody>
            {FEE_ROWS.map((r) => (
              <tr key={r.speed} className="border-t border-border">
                <th scope="row" className="py-2 pr-3 font-medium">
                  {r.speed}
                </th>
                <td className="py-2 pr-3">
                  <Price amountPaise={parsePaise(plan.fees[r.fee])} display="exact" />
                </td>
                <td className="py-2">
                  {r.member === null ? (
                    "Free"
                  ) : (
                    <Price amountPaise={parsePaise(plan.fees[r.member])} display="exact" />
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Text size="sm" muted>
        Delulu Plus gives no early access to exclusive stock, no currency rewards and no purchasing advantage.
        What you pay is not a sale: it goes out of the game's money supply, and it never counts toward
        unlocking creator access.
      </Text>
      <FictionLabel>Fictional money. Nothing here is real.</FictionLabel>
    </section>
  );
}
