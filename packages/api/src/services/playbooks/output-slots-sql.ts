/**
 * The ONE projection of a playbook's STAGE output slots, for
 * `playbookOutputKinds` (`@synap-core/types/cell-bridge`, THE union rule):
 * each stage reduced to `{ expectedOutputs }`, in stage order, so the rule's
 * stage cap counts the same stages it would on the whole row. Never the
 * stages' other fields. Pass it as `stages` beside the row's own
 * `expected_outputs`.
 *
 * Read by the Home's "made" read (`services/lifecycle/homes.ts`), the space
 * health check `produced-vs-declared`
 * (`services/space-contract/space-health-sources.ts`) and the space-relevance
 * rule's facts (`services/automations/space-relevance.ts`).
 */
import { drizzleSql, playbooks } from "@synap/database";
import type { SQL } from "drizzle-orm";

export function playbookStageOutputSlotsSql(): SQL<unknown> {
  return drizzleSql<unknown>`coalesce((
        select jsonb_agg(jsonb_build_object('expectedOutputs', st.s -> 'expectedOutputs') order by st.n)
          from jsonb_array_elements(
            case when jsonb_typeof(${playbooks.stages}) = 'array'
                 then ${playbooks.stages} else '[]'::jsonb end
          ) with ordinality as st(s, n)
      ), '[]'::jsonb)`;
}
