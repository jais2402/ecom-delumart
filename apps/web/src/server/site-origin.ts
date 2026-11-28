import "./server-only";
import { env } from "./env";

/**
 * The site's public origin from APP_ORIGIN, or null when the configuration is not usable (a build
 * without environment, where there is nothing to point a canonical address at). Used for canonical
 * addresses, the sitemap and robots.txt; never hard-coded.
 */
export function siteOrigin(): string | null {
  try {
    return env().appOrigin;
  } catch {
    return null;
  }
}
