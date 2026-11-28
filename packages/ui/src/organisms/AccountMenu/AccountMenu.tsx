"use client";

import {
  CreditCard,
  Crown,
  Heart,
  LogOut,
  type LucideIcon,
  MapPin,
  Package,
  Store,
  User,
  UserRound,
  Wallet,
} from "lucide-react";
import type { ComponentPropsWithRef } from "react";
import { Icon } from "../../atoms/Icon";
import { cn } from "../../lib/cn";
import { HeaderPopover } from "../../molecules/HeaderPopover";

export type AccountMenuLinkId =
  | "orders"
  | "addresses"
  | "profile"
  | "wallet"
  | "payments"
  | "plus"
  | "saved"
  | "selling";

export type AccountMenuLink = { id: AccountMenuLinkId; label: string; href: string };

const ICONS: Record<AccountMenuLinkId, LucideIcon> = {
  orders: Package,
  addresses: MapPin,
  profile: UserRound,
  wallet: Wallet,
  payments: CreditCard,
  plus: Crown,
  saved: Heart,
  selling: Store,
};

export type AccountMenuProps = Omit<ComponentPropsWithRef<"div">, "children" | "title"> & {
  /** The signed-in player's username; "Your account" is shown when there is none. */
  username: string | null;
  /** Where the trigger goes without JavaScript: the account hub. */
  href: string;
  links: readonly AccountMenuLink[];
  onSignOut: () => void;
  triggerClassName?: string;
};

/**
 * The signed-in account control of the header: a person icon named "Account" (no name or text in
 * the band) that opens a panel with the username, links to the main account pages and a divider
 * above "Sign out".
 */
export function AccountMenu({
  username,
  href,
  links,
  onSignOut,
  triggerClassName,
  className,
  ...props
}: AccountMenuProps) {
  return (
    <HeaderPopover
      href={href}
      label="Account"
      panelLabel="Account menu"
      trigger={<Icon icon={User} />}
      {...(triggerClassName ? { triggerClassName } : {})}
      className={cn(className)}
      {...props}
    >
      <p className="truncate border-b border-border px-4 py-3 font-body text-base font-bold">
        {username ?? "Your account"}
      </p>
      <ul className="py-2">
        {links.map((link) => (
          <li key={link.id}>
            <a
              href={link.href}
              className="flex min-h-touch items-center gap-3 px-4 font-body text-base hover:bg-surface-raised"
            >
              <Icon icon={ICONS[link.id]} size={18} className="text-fg-muted" />
              {link.label}
            </a>
          </li>
        ))}
      </ul>
      <div className="border-t border-border py-2">
        <button
          type="button"
          onClick={onSignOut}
          className="flex min-h-touch w-full items-center gap-3 px-4 text-left font-body text-base hover:bg-surface-raised"
        >
          <Icon icon={LogOut} size={18} className="text-fg-muted" />
          Sign out
        </button>
      </div>
    </HeaderPopover>
  );
}
