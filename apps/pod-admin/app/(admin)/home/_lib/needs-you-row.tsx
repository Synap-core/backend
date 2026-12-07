"use client";

/**
 * One "Needs you" row as Home draws it, and its one action: shared by Home's
 * band and a section's dashboard (decision 8ec6b558), which draws the same
 * rows (`buildNeedsYou`) filtered to its pages. One row, one look.
 */

import { Button } from "@heroui/react";
import {
  Activity,
  AlertTriangle,
  Bot,
  ChevronDown,
  ChevronRight,
  Clock,
  Database,
  Gauge,
  GitBranch,
  Layers,
  Mailbox,
  PackageCheck,
  RefreshCw,
  Sparkles,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import { useState } from "react";

import {
  rowHref,
  useAppOpenAttempt,
  usePlacedExit,
} from "../../../../lib/exit-link";
import type { Exit } from "../../../../lib/open-in";
import { ResourceRow } from "../../components/resource-row";
import { HEALTH_PILL } from "../../components/status-tone";
import type { NeedsYouRow } from "./needs-you";

const SECTION_ICONS: Record<string, LucideIcon> = {
  review_backlog: Mailbox,
  capabilities: PackageCheck,
  failed_flows: AlertTriangle,
  stuck_runs: Clock,
  sync_error: GitBranch,
  pod_update: RefreshCw,
  agent_activity: Bot,
  duplicate_proposals: Layers,
  review_queue: Activity,
  quality_by_prompt_version: Sparkles,
  schema_hygiene: Wrench,
  schema_contract: Database,
  resources: Gauge,
};

export function NeedsYouRowView({ row }: { row: NeedsYouRow }) {
  const [open, setOpen] = useState(false);
  // Only the urgent rows wear a pill: the list is already ranked, and below
  // `sm` the row drops it (via `wrap`) so the headline keeps the room.
  const pill = row.tone === "degraded" ? HEALTH_PILL.degraded : undefined;

  let action = null;
  if (row.action.kind === "link") {
    action = <ActionLink exit={row.action.exit} label={row.action.label} />;
  } else if (row.action.kind === "expand") {
    action = (
      <Button
        size="sm"
        variant="flat"
        radius="md"
        aria-expanded={open}
        onPress={() => setOpen((v) => !v)}
        endContent={
          <ChevronDown
            className={`h-3 w-3 transition-transform ${open ? "rotate-180" : ""}`}
          />
        }
      >
        {row.action.label}
      </Button>
    );
  }

  return (
    <div>
      <ResourceRow
        Icon={SECTION_ICONS[row.key] ?? AlertTriangle}
        primary={row.headline}
        secondary={row.secondary}
        status={pill}
        actions={action}
        wrap
      />
      {open && row.items.length > 0 && (
        <ul className="mb-2 ml-10 mr-3 flex flex-col gap-1">
          {row.items.map((item) => (
            <li
              key={item.id}
              className="flex flex-wrap items-baseline justify-between gap-x-3 text-[12.5px]"
            >
              {item.exit ? (
                <ItemLink exit={item.exit} label={item.label} />
              ) : (
                <span className="truncate text-foreground">{item.label}</span>
              )}
              {item.meta && (
                <span className="text-foreground/65">{item.meta}</span>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * The row's one primary action. A console route navigates in place via
 * `Link`; an `openIn` desktop exit is a plain anchor (the `synap://` handler
 * is the OS's, not Next's), which offers the download beside itself once a
 * click did not open the app. A phone that cannot follow it gets the console
 * page that covers it, or no button (the line beneath the list says why).
 */
export function ActionLink({ exit, label }: { exit: Exit; label: string }) {
  const placed = usePlacedExit(exit);
  const open = useAppOpenAttempt(placed);
  const href = rowHref(placed);
  if (href === null) return null;
  return (
    <span className="inline-flex flex-wrap items-center justify-end gap-x-3 gap-y-1">
      <Button
        as={placed.href !== null && placed.isDesktopLink ? "a" : Link}
        href={href}
        onPress={open.onOpen}
        size="sm"
        variant="flat"
        radius="md"
        endContent={<ChevronRight className="h-3 w-3" />}
      >
        {label}
      </Button>
      {open.offer}
    </span>
  );
}

const ITEM_LINK_CLASS =
  "truncate rounded-sm text-foreground hover:underline " +
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40";

function ItemLink({ exit, label }: { exit: Exit; label: string }) {
  const placed = usePlacedExit(exit);
  const open = useAppOpenAttempt(placed);
  const href = rowHref(placed);
  if (href === null)
    return <span className="truncate text-foreground">{label}</span>;
  return placed.href !== null && placed.isDesktopLink ? (
    <>
      <a href={href} onClick={open.onOpen} className={ITEM_LINK_CLASS}>
        {label}
      </a>
      {open.offer}
    </>
  ) : (
    <Link href={href} className={ITEM_LINK_CLASS}>
      {label}
    </Link>
  );
}
