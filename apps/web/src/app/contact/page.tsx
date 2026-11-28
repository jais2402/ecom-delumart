import { Heading, Text } from "@delulu/ui";
import type { Metadata } from "next";
import { ShopShell } from "../_components/ShopShell";
import { socialTags } from "../_lib/seo";

const DESCRIPTION = "How to get in touch with DeluluMart.";

export const metadata: Metadata = {
  title: "Contact us",
  description: DESCRIPTION,
  alternates: { canonical: "/contact" },
  ...socialTags({ title: "Contact us", description: DESCRIPTION, path: "/contact" }),
};

/** Public and the same for everyone. A placeholder until the contact form is added. */
export default function Page() {
  return (
    <ShopShell>
      <div className="flex flex-col gap-4 md:gap-6">
        <header className="rounded-lg bg-surface p-5 md:p-6">
          <Heading level={1} size="xl">
            Contact us
          </Heading>
          <Text muted className="mt-1 max-w-reading">
            A contact form is on its way. Until then, the{" "}
            <a className="inline-flex min-h-touch items-center text-action underline" href="/help">
              Help centre
            </a>{" "}
            answers most questions.
          </Text>
        </header>
      </div>
    </ShopShell>
  );
}
