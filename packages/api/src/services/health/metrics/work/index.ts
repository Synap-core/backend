/**
 * Pod health, section WORK: the metrics registered for it, in display order.
 * Each metric is its own file in this folder (`<name>.ts`, key `work.<name>`).
 * Their population is ONE predicate (`./population.ts`).
 */

import type { MetricDefinition } from "../types.js";
import { asksPerDayMetric } from "./asks-per-day.js";
import { closedProperlyMetric } from "./closed-properly.js";
import { filedIntoGoalMetric } from "./filed-into-goal.js";
import { holdsWithoutWaitMetric } from "./holds-without-wait.js";
import { linkUseMetric } from "./link-use.js";
import { onPlaybookMetric } from "./on-playbook.js";
import { openWithoutWaitMetric } from "./open-without-wait.js";
import { owedToPersonMetric } from "./owed-to-person.js";
import { reconcilerWouldCloseMetric } from "./reconciler-would-close.js";
import { stuckMetric } from "./stuck.js";
import { timeInStageMetric } from "./time-in-stage.js";

export const WORK_METRICS: readonly MetricDefinition[] = [
  stuckMetric,
  closedProperlyMetric,
  onPlaybookMetric,
  timeInStageMetric,
  owedToPersonMetric,
  filedIntoGoalMetric,
  linkUseMetric,
  holdsWithoutWaitMetric,
  openWithoutWaitMetric,
  reconcilerWouldCloseMetric,
  asksPerDayMetric,
];
