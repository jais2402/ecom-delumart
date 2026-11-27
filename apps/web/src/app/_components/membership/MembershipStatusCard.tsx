"use client";

import { Badge, Button, Heading, Text } from "@delulu/ui";
import {
  type MembershipStatusResponse,
  STATE_LABEL,
  STATE_TONE,
  statusSentence,
} from "../../_lib/membership";
import { formatWhen } from "../../_lib/orders";
import { useSession } from "../../_lib/session-store";
import { useApiGet } from "../../_lib/use-api";

/**
 * The signed-in player's own Delulu Plus status (private, loaded in the browser after the page renders; the public page's
 * HTML never holds it). A visitor who is not signed in sees an invitation instead.
 */
export function MembershipStatusCard() {
  const session = useSession();
  const signedIn = session.status === "signedIn";
  const status = useApiGet<MembershipStatusResponse>(signedIn ? "/api/v1/memberships" : null);
  if (session.status === "loading") return null;
  if (!signedIn) {
    return (
      <section aria-labelledby="plus-status" className="flex flex-col gap-3 rounded-lg bg-surface p-4">
        <Heading level={2} size="md" id="plus-status">
          Your membership
        </Heading>
        <Text>Sign in to see your membership or to get Delulu Plus.</Text>
        <Button asChild variant="cta" className="self-start">
          <a href="/sign-in?next=%2Fmembership">Sign in</a>
        </Button>
      </section>
    );
  }
  return (
    <section aria-labelledby="plus-status" className="flex flex-col gap-3 rounded-lg bg-surface p-4">
      <Heading level={2} size="md" id="plus-status">
        Your membership
      </Heading>
      {status.status === "loading" ? <Text muted>Checking your membership…</Text> : null}
      {status.status === "error" ? <Text>{status.message}</Text> : null}
      {status.status === "ready" ? (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={STATE_TONE[status.data.state]}>{STATE_LABEL[status.data.state]}</Badge>
          </div>
          <Text>{statusSentence(status.data, formatWhen)}</Text>
          <Button asChild variant={status.data.canBuy ? "cta" : "secondary"} className="self-start">
            <a href="/account/membership">
              {status.data.canBuy
                ? status.data.renewal
                  ? "Renew Delulu Plus"
                  : "Get Delulu Plus"
                : "Open your membership"}
            </a>
          </Button>
        </>
      ) : null}
    </section>
  );
}
