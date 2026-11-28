import { Alert } from "@delulu/ui";
import {
  bannerText,
  type PurchasesSwitchItem,
  type ReconciliationStanding,
  staleBannerText,
} from "../../_lib/reconciliation";

/**
 * Shown on every console page (in the console frame): while purchases are off because the daily reconciliation found a
 * mismatch or could not run, and while the reconciliation has gone quiet (stale). It is data in, text out: the frame
 * loads the status and passes it in.
 */
export function ReconciliationBanner({
  purchases,
  reconciliation,
  linkToPage = true,
}: {
  purchases: PurchasesSwitchItem | undefined;
  reconciliation?: ReconciliationStanding | undefined;
  linkToPage?: boolean;
}) {
  const off = bannerText(purchases);
  const stale = staleBannerText(reconciliation);
  if (off === null && stale === null) return null;
  const link = linkToPage ? (
    <a className="inline-flex min-h-touch items-center underline" href="/console/reconciliation">
      See the reconciliation
    </a>
  ) : null;
  return (
    <div className="flex flex-col gap-3">
      {off !== null ? (
        <Alert tone="danger" title="Purchases are off">
          {off} {link}
        </Alert>
      ) : null}
      {stale !== null ? (
        <Alert tone="warning" title="The reconciliation has gone quiet">
          {stale} {off === null ? link : null}
        </Alert>
      ) : null}
    </div>
  );
}
