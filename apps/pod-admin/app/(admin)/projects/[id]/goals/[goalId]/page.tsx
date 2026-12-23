"use client";

/**
 * A goal inside its project: /projects/[id]/goals/[goalId] (founder, 21 Dec
 * 2026: "a goal page is a promise and its progress, inside the project";
 * design note 94361622 §6).
 *
 * This screen renders ONE goal so the reader can see whether it is getting
 * closer and what it needs. It is the goal's own page (`GoalObject`: Done
 * when, Needs you, Moving, Produced) drawn in the admin shell, so the
 * project's sidebar stays with this goal's row marked, under the lens path
 * Projects / <Project> / Goals / <Goal>. `/open/track/<id>` keeps working
 * for a link from outside and draws the same page in the receiver card.
 */

import { useParams } from "next/navigation";
import { useMemo } from "react";
import {
  resolveObjectNoun,
  resolveObjectNounPlural,
} from "@synap-core/types/vocabulary";
import { navHref } from "../../../../../../lib/console-nav";
import { useConsoleLocale } from "../../../../../../lib/i18n/locale-provider";
import { trpc } from "../../../../../../lib/trpc";
import { FrameProjectProvider } from "../../../../../_lib/lens/frame-project";
import { projectGoalHref } from "../../../../../_lib/lens/hrefs";
import { objectPage } from "../../../../../_lib/object/content/markdown-model";
import { consoleFrame } from "../../../../../_lib/object/views/object-frame";
import { GoalObject } from "../../../../../_lib/object/views/goal-object";
import {
  scopeGoalsHref,
  scopeHref,
} from "../../../../components/scope-nav/scope";

export default function ProjectGoalPage() {
  const { id, goalId } = useParams<{ id: string; goalId: string }>();
  const locale = useConsoleLocale();
  const project = trpc.projects.get.useQuery(
    { id },
    { retry: false, staleTime: 30_000 }
  );
  const projectName =
    project.data?.project.name ?? resolveObjectNoun("project", locale);
  const frame = useMemo(() => {
    const scope = { kind: "project" as const, id };
    const base = consoleFrame({
      label: resolveObjectNounPlural("track", locale),
      href: scopeGoalsHref(scope) ?? navHref("projects"),
    });
    return {
      ...base,
      // Projects / <Project> / Goals / <Goal>: where the goal sits.
      breadcrumb: (title: string) => [
        {
          label: resolveObjectNounPlural("project", locale),
          href: navHref("projects"),
        },
        { label: projectName, href: scopeHref(scope, { kind: "home" }) },
        {
          label: resolveObjectNounPlural("track", locale),
          href: scopeGoalsHref(scope) ?? undefined,
        },
        { label: title },
      ],
      pathFor: (kind: string, other: string) =>
        kind === "track"
          ? projectGoalHref(id, other)
          : (objectPage(kind, other) ?? navHref("projects")),
    };
  }, [id, locale, projectName]);
  // A goal its Home opens stays in this project.
  return (
    <FrameProjectProvider projectId={id}>
      <GoalObject id={goalId} frame={frame} />
    </FrameProjectProvider>
  );
}
