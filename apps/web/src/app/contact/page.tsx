import { Heading, Text } from "@delulu/ui";
import type { Metadata } from "next";
import { challengeSiteKey } from "@/server/captcha";
import { ShopShell } from "../_components/ShopShell";
import { socialTags } from "../_lib/seo";
import { ContactForm } from "./ContactForm";

const DESCRIPTION = "Send the DeluluMart team a question, a bug or an idea.";

export const metadata: Metadata = {
  title: "Contact us",
  description: DESCRIPTION,
  alternates: { canonical: "/contact" },
  ...socialTags({ title: "Contact us", description: DESCRIPTION, path: "/contact" }),
};

/** The security check's site key is a runtime setting, so the page is rendered per request. */
export const dynamic = "force-dynamic";

/** Public. Whether the person is signed in is read in the browser (the page itself is the same for everyone). */
export default function Page() {
  return (
    <ShopShell>
      <div className="flex flex-col gap-4 md:gap-6">
        <header className="rounded-lg bg-surface p-5 md:p-6">
          <Heading level={1} size="xl">
            Contact us
          </Heading>
          <Text muted className="mt-1 max-w-reading">
            Tell us what happened or what you would like to see. Everything here is pretend money, so please
            do not send real card numbers, phone numbers or passwords.
          </Text>
        </header>
        <ContactForm challengeSiteKey={challengeSiteKey()} />
      </div>
    </ShopShell>
  );
}
