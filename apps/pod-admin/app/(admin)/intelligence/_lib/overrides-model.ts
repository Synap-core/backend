/**
 * What the Overrides section (Models tab) shows, as pure functions over
 * `agentConfigs.modelOverrides` and `aiProviders.selectable`: one row per
 * person, space or older per-agent choice, each with the model it runs on
 * said in words, and the choices the Add dialog offers.
 *
 * Precedence (applied on every turn by the pod, `loadAgentTurnOverrides`):
 * a person's choice for one agent in one space, then the person's model,
 * then the space's model, then the pod default.
 */

import type { SelectableLike } from "./intelligence-model";

/** `agentConfigs.modelOverrides`, the fields this section reads. */
export interface OverridesLike {
  spaces: Array<{
    workspaceId: string;
    spaceName: string | null;
    modelId: string;
  }>;
  people: Array<{
    userId: string;
    personName: string | null;
    email: string | null;
    modelId: string;
  }>;
  agentChoices: Array<{
    id: string;
    userId: string;
    personName: string | null;
    workspaceId: string;
    spaceName: string | null;
    agentType: string;
    modelId: string;
  }>;
}

export type OverrideRow =
  | {
      kind: "person";
      key: string;
      userId: string;
      title: string;
      model: string;
      /** The stored model is no longer offered: turns fall to the next level. */
      missing: boolean;
    }
  | {
      kind: "space";
      key: string;
      workspaceId: string;
      title: string;
      model: string;
      missing: boolean;
    }
  | {
      kind: "agent";
      key: string;
      id: string;
      title: string;
      model: string;
      missing: boolean;
    };

/** A model id said in words: its label and provider, or that it is gone. */
export function modelWords(
  modelId: string,
  models: readonly SelectableLike[]
): { text: string; missing: boolean } {
  const m = models.find((x) => x.id === modelId);
  return m
    ? { text: `${m.label} · ${m.providerName}`, missing: false }
    : { text: `${modelId} (no longer offered)`, missing: true };
}

/**
 * The rows, in the order they win: people, then spaces, then older
 * per-agent choices (each beats its person's and space's model, for one
 * agent in one space).
 */
export function overrideRows(
  data: OverridesLike,
  models: readonly SelectableLike[]
): OverrideRow[] {
  const rows: OverrideRow[] = [];
  for (const p of data.people) {
    const w = modelWords(p.modelId, models);
    rows.push({
      kind: "person",
      key: `person:${p.userId}`,
      userId: p.userId,
      title: p.personName ?? "A person no longer on this pod",
      model: w.text,
      missing: w.missing,
    });
  }
  for (const s of data.spaces) {
    const w = modelWords(s.modelId, models);
    rows.push({
      kind: "space",
      key: `space:${s.workspaceId}`,
      workspaceId: s.workspaceId,
      title: s.spaceName ?? "A space that no longer exists",
      model: w.text,
      missing: w.missing,
    });
  }
  for (const a of data.agentChoices) {
    const w = modelWords(a.modelId, models);
    rows.push({
      kind: "agent",
      key: `agent:${a.id}`,
      id: a.id,
      title: `${a.personName ?? "A person"} in ${a.spaceName ?? "a space"}, ${a.agentType} agent`,
      model: w.text,
      missing: w.missing,
    });
  }
  return rows;
}

/** What runs when nothing is chosen, said once on the section. */
export function podDefaultWords(models: readonly SelectableLike[]): string {
  const d = models.find((m) => m.isDefault);
  return d
    ? `${d.label} · ${d.providerName}`
    : "the AI service's own choice (no model is on)";
}

/**
 * The targets the Add dialog offers for a kind: every space or person,
 * those that already have a model marked so choosing one changes it.
 */
export function targetOptions(
  kind: "space" | "person",
  candidates: ReadonlyArray<{ id: string; label: string }>,
  data: OverridesLike
): Array<{ key: string; label: string }> {
  const taken = new Set(
    kind === "space"
      ? data.spaces.map((s) => s.workspaceId)
      : data.people.map((p) => p.userId)
  );
  return candidates.map((c) => ({
    key: c.id,
    label: taken.has(c.id) ? `${c.label} (has a model: change it)` : c.label,
  }));
}

/**
 * The model one person's AI runs on, in words (an agent page's Runs on): the
 * person's own choice when it is still offered, else the pod default (the
 * pod's precedence, `loadAgentTurnOverrides`, outside any space). A model id
 * is never shown: a stored choice no longer offered falls to the default,
 * as turns do. `null` when nothing is on (no default model).
 */
export function personModelWords(
  userId: string | null,
  data: Pick<OverridesLike, "people"> | null | undefined,
  models: readonly SelectableLike[]
): { text: string; own: boolean } | null {
  const chosen = userId
    ? data?.people.find((p) => p.userId === userId)
    : undefined;
  const own = chosen ? models.find((m) => m.id === chosen.modelId) : undefined;
  if (own) return { text: `${own.label} · ${own.providerName}`, own: true };
  const d = models.find((m) => m.isDefault);
  return d ? { text: `${d.label} · ${d.providerName}`, own: false } : null;
}
