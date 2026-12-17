"use client";

/**
 * WHAT AN IMPORT RUN MADE — the result at the top of the run's body once a
 * proposal of the run is approved (decision 99b638b1, "Home = result page +
 * one invitation"): the records it made, as marks by kind (capped, then
 * "Show all N"); the projects and the views it made, each a door to its own
 * page; and ONE filled button, "Create this vault's home", when the pod holds
 * the playbook that draws it (`made.homeInvite`; none: OMIT, no bento is
 * drawn by default).
 *
 * The button runs that playbook through the one run door (`playbooks.run`)
 * with what the pod asked for, in the import's space; what the door answered
 * is read the way the health page reads it (`runOutcome` / `runFailure`) and
 * told in a toast with its door (the run, the request, the draft), or why it
 * did not start. Once a run exists the button steps back to a door to it, so
 * a second press never starts a second run.
 *
 * Every count and every door is the pod's (`made`, the server's
 * `import-run-made.ts`); nothing is derived here but the arrangement
 * (`import-run-model.ts`).
 */

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { Button, addToast } from "@heroui/react";
import {
  humanizeToken,
  resolveObjectNoun,
  resolveObjectNounPlural,
} from "@synap-core/types/vocabulary";
import { isUuid } from "../../../../lib/format";
import { trpc } from "../../../../lib/trpc";
import { SectionCard } from "../../../(admin)/components/section-card";
import {
  runFailure,
  runOutcome,
} from "../../../(admin)/health/_lib/health-page-model";
import { objectPage } from "../content/markdown-model";
import { importRunT } from "./copy";
import {
  MADE_ROWS_SHOWN,
  homeRunNotice,
  type HomeNotice,
  type RunMade,
} from "./import-run-model";

type T = ReturnType<typeof importRunT>;

const LINK =
  "min-w-0 break-words rounded-sm text-[13px] text-foreground underline decoration-foreground/30 underline-offset-2 hover:decoration-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40";
const ROW =
  "flex flex-wrap items-baseline gap-x-2 gap-y-0.5 border-b border-foreground/[0.05] py-2 last:border-b-0";
const QUIET = "text-[12px] text-foreground/65 [overflow-wrap:anywhere]";
const MARK =
  "inline-flex items-baseline gap-1 rounded-md bg-foreground/[0.05] px-2 py-0.5 text-[12.5px] text-foreground/85";
const SHOW_ALL = "-ml-3 self-start";

export function ImportRunMadeSection({
  made,
  canMakeHome,
}: {
  made: RunMade;
  /** The reader may start the home's run (the run's owner). */
  canMakeHome: boolean;
}) {
  const t = importRunT();
  const invite = canMakeHome ? made.homeInvite : null;
  return (
    <SectionCard
      variant="flat"
      title={t("made.title")}
      actions={
        invite ? (
          <MakeHome
            playbookId={invite.playbookId}
            what={invite.params.what}
            workspaceId={made.workspaceId}
          />
        ) : undefined
      }
    >
      {made.total > 0 && (
        <div data-made-kinds="" className="flex flex-col gap-1.5">
          <p className="text-[13px] font-medium tabular-nums text-foreground">
            {t("made.total", { n: made.total })}
          </p>
          <Capped
            items={made.byKind}
            group={t("made.total", { n: made.total })}
            as="marks"
            render={(k) => (
              <li key={k.kind} className={MARK} data-made-kind={k.kind}>
                <span className="tabular-nums">
                  {t("made.kind", {
                    n: k.n,
                    noun:
                      k.n === 1
                        ? resolveObjectNoun(k.kind)
                        : resolveObjectNounPlural(k.kind),
                  })}
                </span>
              </li>
            )}
          />
        </div>
      )}
      {made.projects.length > 0 && (
        <MadeList
          heading={resolveObjectNounPlural("project")}
          count={made.projects.length}
          items={made.projects}
          render={(p) => {
            const href = objectPage("project", p.id);
            return (
              <li key={p.id} className={ROW} data-made-project={p.id}>
                {href ? (
                  <Link href={href} className={LINK}>
                    {p.name}
                  </Link>
                ) : (
                  <span className="text-[13px]">{p.name}</span>
                )}
                {p.reused && <span className={QUIET}>{t("made.reused")}</span>}
              </li>
            );
          }}
        />
      )}
      {made.views.length > 0 && (
        <MadeList
          heading={resolveObjectNounPlural("view")}
          count={made.views.length}
          items={made.views}
          render={(v) => {
            const href = objectPage("view", v.id);
            return (
              <li key={v.id} className={ROW} data-made-view={v.id}>
                {href ? (
                  <Link href={href} className={LINK}>
                    {v.name}
                  </Link>
                ) : (
                  <span className="text-[13px]">{v.name}</span>
                )}
                {v.viewType && (
                  <span className={QUIET}>{humanizeToken(v.viewType)}</span>
                )}
              </li>
            );
          }}
        />
      )}
    </SectionCard>
  );
}

/** One list of doors under its kind's name and count. */
function MadeList<X>({
  heading,
  count,
  items,
  render,
}: {
  heading: string;
  count: number;
  items: X[];
  render: (item: X) => ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1">
      <h4 className="flex items-baseline gap-2 text-[12.5px] font-medium text-foreground/80">
        {heading}
        <span className="tabular-nums text-foreground/65">{count}</span>
      </h4>
      <Capped items={items} group={heading} as="rows" render={render} />
    </div>
  );
}

/** A list capped at `MADE_ROWS_SHOWN`, then "Show all N" in place. */
function Capped<X>({
  items,
  group,
  as,
  render,
}: {
  items: X[];
  /** What the list is, for "Show all N" read alone. */
  group: string;
  as: "rows" | "marks";
  render: (item: X) => ReactNode;
}) {
  const t = importRunT();
  const [all, setAll] = useState(false);
  const shown = all ? items : items.slice(0, MADE_ROWS_SHOWN);
  return (
    <>
      <ul
        className={as === "marks" ? "flex flex-wrap gap-1.5" : "flex flex-col"}
      >
        {shown.map(render)}
      </ul>
      {items.length > shown.length && (
        <Button
          size="sm"
          variant="light"
          radius="md"
          className={SHOW_ALL}
          aria-label={t("items.showAllOf", { n: items.length, group })}
          onPress={() => setAll(true)}
        >
          {t("items.showAll", { n: items.length })}
        </Button>
      )}
    </>
  );
}

/** Tells the person what the run door answered, with its door. */
function tell(t: T, notice: HomeNotice) {
  const description =
    notice.skills.length > 0
      ? t("made.home.blockedSkills", { skills: notice.skills.join(", ") })
      : (notice.detail ?? undefined);
  addToast({
    title: t(notice.key),
    color: notice.color,
    ...(description ? { description } : {}),
    endContent: notice.href ? (
      <Button as={Link} href={notice.href} size="sm" variant="flat" radius="md">
        {t("made.home.open")}
      </Button>
    ) : undefined,
  });
}

/**
 * "Create this vault's home": the page's ONE filled button while a home can
 * be made; once a run (or the request for one) exists, a door to it.
 */
function MakeHome({
  playbookId,
  what,
  workspaceId,
}: {
  playbookId: string;
  what: string;
  workspaceId: string | null;
}) {
  const t = importRunT();
  const [started, setStarted] = useState<string | null>(null);
  const run = trpc.playbooks.run.useMutation({
    onSuccess: (answer) => {
      const notice = homeRunNotice(runOutcome(answer));
      if (notice.started && notice.href) setStarted(notice.href);
      tell(t, notice);
    },
    onError: (error) => tell(t, homeRunNotice(runFailure(error))),
  });
  if (started) {
    return (
      <Button
        as={Link}
        href={started}
        size="sm"
        radius="md"
        variant="flat"
        data-made-home="started"
      >
        {t("made.home.open")}
      </Button>
    );
  }
  return (
    <Button
      size="sm"
      radius="md"
      color="primary"
      variant="solid"
      data-made-home="invite"
      isLoading={run.isPending}
      onPress={() =>
        run.mutate({
          playbookId,
          params: { what },
          // The import's space: the home is made where its records are.
          ...(workspaceId && isUuid(workspaceId) ? { workspaceId } : {}),
        })
      }
    >
      {t("made.home")}
    </Button>
  );
}
