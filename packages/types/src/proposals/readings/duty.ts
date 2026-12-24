/**
 * The reading of an agent's ask to add a DUTY (`agentDuty/create`, filed by
 * `addAgentDuty` in the pod; founder decisions of 30 Nov 2026: an agent adds
 * a duty only by proposal). What the person approves is the duty itself: its
 * name, its one sentence, the skills it loads, the write mode it suggests
 * and whether it runs as a worker — read from the payload the pod stored
 * (`data.duty`), never guessed. Pure.
 */

export interface DutyRequestView {
  label: string;
  sentence: string;
  skills: string[];
  writeMode: "ask-first" | "create-with-undo" | null;
  worker: boolean;
}

const rec = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;

/** The duty asked for, or null when the payload carries none. */
export function dutyRequestView(payload: unknown): DutyRequestView | null {
  const top = rec(payload);
  const duty = rec(top?.duty) ?? rec(rec(top?.data)?.duty);
  if (!duty) return null;
  const label = typeof duty.label === "string" ? duty.label.trim() : "";
  const sentence =
    typeof duty.sentence === "string" ? duty.sentence.trim() : "";
  if (!label || !sentence) return null;
  return {
    label,
    sentence,
    skills: Array.isArray(duty.skills)
      ? duty.skills.filter((s): s is string => typeof s === "string")
      : [],
    writeMode:
      duty.writeMode === "ask-first" || duty.writeMode === "create-with-undo"
        ? duty.writeMode
        : null,
    worker: duty.worker === true,
  };
}
