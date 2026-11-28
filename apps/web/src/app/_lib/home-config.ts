/**
 * Tunable numbers of the home page (CLAUDE.md invariant 10: no literals in feature code). Kept
 * apart from the server configuration because the browser also derives the rails when the page
 * was built without products. There are no money thresholds: the "cheap" and "expensive" rails
 * are the cheapest and dearest products, so only counts are needed.
 */
export const HOME_CONFIG = {
  hero: {
    /** Featured products in the hero carousel: the dearest, those with a photo first. */
    slideCount: 4,
    /** Milliseconds between slides; the carousel stops under reduced motion, on hover and focus, and after Pause. */
    autoplayMs: 6000,
  },
  hotPicks: {
    /** Products in "Today's hot picks" (those with a real reduced price). */
    count: 10,
  },
  handPicked: {
    /** Products in each tab of "Hand-picked for you". */
    perTab: 10,
  },
  shops: {
    /** Shop names in the logo row: the shops with the most products. */
    count: 6,
  },
  topPicks: {
    /** Products in each tab of "Top picks". */
    perTab: 10,
  },
  rails: {
    /** Products in "Lowest prices" (the cheapest). */
    pocketChangeCount: 10,
    /** Products in "Premium picks" (the dearest after the hero's). */
    bigFlexCount: 10,
  },
} as const;
