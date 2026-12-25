/**
 * Automations a template install left out because the pod's own built-in tools
 * were not there yet.
 *
 * On a new pod those tools are seeded once an owner exists. An install seeds
 * them itself when it can; when it cannot, what runs one of them is left out,
 * the install says so (`WAITS_FOR_TOOLS`), and the definitions are kept on the
 * space (`settings.template.waitingForTools`). Whoever seeds the tools then
 * calls `addWaitingAutomations`: each is added through the same door as an
 * install, as the person who installed it, in the state its template says. The
 * one rule of that door (`judgeTemplateAutomation`) keeps one that exists, or
 * that a person took away, from being made again.
 */
import { createLogger } from "@synap-core/core";
import {
  and,
  db,
  drizzleSql,
  eq,
  isNull,
  readTemplateState,
  withAdvisoryLock,
  workspaces,
  writeTemplateState,
  type TemplateState,
} from "@synap/database";

import { postWorkspaceLayersConverged } from "../capabilities/install-layers.js";

const logger = createLogger({ module: "waiting-automations" });

type Waiting = NonNullable<TemplateState["waitingForTools"]>[string];

/** What the install says of each one it left out. */
export const WAITS_FOR_TOOLS =
  "It uses this pod's built-in tools, which are not ready yet. The pod adds it by itself when they are";

/** Keep what `slug` left out here; none = nothing waits any more. */
export async function recordWaitingForTools(
  workspaceId: string,
  slug: string,
  left: {
    userId: string;
    agentUserId?: string;
    automations: readonly object[];
    actionPlacements?: readonly object[];
  }
): Promise<void> {
  const names = new Set(
    left.automations.map((a) => (a as { name: string }).name)
  );
  const buttons = (left.actionPlacements ?? []).filter((p) => {
    const { kind, ref } = p as { kind?: string; ref?: string };
    return kind === "automation" && !!ref && names.has(ref);
  });
  // Almost every install: nothing waits, and nothing did. No lock for that.
  if (names.size === 0) {
    const [row] = await db
      .select({ settings: workspaces.settings })
      .from(workspaces)
      .where(eq(workspaces.id, workspaceId))
      .limit(1);
    if (!readTemplateState(row?.settings)?.waitingForTools?.[slug]) return;
  }
  await writeTemplateState(db, workspaceId, (current) => {
    const { [slug]: before, ...others } = current?.waitingForTools ?? {};
    if (names.size === 0 && !before) return null;
    const next: Record<string, Waiting> =
      names.size === 0
        ? others
        : {
            ...others,
            [slug]: {
              userId: left.userId,
              ...(left.agentUserId ? { agentUserId: left.agentUserId } : {}),
              automations: left.automations as Waiting["automations"],
              ...(buttons.length > 0
                ? {
                    actionPlacements: buttons as Waiting["actionPlacements"],
                  }
                : {}),
            },
          };
    return { waitingForTools: Object.keys(next).length > 0 ? next : null };
  });
}

/** Add what waits on every space. Never throws: what fails waits again. */
export async function addWaitingAutomations(): Promise<void> {
  try {
    await withAdvisoryLock("synap:seed", "waiting-automations", async () => {
      const rows = await db
        .select({ id: workspaces.id, settings: workspaces.settings })
        .from(workspaces)
        .where(
          and(
            isNull(workspaces.archivedAt),
            drizzleSql`${workspaces.settings} #> '{template,waitingForTools}' is not null`
          )
        );
      for (const row of rows)
        for (const [slug, waiting] of Object.entries(
          readTemplateState(row.settings)?.waitingForTools ?? {}
        ))
          await addTo(row.id, slug, waiting).catch((err: unknown) =>
            logger.warn(
              { err, workspaceId: row.id, slug },
              "What waited for the pod's built-in tools was not added (it waits again)"
            )
          );
    });
  } catch (err) {
    logger.warn({ err }, "What waits for the pod's built-in tools: not read");
  }
}

async function addTo(
  workspaceId: string,
  slug: string,
  waiting: Waiting
): Promise<void> {
  const { applyPackagePostWorkspace } =
    await import("../package-apply-post-workspace.js");
  // It keeps or clears what waits by itself (`recordWaitingForTools`).
  const post = await applyPackagePostWorkspace({
    workspaceId,
    userId: waiting.userId,
    agentUserId: waiting.agentUserId,
    scopes: [],
    body: {
      _meta: { slug },
      automations: waiting.automations,
      ...(waiting.actionPlacements
        ? { actionPlacements: waiting.actionPlacements }
        : {}),
    } as unknown as Parameters<typeof applyPackagePostWorkspace>[0]["body"],
  });
  logger.info(
    { workspaceId, slug, automations: post.automations },
    "Added what waited for the pod's built-in tools"
  );
  if (!postWorkspaceLayersConverged(post)) return;
  const { finishWhatWaited } = await import("../template-apply-finisher.js");
  await finishWhatWaited({
    workspaceId,
    slug,
    userId: waiting.userId,
    post,
    waited: (line) => line.includes(WAITS_FOR_TOOLS),
  });
}
