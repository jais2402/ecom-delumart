import { jsonLdString } from "../_lib/seo";

/** One `<script type="application/ld+json">`; the JSON is escaped so listing text cannot close the tag. */
export function JsonLd({ data }: { data: unknown }) {
  return (
    <script
      type="application/ld+json"
      // biome-ignore lint/security/noDangerouslySetInnerHtml: JSON-LD must be raw script text; jsonLdString escapes <, > and &
      dangerouslySetInnerHTML={{ __html: jsonLdString(data) }}
    />
  );
}
