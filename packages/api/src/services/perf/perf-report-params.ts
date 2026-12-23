/**
 * `perf.report`'s arguments, in a module of their own: the verb table
 * (`builtin-verbs.ts`) imports them at load, while the read
 * (`perf-report.ts`) and the access layer it uses load only when it runs.
 */

import { z } from "zod";

export const perfReportParams = z
  .object({
    /** Window start, ISO (default: an hour before `until`). */
    since: z.string().datetime({ offset: true }).optional(),
    /** Window end, ISO (default: now). */
    until: z.string().datetime({ offset: true }).optional(),
  })
  .strict();

export type PerfReportParams = z.infer<typeof perfReportParams>;
