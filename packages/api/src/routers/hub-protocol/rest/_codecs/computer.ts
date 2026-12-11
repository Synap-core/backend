/**
 * A computer as the doors its Synap CLI calls name it — Hub Protocol REST
 * schemas shared by the waker's poll (`GET /computers/me/wakes`, its 200 and
 * its 426) and any other door that refuses a CLI below the minimum (the run
 * claim). Mirrors `ComputerWakeView` (`computerWakeView`,
 * services/machine-roster.ts, the ONE builder) and `CliOutdatedRefusal`
 * (services/cli-minimum.ts).
 */

import { z } from "@hono/zod-openapi";
import { CLI_OUTDATED } from "@synap-core/types/agents";

/** The computer, as every answer to its CLI names it (`computerWakeView`). */
export const ComputerWakeViewSchema = z.object({
  id: z.string(),
  name: z.string().nullable(),
  /** "Update automatically": update the CLI itself when it is out of date. */
  autoUpdate: z.boolean(),
  /** The folders its person added to what it trusts (`[]` = none added). */
  trustedFolders: z.array(z.string()),
});

/**
 * What a CLI below the minimum is answered (426), with its computer; `null`
 * when the caller runs on no computer (the run claim of an agent with no host
 * computer). The waker's poll always names its computer.
 */
export const CliOutdatedSchema = z
  .object({
    code: z.literal(CLI_OUTDATED),
    error: z.string(),
    minimum: z.string(),
    current: z.string(),
    computer: ComputerWakeViewSchema.nullable(),
  })
  .openapi("CliOutdated");
