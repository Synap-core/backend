"use client";

/**
 * One approval on Approvals: what it covers as the title, its verdict as the
 * mark (runs on its own / asks first / never), who · where, where it came
 * from as a door, and its way back: Take back (a revoke the page confirms),
 * or the place it is set (a pod default's switch, an agent's posture), or the
 * approval a computer's copy goes with. Every row has one
 * (`approval-line.test.tsx`).
 */

import {
  Button,
  Dropdown,
  DropdownItem,
  DropdownMenu,
  DropdownTrigger,
} from "@heroui/react";
import { Bot, Monitor, MoreHorizontal, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { ReactNode } from "react";
import { humanizePrincipal } from "@synap-core/types/governance-rules";
import { agentHref, navHref, settingsHref } from "../../../../lib/console-nav";
import {
  approvalMode,
  approvalOrigin,
  approvalTakeBack,
  type ApprovalHrefs,
  type ApprovalRowLike,
} from "../../../../lib/governance-rules/approvals-model";
import { useConsoleLocale, useT } from "../../../../lib/i18n/locale-provider";
import { AgentMark } from "../../../_lib/object/provenance-chips";
import { ResourceRow } from "../../components/resource-row";
import { verdictStatus } from "../../components/verdict-mark";
import { en, fr } from "./copy";

const CATALOGS = { en, fr };
const BASE = navHref("approvals");

export const APPROVAL_HREFS: ApprovalHrefs = {
  // The pod's own switches.
  settings: settingsHref("podDefaults"),
  agent: agentHref,
  proposal: (id) => `/proposal/${encodeURIComponent(id)}`,
  playbook: (id) => `${navHref("processes")}/${encodeURIComponent(id)}`,
};

/** One entry of an exception's row menu: a way back, or where it came from. */
export type ApprovalMenuItem =
  | { key: "takeBack" }
  | { key: "settings" | "agent" | "source" | "open"; href: string };

/**
 * The row menu of an exception on Exceptions (founder, 10–11 Dec 2026: the
 * way back goes in a row menu): its way back first, then a door to where it
 * came from when that has a page. Every row has a way back (a guard pins it);
 * `revoke` is offered only when the page can confirm one.
 */
export function approvalMenu(
  row: ApprovalRowLike,
  hrefs: ApprovalHrefs,
  canRevoke: boolean
): ApprovalMenuItem[] {
  const back = approvalTakeBack(row, hrefs);
  const origin = approvalOrigin(row, hrefs);
  const items: ApprovalMenuItem[] = [];
  if (back.kind === "revoke") {
    if (canRevoke) items.push({ key: "takeBack" });
  } else if (back.kind === "elsewhere")
    items.push({ key: back.where, href: back.href });
  else
    items.push({
      key: "source",
      href: `${BASE}?focus=${encodeURIComponent(back.ruleId)}`,
    });
  // The origin's page, unless the way back already opens it.
  if (origin.href && !items.some((i) => "href" in i && i.href === origin.href))
    items.push({ key: "open", href: origin.href });
  return items;
}

/**
 * One approval: its verdict as the mark, who · where, where it came from, and
 * its way back. The same line on Approvals, a tool's page and an agent's page
 * (lane W3): `doors` adds that page's own doors (the tool, Approvals), and
 * `readOnly` (a member's view of a tool) draws words with no door and no way
 * back, which only a pod admin has. `byWho` (a tool's page, where the tool
 * is already known) titles the line by WHO it is for, with `detail` (the
 * action, when narrower than the whole tool) leading the second line.
 */
export function ApprovalLine({
  row,
  title,
  where,
  onTakeBack,
  doors,
  readOnly = false,
  byWho = false,
  detail = null,
  grouped = false,
  ai = false,
}: {
  row: ApprovalRowLike;
  title: string;
  where: string;
  onTakeBack?: () => void;
  doors?: ReactNode;
  readOnly?: boolean;
  byWho?: boolean;
  detail?: string | null;
  /**
   * Exceptions' list, grouped by mode under one heading each: the row draws
   * no mode chip (its heading says it), its origin as grey words, and its
   * way back in a row menu (`approvalMenu`).
   */
  grouped?: boolean;
  /** The agent is a person's own Synap AI (the grouped row's AI tile). */
  ai?: boolean;
}) {
  if (grouped && !readOnly)
    return (
      <GroupedApprovalLine
        row={row}
        title={title}
        where={where}
        onTakeBack={onTakeBack}
        ai={ai}
      />
    );
  return (
    <FullApprovalLine
      row={row}
      title={title}
      where={where}
      onTakeBack={onTakeBack}
      doors={doors}
      readOnly={readOnly}
      byWho={byWho}
      detail={detail}
    />
  );
}

/**
 * Who an exception is for, as its row's lead: the agent's own mark (the AI
 * tile for a person's Synap AI), or one quiet mark for every agent (or every
 * computer), so the rows read by who at a glance, never one shield for all.
 */
export function ApprovalWhoMark({
  row,
  who,
  ai = false,
}: {
  row: Pick<ApprovalRowLike, "principalKind">;
  who: string;
  ai?: boolean;
}) {
  if (row.principalKind === "agent")
    return <AgentMark name={who} size="sm" ai={ai} />;
  const Glyph = row.principalKind === "class" ? Monitor : Bot;
  return (
    <span
      aria-hidden
      data-who-mark={row.principalKind}
      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-foreground/[0.06] text-foreground/60"
    >
      <Glyph className="h-3.5 w-3.5" strokeWidth={2} />
    </span>
  );
}

/** Who a grouped row is for: every agent is "All agents", the filter's word. */
function groupedWho(row: ApprovalRowLike, anyAgent: string): string {
  return row.principalKind === "any" ? anyAgent : humanizePrincipal(row);
}

/**
 * who · where · from, a grouped row's second line: the agent a door to its
 * page. An origin the pod did not record is left out (mark the exception,
 * never "Not recorded" on every row).
 */
function WhoWhereFrom({
  row,
  who,
  where,
}: {
  row: ApprovalRowLike;
  who: string;
  where: string;
}) {
  const t = useT(CATALOGS);
  const origin = approvalOrigin(row, APPROVAL_HREFS);
  return (
    <>
      {row.agentUserId ? (
        <Link
          href={agentHref(row.agentUserId)}
          data-approval-agent=""
          className="text-foreground/85 underline-offset-2 hover:underline"
        >
          {who}
        </Link>
      ) : (
        who
      )}
      {" · "}
      {where}
      {origin.key === "unknown" ? null : ` · ${t(`origin.${origin.key}`)}`}
    </>
  );
}

/**
 * Rows that say the same who · where · from, folded (`groupApprovals`): one
 * agent's posture written for every action reads as one line, "N actions",
 * opening in place onto its rows, each with its own menu.
 */
export function ApprovalGroupLine({
  row,
  count,
  where,
  open,
  onToggle,
  ai = false,
  children,
}: {
  /** The group's first row: its who · where · from is every row's. */
  row: ApprovalRowLike;
  /** How many rows it folds. */
  count: number;
  where: string;
  open: boolean;
  onToggle: () => void;
  ai?: boolean;
  /** Its rows, drawn when open. */
  children: ReactNode;
}) {
  const t = useT(CATALOGS);
  const who = groupedWho(row, t("filter.anyAgent"));
  return (
    <div data-approval-group="">
      <ResourceRow
        leading={<ApprovalWhoMark row={row} who={who} ai={ai} />}
        primary={t("group.actions", { n: count })}
        secondary={<WhoWhereFrom row={row} who={who} where={where} />}
        onSelect={onToggle}
        expanded={open}
        wrap
      />
      {open ? (
        <div className="ml-6 divide-y divide-foreground/[0.05] border-l border-foreground/[0.08] pl-2">
          {children}
        </div>
      ) : null}
    </div>
  );
}

/**
 * An exception in its mode's group: its who mark, then who · where · from,
 * then its menu.
 */
function GroupedApprovalLine({
  row,
  title,
  where,
  onTakeBack,
  ai,
}: {
  row: ApprovalRowLike;
  title: string;
  where: string;
  onTakeBack?: () => void;
  ai: boolean;
}) {
  const t = useT(CATALOGS);
  const router = useRouter();
  const who = groupedWho(row, t("filter.anyAgent"));
  const items = approvalMenu(row, APPROVAL_HREFS, !!onTakeBack);
  const word = (i: ApprovalMenuItem) =>
    i.key === "takeBack"
      ? t("takeBack.label")
      : i.key === "settings"
        ? t("takeBack.settings")
        : i.key === "agent"
          ? t("takeBack.agent")
          : i.key === "source"
            ? t("takeBack.source")
            : t("row.open");
  return (
    <div data-row-id={row.id} className="rounded-md transition-shadow">
      <ResourceRow
        leading={<ApprovalWhoMark row={row} who={who} ai={ai} />}
        primary={title}
        secondary={<WhoWhereFrom row={row} who={who} where={where} />}
        wrap
        actions={
          items.length > 0 ? (
            <Dropdown placement="bottom-end">
              <DropdownTrigger>
                <Button
                  isIconOnly
                  size="sm"
                  variant="light"
                  radius="md"
                  aria-label={t("row.menu", { what: title })}
                  className="min-h-9 min-w-9"
                >
                  <MoreHorizontal className="h-4 w-4" />
                </Button>
              </DropdownTrigger>
              <DropdownMenu
                aria-label={t("row.menu", { what: title })}
                onAction={(key) => {
                  const item = items.find((i) => i.key === key);
                  if (!item) return;
                  if (item.key === "takeBack") onTakeBack?.();
                  else router.push(item.href);
                }}
              >
                {items.map((i) => (
                  <DropdownItem
                    key={i.key}
                    color={i.key === "takeBack" ? "danger" : "default"}
                  >
                    {word(i)}
                  </DropdownItem>
                ))}
              </DropdownMenu>
            </Dropdown>
          ) : undefined
        }
      />
    </div>
  );
}

function FullApprovalLine({
  row,
  title,
  where,
  onTakeBack,
  doors,
  readOnly,
  byWho,
  detail,
}: {
  row: ApprovalRowLike;
  title: string;
  where: string;
  onTakeBack?: () => void;
  doors?: ReactNode;
  readOnly: boolean;
  byWho: boolean;
  detail: string | null;
}) {
  const t = useT(CATALOGS);
  const locale = useConsoleLocale();
  const mode = approvalMode(row.verdict);
  const origin = approvalOrigin(row, APPROVAL_HREFS);
  const back = approvalTakeBack(row, APPROVAL_HREFS);
  const who = humanizePrincipal(row);
  const originWords = t(`origin.${origin.key}`);
  return (
    <div data-row-id={row.id} className="rounded-md transition-shadow">
      <ResourceRow
        Icon={ShieldCheck}
        primary={byWho ? who : title}
        // who · where · from: one line, the agent and the origin doors when
        // they have a page, so the right side holds only the mark and the way
        // back. `byWho`: [the action ·] where · from (WHO is the title).
        secondary={
          <>
            {byWho ? (
              detail ? (
                `${detail} · `
              ) : null
            ) : (
              <>
                {row.agentUserId && !readOnly ? (
                  <Link
                    href={agentHref(row.agentUserId)}
                    data-approval-agent=""
                    className="text-foreground/85 underline-offset-2 hover:underline"
                  >
                    {who}
                  </Link>
                ) : (
                  who
                )}
                {" · "}
              </>
            )}
            {where} · {t("row.fromLabel")}{" "}
            {origin.href && !readOnly ? (
              <Link
                href={origin.href}
                className="text-foreground/85 underline-offset-2 hover:underline"
              >
                {originWords}
              </Link>
            ) : (
              originWords
            )}
          </>
        }
        status={verdictStatus(mode, locale)}
        wrap
        actions={
          readOnly ? undefined : (
            <div className="flex flex-wrap items-center gap-1">
              {doors}
              {back.kind === "revoke" ? (
                onTakeBack ? (
                  <Button
                    size="sm"
                    variant="flat"
                    radius="md"
                    className="min-h-9"
                    aria-label={t("takeBack.aria", { what: title, who })}
                    onPress={onTakeBack}
                  >
                    {t("takeBack.label")}
                  </Button>
                ) : null
              ) : back.kind === "elsewhere" ? (
                <Button
                  as={Link}
                  href={back.href}
                  size="sm"
                  variant="flat"
                  radius="md"
                  className="min-h-9"
                >
                  {back.where === "settings"
                    ? t("takeBack.settings")
                    : t("takeBack.agent")}
                </Button>
              ) : back.kind === "with-source" ? (
                <Button
                  as={Link}
                  href={`${BASE}?focus=${encodeURIComponent(back.ruleId)}`}
                  size="sm"
                  variant="flat"
                  radius="md"
                  className="min-h-9"
                >
                  {t("takeBack.source")}
                </Button>
              ) : null}
            </div>
          )
        }
      />
    </div>
  );
}
