"use client";

/**
 * AccessPanel — "What it can do" (design 8a6437cb, variant 2A), on an
 * agent's, a computer's (device's), a key's and an app's page.
 *
 * Rungs: how much it can do (the chip and the sentence) → which areas, where
 * and from which source (each source a door) → the real object → Change.
 *  - One row per area it can touch; the None areas fold into ONE quiet line
 *    "Can't touch: …" (the reassurance, never omitted).
 *  - A row a computer holds back says both: what its own sources allow, and
 *    the computer that holds it, as a door.
 *  - Where shows per row only when the rows differ.
 *  - A computer adds "Agents here can have at most this" (decision 4): its
 *    agents, each with its summary and a door, capped at 3 then "Show all N".
 *    After widening it, the one-time offer to give its agents the same.
 *  - Change (owner or pod admin) opens the dialog (or the holder's own
 *    editor, `onChange`: Synap AI's key rows); an app's opens its page;
 *    anyone else reads why they cannot. Ended: no Change.
 *  - "Refused lately" (P3) sits on top, only when its keys were refused
 *    (`refused-lately.tsx`): its rows' Allow is then the section's primary,
 *    so Change steps down to a secondary.
 * States: loading = a skeleton of the rows; failed = the failure with Retry,
 * never "can't touch anything".
 */

import { Button, addToast } from "@heroui/react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useState, type ReactNode } from "react";
import type { AccessAreaId, AreaLevel } from "@synap-core/types/grants";
import { agentHref, computerHref } from "../../../lib/console-nav";
import { useConsoleLocale, useT } from "../../../lib/i18n/locale-provider";
import {
  ResourceRow,
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../(admin)/components/resource-row";
import { SectionCard } from "../../(admin)/components/section-card";
import { StatusPill } from "../../(admin)/components/status-pill";
import { VerdictMark } from "../../(admin)/components/verdict-mark";
import { useChangeAccess } from "../presence/use-sensitive-actions";
import { ACCESS_CATALOGS } from "./copy";
import { AccessEditor, type AccessChangeOutcome } from "./access-editor";
import { AccessLevelMark, alarmsOnFull } from "./level-mark";
import { AgentMark } from "../object/provenance-chips";
import { RefusedLately, useRefusedLately } from "./refused-lately";
import { roleNever } from "./roles";
import { ROLES_CATALOGS } from "./roles-copy";
import { notTheirs, useHolderAccess, type HolderRef } from "./access-summary";
import {
  andList,
  areaWord,
  panelView,
  stateChip,
  type AccessReadingLike,
  type PanelRow,
} from "./access-view";
import { SourceDoor } from "./source-door";

/** How many hosted agents the computer's section lists before "Show all N". */
const HOSTED_SHOWN = 3;

export function AccessPanel({
  holder,
  variant = "card",
  appPageHref,
  onByKind,
  onChange,
  changeLabel,
  changeOnPage,
  title,
  lead,
  everyArea = false,
  children,
}: {
  holder: HolderRef;
  /** `flat` inside a drawer or an object page's flat sections. */
  variant?: "card" | "flat";
  /** An app's own page, where its access is changed. */
  appPageHref?: string;
  /** "By kind…" in the dialog (a key's exact rows); absent = not offered. */
  onByKind?: () => void;
  /**
   * Change opens the holder's own editor instead of the areas dialog: Synap
   * AI's page opens its key's exact rows (every family, read / create / edit,
   * and where), since what it may do IS that one grant (decision 9bd40dfc).
   */
  onChange?: () => void;
  /** The Change button's words when the page names the act ("Change role"). */
  changeLabel?: string;
  /**
   * Read-only here: the holder's access is changed on its own page, and
   * Change is that door (`name` is whose page, when not the holder's).
   */
  changeOnPage?: { href: string; name: string };
  /** The card's title when the page names it otherwise (an agent's "Role"). */
  title?: string;
  /**
   * What heads the rows in place of the chip and the sentence: an agent's
   * role (its name and line), so Change sits on the role it changes.
   */
  lead?: ReactNode;
  /**
   * Every area on the shared scale, None included, then what it may never
   * do (the role page's words), instead of the one "Can't touch" line.
   */
  everyArea?: boolean;
  /** Anything the page adds under the rows (an app's open ask). */
  children?: ReactNode;
}) {
  const t = useT(ACCESS_CATALOGS);
  const read = useHolderAccess(holder);
  const refused = useRefusedLately(holder);
  const [editing, setEditing] = useState(false);
  const [rewiden, setRewiden] = useState<AccessChangeOutcome["rewiden"]>(null);

  const reading = read.data as AccessReadingLike | undefined;
  // Limited is the default state, so it draws no chip (mark the exception):
  // only Full, Nothing and Ended are marked; the sentence says the rest.
  const chip =
    reading && reading.state !== "limited" ? stateChip(t, reading.state) : null;
  // One primary per section: with refusals listed, their Allow is it.
  const refusalsShown = (refused.data?.length ?? 0) > 0;
  const action =
    reading && reading.changeDoor === "editor" && reading.mayChange ? (
      changeOnPage ? (
        <Button
          as={Link}
          href={changeOnPage.href}
          size="sm"
          radius="md"
          variant="flat"
        >
          {t("access.changeOnPage", { name: changeOnPage.name })}
        </Button>
      ) : (
        <Button
          size={refusalsShown ? "sm" : "md"}
          radius="md"
          variant="flat"
          onPress={() => (onChange ? onChange() : setEditing(true))}
        >
          {changeLabel ?? t("access.panel.change")}
        </Button>
      )
    ) : reading?.changeDoor === "app-page" && appPageHref ? (
      <Button as={Link} href={appPageHref} size="sm" radius="md" variant="flat">
        {t("access.panel.app.open", { app: reading.holder.name })}
      </Button>
    ) : undefined;

  // Not the viewer's to read (only its owner or a pod admin may): the
  // section is absent, as on a member's `/open` page, never a failure.
  if (notTheirs(read.error)) return null;

  return (
    <SectionCard
      variant={variant}
      title={title ?? t("access.panel.title")}
      actions={action}
    >
      {read.isLoading ? (
        <div role="status" aria-label={t("access.panel.loading")}>
          <ResourceRowSkeleton count={4} />
        </div>
      ) : read.error || !reading ? (
        <ResourceRowError
          message={t("access.panel.loadFailed")}
          onRetry={() => void read.refetch()}
        />
      ) : (
        <div className="flex flex-col gap-3">
          {reading.state === "ended" ? null : <RefusedLately read={refused} />}
          {lead ?? (
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              {chip ? <StatusPill kind={chip.kind} label={chip.label} /> : null}
              <p className="min-w-0 text-[12.5px] text-foreground/80">
                {reading.sentence}
              </p>
            </div>
          )}
          {reading.state === "ended" ? null : (
            <AreaRows reading={reading} everyArea={everyArea} />
          )}
          {reading.changeDoor === "app-page" ? (
            <p className="text-[11.5px] text-foreground/65">
              {t("access.panel.app.changeOnPage")}
            </p>
          ) : !reading.mayChange && reading.changeDoor === "editor" ? (
            <p className="text-[11.5px] text-foreground/65">
              {t("access.panel.whoMay")}
            </p>
          ) : null}
          {rewiden && reading.hosted ? (
            <RewidenOffer
              offer={rewiden}
              onDone={() => setRewiden(null)}
              onAsked={() => void read.refetch()}
            />
          ) : null}
          {reading.hosted ? <HostedAgents reading={reading} /> : null}
          {children}
        </div>
      )}
      {editing && reading ? (
        <AccessEditor
          reading={reading}
          onClose={() => setEditing(false)}
          onSaved={(out) => {
            if (out.rewiden && out.rewiden.agents.length > 0)
              setRewiden(out.rewiden);
          }}
          onByKind={
            onByKind
              ? () => {
                  setEditing(false);
                  onByKind();
                }
              : undefined
          }
        />
      ) : null}
    </SectionCard>
  );
}

function AreaRows({
  reading,
  everyArea,
}: {
  reading: AccessReadingLike;
  everyArea: boolean;
}) {
  const t = useT(ACCESS_CATALOGS);
  const tr = useT(ROLES_CATALOGS);
  const locale = useConsoleLocale();
  const view = panelView(t, reading, locale, { everyArea });
  if (everyArea) {
    // What it may never do, in the role page's words, as the shared verdict.
    const levels = Object.fromEntries(
      reading.areas.map((a) => [a.area, a.level])
    ) as Record<AccessAreaId, AreaLevel>;
    const never = roleNever(tr, levels, {
      area: (id) => areaWord(t, id),
      and: (items) => andList(t, items),
    });
    return (
      <div className="flex flex-col gap-1">
        {view.sharedWhere ? (
          <p className="text-[11.5px] text-foreground/65">{view.sharedWhere}</p>
        ) : null}
        <ul className="flex flex-col divide-y divide-foreground/[0.05]">
          {view.rows.map((row) => (
            <AreaRow
              key={row.area}
              row={row}
              alarm={alarmsOnFull(reading.holder.kind)}
            />
          ))}
        </ul>
        {never.length > 0 ? (
          <div
            className="flex flex-wrap items-center gap-2 pt-1.5"
            data-never=""
          >
            <VerdictMark mode="never" />
            <span className="text-[12px] text-foreground/65">
              {never.join(" · ")}
            </span>
          </div>
        ) : null}
      </div>
    );
  }
  if (view.rows.length === 0)
    return (
      <p className="text-[12.5px] text-foreground/75">
        {t("access.panel.nothing.title")}
      </p>
    );
  return (
    <div className="flex flex-col gap-1">
      {view.sharedWhere ? (
        <p className="text-[11.5px] text-foreground/65">{view.sharedWhere}</p>
      ) : null}
      <ul className="flex flex-col divide-y divide-foreground/[0.05]">
        {view.rows.map((row) => (
          <AreaRow
            key={row.area}
            row={row}
            alarm={alarmsOnFull(reading.holder.kind)}
          />
        ))}
      </ul>
      {view.cantTouch ? (
        <p className="pt-1 text-[11.5px] text-foreground/60">
          {view.cantTouch}
        </p>
      ) : null}
    </div>
  );
}

function CappedDoor({
  label,
  title,
  href,
}: {
  label: string;
  title: string;
  href: string | null;
}) {
  const cls = "text-[11.5px] text-foreground/65";
  return href ? (
    <Link
      href={href}
      title={title}
      className={`${cls} rounded-sm underline-offset-2 hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40`}
    >
      {label}
    </Link>
  ) : (
    <span title={title} className={cls}>
      {label}
    </span>
  );
}

function AreaRow({ row, alarm }: { row: PanelRow; alarm: boolean }) {
  const t = useT(ACCESS_CATALOGS);
  const locale = useConsoleLocale();
  // A door that names an area (`?area=`, "Change on …'s page") lands on its
  // row: scrolled to and marked.
  const landOn = useCallback(
    (li: HTMLLIElement | null) => {
      if (
        !li ||
        new URLSearchParams(window.location.search).get("area") !== row.area
      )
        return;
      li.scrollIntoView?.({ block: "center" });
      li.dataset.asked = "";
    },
    [row.area]
  );
  return (
    <li
      ref={landOn}
      className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1.5 data-[asked]:bg-primary/10"
      data-area={row.area}
      data-level={row.level}
    >
      <span className="min-w-32 text-[13px] text-foreground">{row.label}</span>
      {/* The ONE access mark (three bars and the level's word). */}
      <span
        className="inline-flex items-center gap-1 text-[12.5px]"
        title={row.level === "full" ? t("access.level.full.hint") : undefined}
      >
        <AccessLevelMark
          level={row.level}
          locale={locale}
          capped={row.clipped ? row.clipped.label : null}
          cappedWord={row.clipped?.label}
          alarm={alarm}
        />
        {row.partial ? (
          <span className="text-foreground/55">
            · {t("access.level.partial")}
          </span>
        ) : null}
      </span>
      {row.where ? (
        <span className="text-[11.5px] text-foreground/65">{row.where}</span>
      ) : null}
      {row.clipped ? (
        // The lock beside the bars marks it; the words are the door to what
        // caps it, and what its own sources allow is their tooltip.
        <CappedDoor
          label={row.clipped.label}
          title={row.clipped.ownAllows}
          href={row.clipped.href}
        />
      ) : row.source ? (
        <span className="inline-flex items-center gap-1 text-[11.5px] text-foreground/65">
          {t("access.panel.from")}
          <SourceDoor label={row.source.label} href={row.source.href} />
        </span>
      ) : null}
    </li>
  );
}

/** "Agents here can have at most this" (decision 4). */
function HostedAgents({ reading }: { reading: AccessReadingLike }) {
  const t = useT(ACCESS_CATALOGS);
  const router = useRouter();
  const hosted = reading.hosted!;
  return (
    <section className="flex flex-col gap-1 pt-2">
      <h4 className="text-[12px] font-medium text-foreground">
        {t("access.device.ceiling.title")}
      </h4>
      <p className="text-[11.5px] text-foreground/65">
        {t("access.device.ceiling.body", { computer: reading.holder.name })}
      </p>
      {hosted.total === 0 ? (
        <p className="text-[12px] text-foreground/65">
          {t("access.device.ceiling.none")}
        </p>
      ) : (
        <div className="-mx-2 divide-y divide-foreground/[0.05]">
          {hosted.agents.slice(0, HOSTED_SHOWN).map((a) => {
            // Limited is the default: no chip (mark the exception).
            const chip =
              a.state === "limited" ? undefined : stateChip(t, a.state);
            return (
              <ResourceRow
                key={a.id}
                leading={<AgentMark name={a.name} size="sm" />}
                wrap
                primary={a.name}
                secondary={
                  a.held > 0
                    ? t("access.device.ceiling.held", { n: a.held })
                    : a.sentence
                }
                status={chip}
                onSelect={() => router.push(agentHref(a.id))}
              />
            );
          })}
        </div>
      )}
      {hosted.total > HOSTED_SHOWN ? (
        <Link
          href={`${computerHref(reading.holder.id)}?tab=agents`}
          className="self-start rounded-sm text-[12px] text-foreground/65 hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
        >
          {t("access.panel.showAll", { n: hosted.total })}
        </Link>
      ) : null}
    </section>
  );
}

/**
 * After widening a computer: offer ONCE to give its held agents the same
 * (accepted default 4: never silently). "Give it to them too" changes each
 * agent through the same facade; "Only the computer" dismisses it.
 */
function RewidenOffer({
  offer,
  onDone,
  onAsked,
}: {
  offer: NonNullable<AccessChangeOutcome["rewiden"]>;
  onDone: () => void;
  onAsked: () => void;
}) {
  const t = useT(ACCESS_CATALOGS);
  const change = useChangeAccess();
  const [pending, setPending] = useState(false);
  async function giveThem() {
    setPending(true);
    let done = 0;
    try {
      for (const a of offer.agents) {
        await change.mutateAsync({
          holder: { kind: "agent", id: a.id },
          change: {
            kind: "areas",
            levels: offer.levels as Partial<Record<AccessAreaId, AreaLevel>>,
          },
        });
        done++;
      }
      addToast({
        title: t("access.device.rewiden.done", { n: done }),
        color: "default",
      });
    } catch {
      addToast({ title: t("access.editor.failed"), color: "danger" });
    } finally {
      setPending(false);
      onAsked();
      onDone();
    }
  }
  return (
    <div
      role="status"
      className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-content2/60 px-3 py-2"
    >
      <p className="min-w-0 flex-1 text-[12.5px] text-foreground">
        {t("access.device.rewiden.offer", { n: offer.agents.length })}
      </p>
      <div className="flex gap-2">
        <Button size="sm" variant="flat" radius="md" onPress={onDone}>
          {t("access.device.rewiden.no")}
        </Button>
        <Button
          size="sm"
          color="primary"
          radius="md"
          isLoading={pending}
          onPress={() => void giveThem()}
        >
          {t("access.device.rewiden.yes")}
        </Button>
      </div>
    </div>
  );
}
