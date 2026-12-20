"use client";

/**
 * A kind's "Default view": the section of the kind's own page (`/kinds/<slug>`)
 * that says how the kind is drawn everywhere it shows, and changes it. It
 * replaces the Looks page a kind used to have (founder, 20 Dec 2026): the
 * look is part of the kind, and every look that exists is listed under
 * Building blocks › In use.
 *
 * What it draws: the card and the detail page, each the cell that draws it
 * (a door to that cell's page) and who chose it; the card's small preview
 * (`LookThumb`, the same tile as In use). The one move, "Change its look…",
 * opens the shared "Use it for…" sheet with this kind chosen
 * (`use-it-for.tsx`, the same sheet a cell's page opens). Resetting a part to
 * the default is in the ⋯ menu, confirmed. A change an agent or a member
 * sends is a request: the section says "Sent for review" with its link.
 *
 * Every read says what it is: reading (a skeleton), failed (a message with
 * Try again), a kind Synap's default draws (an invitation to choose a cell).
 * A role is no kind that draws records: the page leaves the section out.
 */
import {
  Button,
  Dropdown,
  DropdownItem,
  DropdownMenu,
  DropdownTrigger,
} from "@heroui/react";
import { MoreHorizontal } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { navHref } from "../../../../../lib/console-nav";
import { ConfirmModal } from "../../../components/confirm-modal";
import { DetailDrawer } from "../../../components/detail-drawer";
import {
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../../components/resource-row";
import { SectionCard } from "../../../components/section-card";
import { StatusPill } from "../../../components/status-pill";
import { consoleItemHref } from "../display-tabs";
import { FOCUS_OUTLINE } from "../focus";
import { kindLooksT } from "./copy";
import { LookThumb } from "./kind-looks-tab";
import {
  canResetFrom,
  resetScopeOf,
  type LookPart,
  type LookSource,
  type PartLook,
} from "./kind-looks-model";
import { lookBadge } from "./look-badge";
import { UseItForSheet, useItForTitle } from "./use-it-for";
import { useKindLookRows } from "./use-kind-looks";
import { useLookStates, useLookWrite } from "./use-look-write";

export function DefaultViewSection({ slug }: { slug: string }) {
  const t = kindLooksT();
  const looks = useKindLookRows();
  const states = useLookStates();
  const { send, isPending } = useLookWrite();
  const [changing, setChanging] = useState(false);
  const [resetting, setResetting] = useState<{
    part: LookPart;
    source: LookSource;
  } | null>(null);
  const row = looks.rows.find((r) => r.slug === slug) ?? null;
  const state = states.get(slug);
  const partWord = (part: LookPart) =>
    part === "card" ? t("change.part.card") : t("change.part.detail");

  // Not a kind that draws records (a role, or not on this pod): no section.
  if (!looks.profiles.isLoading && !looks.profiles.isError && !row) return null;

  const look = row?.look ?? null;
  const proposed = state?.kind === "proposed";
  const resets =
    look && look !== "failed" && !proposed
      ? (["card", "detail"] as const).flatMap((part) => {
          const source = look[part].source;
          return source && canResetFrom(source) ? [{ part, source }] : [];
        })
      : [];
  const drawnByDefault =
    row !== null &&
    look !== null &&
    look !== "failed" &&
    (row.chosenBy === "builtIn" || row.chosenBy === null);
  const badge = row ? lookBadge(row, state, t) : null;
  const entry = row ? { from: "kind" as const, kind: row, part: null } : null;

  const cellLink = (p: PartLook) =>
    p.cellKey ? (
      <Link
        href={consoleItemHref("cells", p.cellKey)}
        className={`rounded-sm underline decoration-foreground/30 underline-offset-2 hover:decoration-foreground ${FOCUS_OUTLINE}`}
      >
        {p.name}
      </Link>
    ) : (
      p.name
    );

  const actions =
    row && look && look !== "failed" && !proposed ? (
      <span className="flex items-center gap-1">
        <Button
          size="sm"
          radius="md"
          color="primary"
          onPress={() => setChanging(true)}
        >
          {t("use.open.kind")}
        </Button>
        {resets.length > 0 && (
          <Dropdown placement="bottom-end">
            <DropdownTrigger>
              <Button
                isIconOnly
                size="sm"
                variant="light"
                radius="full"
                aria-label={t("action.more", { name: row.name })}
                className="h-7 w-7 min-w-7 text-foreground/55"
              >
                <MoreHorizontal aria-hidden className="h-4 w-4" />
              </Button>
            </DropdownTrigger>
            <DropdownMenu aria-label={t("action.more", { name: row.name })}>
              {resets.map(({ part, source }) => (
                <DropdownItem
                  key={part}
                  onPress={() => setResetting({ part, source })}
                >
                  {part === "card"
                    ? t("action.resetCard")
                    : t("action.resetDetail")}
                </DropdownItem>
              ))}
            </DropdownMenu>
          </Dropdown>
        )}
      </span>
    ) : undefined;

  return (
    <>
      <SectionCard title={t("dv.title")} hint={t("dv.hint")} actions={actions}>
        {looks.profiles.isLoading || look === null ? (
          <ResourceRowSkeleton count={2} />
        ) : looks.profiles.isError || look === "failed" ? (
          <ResourceRowError
            message={
              looks.profiles.isError ? t("list.failed") : t("row.failed")
            }
            onRetry={() => {
              if (looks.profiles.isError) void looks.profiles.refetch();
              else looks.retryPages();
            }}
          />
        ) : (
          <div className="flex flex-col gap-4 sm:flex-row">
            <div className="w-full shrink-0 sm:w-56">
              <LookThumb row={row!} />
            </div>
            <div className="flex min-w-0 flex-1 flex-col gap-2 text-[13px]">
              {badge && (
                <StatusPill
                  kind={badge.kind}
                  label={badge.label}
                  className="self-start"
                />
              )}
              {drawnByDefault && (
                <p className="text-foreground/65">{t("dv.default")}</p>
              )}
              {(["card", "detail"] as const).map((part) => (
                <div key={part} className="flex items-center gap-2">
                  <span className="w-14 shrink-0 text-foreground/65">
                    {partWord(part)}
                  </span>
                  <span className="min-w-0 truncate text-foreground">
                    {cellLink(look[part])}
                  </span>
                </div>
              ))}
              {proposed && (
                <Button
                  as={Link}
                  href={
                    state.proposalId
                      ? navHref("review", { focus: state.proposalId })
                      : navHref("review")
                  }
                  size="sm"
                  variant="light"
                  radius="md"
                  className="self-start"
                >
                  {t("action.openRequest")}
                </Button>
              )}
            </div>
          </div>
        )}
      </SectionCard>
      {entry && (
        <DetailDrawer
          isOpen={changing}
          onClose={() => setChanging(false)}
          title={useItForTitle(entry, t)}
        >
          {changing && (
            <UseItForSheet entry={entry} onClose={() => setChanging(false)} />
          )}
        </DetailDrawer>
      )}
      <ConfirmModal
        isOpen={resetting !== null}
        onClose={() => setResetting(null)}
        onConfirm={() => {
          if (!resetting || !row) return;
          const scope = resetScopeOf(resetting.source);
          if (!scope) return;
          send(
            {
              kind: {
                slug: row.slug,
                name: row.name,
                workspaceId: row.workspaceId,
              },
              part: resetting.part,
              cellKey: null,
              scope,
            },
            () => setResetting(null)
          );
        }}
        title={t("reset.title", {
          part: resetting ? partWord(resetting.part) : "",
          name: row?.name ?? "",
        })}
        consequence={t("reset.consequence", {
          name: row?.name ?? "",
          who: t(
            `reset.who.${resetScopeOf(resetting?.source ?? null) ?? "pod"}`
          ),
        })}
        confirmLabel={t("reset.confirm")}
        isPending={resetting !== null && isPending}
      />
    </>
  );
}
