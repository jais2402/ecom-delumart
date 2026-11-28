import { catalogDepartments } from "@delulu/db/runtime";
import { webPool } from "@/server/db";
import { route } from "@/server/http";
import { RATE_RULES } from "@/server/rate-limit";
import { departmentView } from "@/server/views";

/**
 * GET /api/v1/catalog/departments: the departments with their sub-categories and how many published
 * products each holds (decision #27). Public and cacheable; never reads the session. The counts are
 * the products the public catalogue lists; no time and no seller is returned.
 */
export const GET = route(
  { auth: "public", rateLimits: [{ rule: RATE_RULES.departmentsAddress }] },
  async () => ({ json: { items: (await catalogDepartments(webPool())).map(departmentView) } }),
);
