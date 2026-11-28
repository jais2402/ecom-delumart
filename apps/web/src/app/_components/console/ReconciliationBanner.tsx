import { Alert } from "@delulu/ui";
import { bannerText, type PurchasesSwitchItem } from "../../_lib/reconciliation";

/**
 * Shown on the console while purchases are off because the daily reconciliation found a mismatch. It is data in, text
 * out: the page that loaded the status passes the purchases switch in.
 */
export function ReconciliationBanner({
  purchases,
  linkToPage = true,
}: {
  purchases: PurchasesSwitchItem | undefined;
  linkToPage?: boolean;
}) {
  const text = bannerText(purchases);
  if (text === null) return null;
  return (
    <Alert tone="danger" title="Purchases are off">
      {text}{" "}
      {linkToPage ? (
        <a className="inline-flex min-h-touch items-center underline" href="/console/reconciliation">
          See the reconciliation
        </a>
      ) : null}
    </Alert>
  );
}
