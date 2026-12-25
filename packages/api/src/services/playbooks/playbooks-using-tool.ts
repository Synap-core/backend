/**
 * The playbooks that DECLARE a tool: what the reply to a search for that tool,
 * or to a run of it, names first.
 *
 * Why: the last thing an agent does before it works by hand is to look for a
 * tool ("send an email", `search_external`). It had seen the right playbook
 * and went past it (raw runs, 25 Dec 2026). A playbook lists the tools its run
 * may use (`playbooks.tools`, a stage's `tools`), by verb or by intent, so the
 * tool leads back to the work it belongs to. Declared, never words.
 *
 * Only tools that reach OUTSIDE the pod's own records count: half the
 * playbooks may read or write a record, which says nothing about the wish.
 */
import { createLogger } from "@synap-core/core";
import { and, db, eq, inArray, isNotNull } from "@synap/database";
import { focusSessions, skills, type Playbook } from "@synap/database/schema";
import { isPodDataRunTool, readToolsList } from "@synap/playbooks";
import { tokenize } from "../routing/suggest-routes.js";
import { madeFor, playbookFitsState, readRecordFaces } from "./record-state.js";
import { START_RULE, STARTABLES_UNREAD } from "./start-rule.js";
import { readStartables, startableLine } from "./startable.js";
import { startedByHand } from "./work-on-things.js";

const logger = createLogger({ module: "playbooks-using-tool" });

/** Playbooks named; `more` counts the rest. */
export const USING_LISTED = 8;

/** Intents and verbs that only read or write the pod's own records. */
const RECORD_TOOLS: ReadonlySet<string> = new Set([
  "fetch_record",
  "list_records",
  "create_entity",
  "create_relation",
  "update_entity",
  "update_entities",
  "propose_entity_graph",
  "resolve_identity",
]);

const outward = (tool: string) =>
  !RECORD_TOOLS.has(tool) &&
  !isPodDataRunTool(tool) &&
  !tool.startsWith("entity.") &&
  !tool.startsWith("entity_facet.");

/** Every outward tool a playbook, or one of its stages, declares. PURE. */
export function declaredTools(
  playbook: Pick<Playbook, "tools" | "stages">
): string[] {
  const stages: unknown[] = Array.isArray(playbook.stages)
    ? playbook.stages
    : [];
  return [
    ...new Set([
      ...readToolsList(playbook.tools),
      ...stages.flatMap((s) =>
        readToolsList((s as { tools?: unknown } | null)?.tools)
      ),
    ]),
  ].filter(outward);
}

/** The tools a search for an intent is about: its best covered matches. PURE. */
export function toolsFound(
  matches: ReadonlyArray<{
    action: { verbId?: string | null; intent?: string | null };
    termCoverage?: { hit: number };
  }>
): string[] {
  const best = Math.max(0, ...matches.map((m) => m.termCoverage?.hit ?? 0));
  return matches
    .filter((m) => best > 0 && m.termCoverage?.hit === best)
    .flatMap((m) => [m.action.verbId, m.action.intent])
    .filter((t): t is string => typeof t === "string");
}

/** The tools of these rows whose own name or intent shares a word with `query`. PURE. */
export function toolsNamed(
  query: string,
  rows: ReadonlyArray<{
    verbs?: ReadonlyArray<{ id: string; intent?: string | null }>;
  }>
): string[] {
  const asked = tokenize(query);
  return rows
    .flatMap((r) => (r.verbs ?? []).flatMap((v) => [v.id, v.intent]))
    .filter(
      (t): t is string =>
        typeof t === "string" &&
        [...tokenize(t.replace(/_/g, " ")).keys()].some((w) => asked.has(w))
    );
}

export interface PlaybooksUsingTool {
  note: string;
  playbooks: Array<{
    name: string;
    for?: string;
    /** The kind or role it is made for: start it with such a record. */
    worksOn?: string;
    start: {
      tool: "synap_start_session";
      args: { templateId: string; subjectEntityId?: string };
    };
  }>;
  more?: number;
}

/**
 * `tools`: verb ids or intents, as a reply or a call names them. `entityId`:
 * the record the call is about, when it names one: a playbook it is past is
 * left out. `sessionId`: a run that already follows a playbook is told nothing.
 * `undefined` = none declares it, or this key reads no playbooks.
 */
export async function playbooksUsingTool(p: {
  userId: string;
  agentUserId?: string | null;
  tools: readonly string[];
  entityId?: string;
  sessionId?: string | null;
}): Promise<PlaybooksUsingTool | typeof STARTABLES_UNREAD | undefined> {
  const named = [...new Set(p.tools)].filter(outward);
  if (named.length === 0) return undefined;
  try {
    if (p.sessionId) {
      const [session] = await db
        .select({ playbookId: focusSessions.playbookId })
        .from(focusSessions)
        .where(eq(focusSessions.id, p.sessionId));
      if (session?.playbookId) return undefined;
    }
    const intents = await db
      .select({ intent: skills.intent })
      .from(skills)
      .where(and(inArray(skills.name, named), isNotNull(skills.intent)));
    const wanted = new Set(
      [...named, ...intents.map((i) => String(i.intent))].filter(outward)
    );
    const work = (await readStartables(p))?.work ?? [];
    const using = work.filter(
      (w) => startedByHand(w) && declaredTools(w).some((t) => wanted.has(t))
    );
    if (using.length === 0) return undefined;
    const faces = p.entityId
      ? await readRecordFaces(p.userId, [p.entityId])
      : [];
    const fits = using.flatMap((playbook) => {
      const as = faces.filter((f) => f.slug === madeFor(playbook));
      if (as.length === 0) return [{ playbook, subject: undefined }];
      return as.some((f) => playbookFitsState(playbook, f) > 0)
        ? [{ playbook, subject: p.entityId }]
        : [];
    });
    if (fits.length === 0) return undefined;
    return {
      note: `These playbooks use this tool as one of their steps. ${START_RULE} When one is the work asked for, start it instead of using the tool by hand. None is: go on.`,
      playbooks: fits.slice(0, USING_LISTED).map(({ playbook: u, subject }) => {
        const line = startableLine(u.description, 80);
        const worksOn = madeFor(u);
        return {
          name: u.name,
          ...(line ? { for: line } : {}),
          ...(worksOn ? { worksOn } : {}),
          start: {
            tool: "synap_start_session" as const,
            args: {
              templateId: u.id,
              ...(subject ? { subjectEntityId: subject } : {}),
            },
          },
        };
      }),
      ...(fits.length > USING_LISTED
        ? { more: fits.length - USING_LISTED }
        : {}),
    };
  } catch (err) {
    logger.warn({ err }, "playbooks that use this tool NOT read");
    return STARTABLES_UNREAD;
  }
}
