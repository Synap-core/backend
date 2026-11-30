/**
 * An agent's ask to add a duty (`agentDuty/create`), drawn as the ONE record
 * it creates: the duty's name as the title, then what it does, the skills it
 * loads, the write mode it suggests and whether it runs as a worker. Built
 * from the shared reading's body (`readProposal` → `{ kind: "duty" }`),
 * never from the raw payload.
 */
import {
  AGENT_WRITE_MODE_CHOICES,
  type AgentWriteMode,
} from "@synap-core/types/agents";
import type { DutyRequestView } from "@synap-core/types/proposals/readings";
import { proposalPageT } from "./copy";
import type { ProposedRecord, RecordField } from "./proposal-record-model";

const text = (s: string): RecordField["after"] => ({
  kind: "text",
  text: s,
  long: s.length > 120,
});

export function dutyRequestRecord(duty: DutyRequestView): ProposedRecord {
  const t = proposalPageT();
  const field = (
    key: string,
    label: string,
    after: RecordField["after"],
    wide = false
  ): RecordField => ({
    key,
    label,
    op: "add",
    before: undefined,
    after,
    stale: false,
    wide,
  });
  const mode = duty.writeMode
    ? (AGENT_WRITE_MODE_CHOICES.find(
        (c) => c.mode === (duty.writeMode as AgentWriteMode)
      )?.label ?? duty.writeMode)
    : t("duty.asApproved");
  return {
    ref: "single",
    title: duty.label,
    kind: null,
    op: "create",
    fields: [
      field("sentence", t("duty.sentence"), text(duty.sentence), true),
      ...(duty.skills.length
        ? [
            field("skills", t("duty.skills"), {
              kind: "tags",
              items: duty.skills,
            }),
          ]
        : []),
      field("writeMode", t("duty.writeMode"), text(mode)),
      field(
        "worker",
        t("duty.worker"),
        text(duty.worker ? t("duty.yes") : t("duty.no"))
      ),
    ],
  };
}
