/**
 * Pod health, section REACTIONS & AUTOMATIONS: the metrics registered for it,
 * in display order. Each metric is its own file in this folder (`<name>.ts`,
 * key `reactions.<name>`).
 */

import type { MetricDefinition } from "../types.js";
import { aiCapsMetric } from "./ai-caps.js";
import { automationSuccessMetric } from "./automation-success.js";
import { chainDepthMetric } from "./chain-depth.js";
import { deadRulesMetric } from "./dead-rules.js";
import { neverRanMetric } from "./never-ran.js";
import { ruleOutcomesMetric } from "./rule-outcomes.js";
import { unfilteredWebhooksMetric } from "./unfiltered-webhooks.js";

export const REACTION_METRICS: readonly MetricDefinition[] = [
  ruleOutcomesMetric,
  deadRulesMetric,
  chainDepthMetric,
  automationSuccessMetric,
  neverRanMetric,
  aiCapsMetric,
  unfilteredWebhooksMetric,
];
