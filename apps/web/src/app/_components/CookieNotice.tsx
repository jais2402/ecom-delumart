"use client";

import { NoticeBar } from "@delulu/ui";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { dismissNotice, isNoticeDismissed, NOTICE_HREF, noticeHiddenOn } from "../_lib/cookie-notice";

/**
 * A one-time, non-blocking notice about cookies and browser storage. It says what is true: only what
 * signing in, the cart and security need, and statistics that hold no personal data and that the
 * browser's Do Not Track or Global Privacy Control setting already switches off. There is no
 * consent switch because nothing here needs one. "Got it" is remembered in localStorage; where
 * storage is blocked the notice simply shows again next visit. It appears after the first paint so
 * the page and the notice match, and it sits above the tab bar and the quick cart.
 */
export function CookieNotice() {
  const pathname = usePathname();
  const [visible, setVisible] = useState(false);
  useEffect(() => setVisible(!isNoticeDismissed()), []);
  if (!visible || noticeHiddenOn(pathname)) return null;
  return (
    <NoticeBar
      label="Cookies and storage"
      dismissLabel="Got it"
      onDismiss={() => {
        dismissNotice();
        setVisible(false);
      }}
    >
      <p>
        DeluluMart only uses what is needed to sign you in, keep your cart and keep the site secure, plus
        privacy-first statistics with no personal data. Do Not Track or Global Privacy Control in your browser
        switches the statistics off. <a href={NOTICE_HREF}>Cookies and storage in detail</a>
      </p>
    </NoticeBar>
  );
}
