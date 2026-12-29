"use client";

/**
 * A space's Extensions tab: ONE space's extensions (templates added onto it),
 * so the person can switch one off or on knowing what will change (founder,
 * 22 Dec 2026: off hides its views and types and stops its processes; every
 * record and link stays; it can be switched back on).
 *
 * At rest a row is its name, one line of counts and the switch; the row opens
 * to what it adds and what stays. Switching OFF asks first, with everything
 * it will touch by name; switching ON is direct. One the pod cannot switch
 * shows the pod's reason and no switch. The answer stays on the card in the
 * pod's own words: `proposed` is a success with a door to the request.
 */

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { Button, Switch } from "@heroui/react";
import { ChevronRight } from "lucide-react";
import type { TFunction } from "@synap-core/types/i18n";
import { formatAbsoluteDate } from "@synap-core/types/value-format";
import { resolveActionLabel } from "@synap-core/types/vocabulary";
import { trpc } from "../../../../../lib/trpc";
import { redirectToLoginIfUnauthorized } from "../../../../../lib/auth-redirect";
import { readableError } from "../../../../../lib/format";
import {
  useConsoleLocale,
  useT,
} from "../../../../../lib/i18n/locale-provider";
import { ErrorNote, errorDetail } from "../../../../_lib/copy-button";
import { ConfirmModal } from "../../../components/confirm-modal";
import {
  ResourceRow,
  ResourceRowEmpty,
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../../components/resource-row";
import { SectionCard } from "../../../components/section-card";
import { EXTENSIONS_CATALOGS, type en } from "./extensions-copy";
import {
  addedGroups,
  answerNotes,
  matchedByName,
  switchOffEffect,
  type AddedGroup,
  type SpaceExtension,
  type SwitchAnswer,
} from "./extensions-model";
import { OpensMarketplace } from "../../../marketplace/_lib/marketplace-link";

type T = TFunction<typeof en>;

type Last =
  | null
  | { kind: "answered"; name: string; answer: SwitchAnswer }
  | {
      kind: "failed";
      name: string;
      on: boolean;
      forbidden: boolean;
      detail: string;
    };

const codeOf = (err: unknown) =>
  (err as { data?: { code?: string | null } | null } | null)?.data?.code;

/** Both doors: the spaces' catalog (an install re-reads `workspaces` itself). */
const spaceTemplates = () => ({ filter: { kind: "template" as const } });

export function ExtensionsTab({ workspaceId }: { workspaceId: string }) {
  const t = useT(EXTENSIONS_CATALOGS);
  const utils = trpc.useUtils();
  // Never an old answer: the confirmation says what will change NOW, and a
  // request may have been approved on another page.
  const read = trpc.workspaces.extensions.useQuery(
    { workspaceId },
    { staleTime: 0, retry: false }
  );
  const set = trpc.workspaces.setExtension.useMutation();
  const [pending, setPending] = useState<string | null>(null);
  // By slug: the confirmation reads the list as it is now, never a copy.
  const [asked, setAsked] = useState<string | null>(null);
  const confirming =
    read.data?.extensions.find((e) => e.slug === asked) ?? null;
  const [last, setLast] = useState<Last>(null);
  // A switch sent for approval: held until the space shows it applied, so a
  // second press never files a second request.
  const [waiting, setWaiting] = useState<Record<string, "on" | "off">>({});

  async function switchTo(ext: SpaceExtension, on: boolean) {
    setLast(null);
    setPending(ext.slug);
    try {
      const answer = await set.mutateAsync({
        workspaceId,
        slug: ext.slug,
        on,
      });
      setLast({ kind: "answered", name: ext.name, answer });
      if (answer.status === "proposed") {
        setWaiting((w) => ({ ...w, [ext.slug]: on ? "on" : "off" }));
        void utils.proposals.invalidate();
      } else {
        // Everything that draws what the switch hides, shows, stops or starts.
        void utils.workspaces.invalidate();
        void utils.views.invalidate();
        void utils.profiles.invalidate();
        void utils.playbooks.invalidate();
        void utils.automations.invalidate();
        void utils.surfaces.invalidate();
      }
    } catch (err) {
      redirectToLoginIfUnauthorized(
        err as Parameters<typeof redirectToLoginIfUnauthorized>[0]
      );
      setLast({
        kind: "failed",
        name: ext.name,
        on,
        forbidden: codeOf(err) === "FORBIDDEN",
        detail: errorDetail(err),
      });
      // The space may have moved since the list was read.
      void utils.workspaces.extensions.invalidate();
    } finally {
      setPending(null);
      setAsked(null);
    }
  }

  let body: ReactNode;
  if (read.isError) {
    const code = codeOf(read.error);
    const noAccess = code === "FORBIDDEN" || code === "NOT_FOUND";
    body = (
      <ResourceRowError
        message={noAccess ? t("ext.noAccess") : t("ext.failed")}
        onRetry={noAccess ? undefined : () => void read.refetch()}
      />
    );
  } else if (!read.data) {
    body = (
      <div aria-busy="true">
        <ResourceRowSkeleton count={2} />
      </div>
    );
  } else if (read.data.extensions.length === 0) {
    body = (
      <div className="flex flex-col items-center pb-4">
        <ResourceRowEmpty message={t("ext.none")} />
        <OpensMarketplace request={spaceTemplates}>
          <Button
            as={Link}
            href="/marketplace"
            size="sm"
            variant="flat"
            radius="md"
          >
            {t("ext.none.door")}
          </Button>
        </OpensMarketplace>
      </div>
    );
  } else {
    body = (
      <>
        <div className="flex flex-col divide-y divide-foreground/[0.05]">
          {read.data.extensions.map((ext) => (
            <ExtensionRow
              key={ext.slug}
              ext={ext}
              t={t}
              // One switch at a time: a second would answer over the first.
              isDisabled={
                pending !== null ||
                (ext.slug in waiting && waiting[ext.slug] !== ext.state)
              }
              onSwitch={(on) =>
                on ? void switchTo(ext, true) : setAsked(ext.slug)
              }
            />
          ))}
        </div>
        <OpensMarketplace request={spaceTemplates}>
          <Button
            as={Link}
            href="/marketplace"
            size="sm"
            variant="light"
            radius="md"
            className="mt-2 self-start"
          >
            {t("ext.add")}
          </Button>
        </OpensMarketplace>
      </>
    );
  }

  return (
    <SectionCard title={t("ext.title")} hint={t("ext.hint")}>
      <Answer last={last} t={t} />
      {body}
      <ConfirmModal
        isOpen={confirming !== null}
        onClose={() => setAsked(null)}
        onConfirm={() => {
          if (confirming) void switchTo(confirming, false);
        }}
        title={t("off.title", { name: confirming?.name ?? "" })}
        consequence={confirming && <OffConsequence ext={confirming} t={t} />}
        confirmLabel={t("off.confirm")}
        cancelLabel={t("off.cancel")}
        confirmColor="warning"
        isPending={confirming !== null && pending === confirming.slug}
      />
    </SectionCard>
  );
}

function ExtensionRow({
  ext,
  t,
  isDisabled,
  onSwitch,
}: {
  ext: SpaceExtension;
  t: T;
  isDisabled: boolean;
  onSwitch: (on: boolean) => void;
}) {
  const locale = useConsoleLocale();
  const [open, setOpen] = useState(false);
  const isOn = ext.state === "on";

  if (ext.refusal !== null || !ext.adds) {
    return (
      <div className="flex flex-col pb-3">
        <ResourceRow
          primary={ext.name}
          status={{
            kind: "unknown",
            label: isOn ? t("state.on") : t("state.off"),
          }}
        />
        {ext.refusal && (
          <p className="px-3 type-meta leading-relaxed text-foreground/65">
            {ext.refusal}
          </p>
        )}
        <NotAdded ext={ext} t={t} />
      </div>
    );
  }

  const groups = addedGroups(ext.adds);
  const counts =
    groups.map((g) => t(`adds.${g.key}`, { n: g.count })).join(" · ") ||
    t("adds.none");
  const line = isOn
    ? counts
    : `${
        ext.offAt
          ? t("state.offSince", {
              date: formatAbsoluteDate(ext.offAt, Date.now(), { locale }),
            })
          : t("state.off")
      } · ${counts}`;

  return (
    <div className="flex flex-col">
      <ResourceRow
        leading={
          <ChevronRight
            className={`h-4 w-4 shrink-0 text-foreground/40 ${open ? "rotate-90" : ""}`}
            aria-hidden
          />
        }
        primary={ext.name}
        secondary={line}
        expanded={open}
        onSelect={() => setOpen((o) => !o)}
        actions={
          <Switch
            size="sm"
            isSelected={isOn}
            isDisabled={isDisabled}
            onValueChange={onSwitch}
            // The name as the switch's own (hidden) label: HeroUI drops a bare
            // `aria-label` from the input and points it at no element.
            classNames={{ label: "sr-only" }}
          >
            {ext.name}
          </Switch>
        }
      />
      <NotAdded ext={ext} t={t} />
      {open && (
        <div className="flex flex-col gap-3 pb-4 pl-10 pr-3 type-meta leading-relaxed text-foreground/65">
          {groups.length > 0 && (
            <Part title={isOn ? t("part.adds") : t("part.hidden")}>
              <Groups groups={groups} t={t} />
            </Part>
          )}
          <Stays ext={ext} t={t} />
        </div>
      )}
    </div>
  );
}

const NOT_ADDED_SHOWN = 3;

/** What its last install or update could not add: which, why, and what to do. */
function NotAdded({ ext, t }: { ext: SpaceExtension; t: T }) {
  const [all, setAll] = useState(false);
  if (!ext.notAdded) return null;
  const { count, items, canRetry } = ext.notAdded;
  const shown = all ? items : items?.slice(0, NOT_ADDED_SHOWN);
  return (
    <div className="flex flex-col items-start gap-1 px-3 pb-3 type-meta leading-relaxed text-foreground/65">
      <p className="font-medium text-warning">
        {t("notAdded.title", { n: count })}
      </p>
      {shown && (
        <ul className="flex flex-col gap-0.5">
          {shown.map((item, i) => (
            <li key={i}>
              {item.name && (
                <span className="font-medium text-foreground">
                  {item.name}:{" "}
                </span>
              )}
              {item.why}
            </li>
          ))}
        </ul>
      )}
      {items && !all && items.length > NOT_ADDED_SHOWN && (
        <Button
          size="sm"
          variant="light"
          radius="md"
          onPress={() => setAll(true)}
          aria-label={`${t("notAdded.all")}: ${ext.name}`}
        >
          {t("notAdded.all")}
        </Button>
      )}
      {!items ? (
        <p>{t("notAdded.others")}</p>
      ) : (
        <p>
          {[
            ...(items.some((i) => !i.setup) ? [t("notAdded.fix")] : []),
            ...(items.some((i) => i.setup) ? [t("notAdded.setup")] : []),
          ].join(" ")}
        </p>
      )}
      {canRetry ? (
        <Button
          as={Link}
          href={`/marketplace/updates/${encodeURIComponent(ext.slug)}`}
          aria-label={`${t("notAdded.door")}: ${ext.name}`}
          size="sm"
          variant="flat"
          radius="md"
        >
          {t("notAdded.door")}
        </Button>
      ) : (
        <p>{t("notAdded.reinstall")}</p>
      )}
    </div>
  );
}

/** What switching it off will do, before anything is sent. */
function OffConsequence({ ext, t }: { ext: SpaceExtension; t: T }) {
  if (!ext.adds) return null;
  const { hides, pauses, idle, unseen } = switchOffEffect(ext.adds);
  const byName = matchedByName(ext.adds);
  return (
    <div className="flex flex-col gap-3">
      {hides.length + pauses.length + unseen.length === 0 && (
        <p>{t("off.nothing")}</p>
      )}
      {hides.length > 0 && (
        <Part title={t("part.hides")}>
          <Groups groups={hides} t={t} />
        </Part>
      )}
      {pauses.length > 0 && (
        <Part title={t("part.pauses")}>
          <Groups groups={pauses} t={t} />
        </Part>
      )}
      {idle.length > 0 && (
        <Part title={t("part.idle")}>
          <Groups groups={idle} t={t} />
        </Part>
      )}
      {unseen.length > 0 && (
        <Part title={t("part.unseen")}>
          <Groups groups={unseen} t={t} />
        </Part>
      )}
      {byName.length > 0 && (
        <Part title={t("part.byName")}>
          <p>
            {t("byName.why")} {byName.join(", ")}
          </p>
        </Part>
      )}
      {ext.requiredBy.length > 0 && (
        <Part title={t("part.requiredBy")}>
          <p className="text-warning">
            {ext.requiredBy
              .map((r) =>
                t("requiredBy.item", { name: r.name, space: r.space.name })
              )
              .join(", ")}
          </p>
        </Part>
      )}
      <Stays ext={ext} t={t} />
      <p>{t("off.undo")}</p>
    </div>
  );
}

function Stays({ ext, t }: { ext: SpaceExtension; t: T }) {
  return (
    <>
      {ext.stays && (
        <Part title={t("part.stays")}>
          <p>
            {t("stays.records", { n: ext.stays.records })} {ext.stays.note}
          </p>
        </Part>
      )}
      {!!ext.openSessions && (
        <Part title={t("part.sessions")}>
          <p>{t("sessions.continue", { n: ext.openSessions })}</p>
        </Part>
      )}
    </>
  );
}

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <p className="font-medium text-foreground">{title}</p>
      {children}
    </div>
  );
}

/** "2 types: Concert, Venue", one line a group; what has no name is counted. */
function Groups({ groups, t }: { groups: AddedGroup[]; t: T }) {
  return (
    <ul className="flex flex-col gap-0.5">
      {groups.map((g) => {
        const rest = g.count - g.names.length;
        const names = [
          g.names.join(", "),
          ...(rest > 0 ? [t("names.more", { n: rest })] : []),
        ].join(" ");
        return (
          <li key={g.key}>
            {t(`adds.${g.key}`, { n: g.count })}
            {g.names.length > 0 && `: ${names}`}
          </li>
        );
      })}
    </ul>
  );
}

/** What the pod answered, kept on the card until the next switch. */
function Answer({ last, t }: { last: Last; t: T }) {
  if (last?.kind === "failed") {
    const { name } = last;
    const what = last.forbidden
      ? t("act.forbidden", { name })
      : t(last.on ? "act.onFailed" : "act.offFailed", { name });
    // The pod's own reason when it is one plain sentence; all of it in the
    // note's details.
    const why = readableError(last.detail);
    return (
      <div className="mb-3">
        <ErrorNote
          message={why ? `${what} ${why}` : what}
          detail={last.detail}
        />
      </div>
    );
  }
  const answer = last?.answer;
  const notes = answer ? answerNotes(answer) : [];
  // The live region is there before the answer, so the answer is announced.
  return (
    <div role="status">
      {last && answer && (
        <div className="mb-3 flex flex-col items-start gap-1.5 rounded-medium bg-foreground/[0.04] p-3 type-caption text-foreground ring-1 ring-inset ring-foreground/10">
          {answer.status === "proposed" && (
            <p>{t("act.proposed", { name: last.name })}</p>
          )}
          <p>{answer.message}</p>
          {notes.length > 0 && (
            <ul className="flex flex-col gap-0.5 text-warning">
              {notes.map((note) => (
                <li key={note}>{note}</li>
              ))}
            </ul>
          )}
          {answer.status === "proposed" && (
            <Button
              as={Link}
              href={`/proposal/${encodeURIComponent(answer.proposalId)}`}
              size="sm"
              variant="flat"
              radius="md"
            >
              {resolveActionLabel("review", "imperative")}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
