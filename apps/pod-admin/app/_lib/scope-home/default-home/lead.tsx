"use client";

/**
 * The lead of a space's default Home: the space itself (or, when it has no
 * type of its own, ONE extension) with its next move. The page's one filled
 * button is here.
 */
import type { ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button } from "@heroui/react";
import { formatAbsoluteDate } from "@synap-core/types/value-format";
import { useConsoleLocale, useT } from "../../../../lib/i18n/locale-provider";
import { navHref } from "../../../../lib/console-nav";
import {
  ResourceRow,
  ResourceRowError,
} from "../../../(admin)/components/resource-row";
import { SectionCard } from "../../../(admin)/components/section-card";
import { StatusPill } from "../../../(admin)/components/status-pill";
import { statusPillFor } from "../../../(admin)/components/status-tone";
import { useMarketplaceModal } from "../../../(admin)/marketplace/_lib/marketplace-modal";
import { spaceTabHref } from "../../../(admin)/workspaces/[id]/_lib/space-tabs";
import { openPath } from "../../../open/open-shell";
import { AddRecordButton } from "./add-record";
import { DEFAULT_HOME_CATALOGS } from "./copy";
import {
  justAdded,
  upcoming,
  type DefaultHomeRead,
  type HomeExtension,
  type HomeFirstStep,
  type HomeRecord,
} from "./model";

export interface HomeSpace {
  id: string;
  name: string;
  /** What it is for, in its own words; null when it states none. */
  purpose: string | null;
  /** The reader may add a record here (`homeAccessOf`). */
  canWrite: boolean;
}

/** The Home's one read, asked again. */
export interface Reload {
  run: () => void;
  running: boolean;
}

export const DOOR =
  "rounded-sm type-caption text-foreground/70 hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40";

function Move({
  title,
  body,
  children,
}: {
  title: string;
  body?: string;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col items-start gap-4 pb-5 pt-2">
      <div className="flex flex-col gap-1">
        <h4 className="type-title font-medium text-foreground">{title}</h4>
        {body && (
          <p className="max-w-prose type-row-title text-foreground/70">
            {body}
          </p>
        )}
      </div>
      {children}
    </div>
  );
}

function FirstMove({
  step,
  space,
  onAdded,
}: {
  step: HomeFirstStep;
  space: HomeSpace;
  onAdded: () => void;
}) {
  const t = useT(DEFAULT_HOME_CATALOGS);
  return (
    <Move title={step.title} body={step.body}>
      {space.canWrite ? (
        <AddRecordButton
          step={step}
          workspaceId={space.id}
          onClosed={onAdded}
        />
      ) : (
        <p className="type-caption text-foreground/70">{t("readOnly")}</p>
      )}
    </Move>
  );
}

/** A part that could not be read: said, with Try again, never as empty. */
export function Unread({
  what = "unread",
  name,
  reload,
}: {
  what?: "unread" | "unread.latest";
  name: string;
  reload: Reload;
}) {
  const t = useT(DEFAULT_HOME_CATALOGS);
  return (
    <ResourceRowError
      message={t(what, { name })}
      onRetry={reload.run}
      retrying={reload.running}
    />
  );
}

export function ExtensionLead({
  ext,
  space,
  reload,
}: {
  ext: HomeExtension;
  space: HomeSpace;
  reload: Reload;
}) {
  const t = useT(DEFAULT_HOME_CATALOGS);
  const extensions = spaceTabHref(space.id, "extensions");
  const { firstStep: step, recent } = ext;
  const count = ext.types.find((x) => x.slug === step?.type)?.count ?? 0;
  const mark =
    recent.length === 0
      ? justAdded(ext) && t("mark.justAdded")
      : count === 1 && t("mark.firstDone");
  return (
    <SectionCard
      title={ext.name}
      actions={
        <span className="flex items-center gap-3">
          {mark && (
            <StatusPill
              kind={recent.length === 0 ? "unknown" : "healthy"}
              label={mark}
            />
          )}
          <Link
            href={extensions}
            aria-label={t("manage.label", { name: ext.name })}
            className={DOOR}
          >
            {t("manage")}
          </Link>
        </span>
      }
    >
      {!step ? (
        <Move title={t("ext.noTypes")}>
          <Button as={Link} href={extensions} color="primary" radius="md">
            {t("ext.noTypes.button")}
          </Button>
        </Move>
      ) : recent.length === 0 ? (
        <FirstMove step={step} space={space} onAdded={reload.run} />
      ) : (
        <InUse recent={recent} />
      )}
    </SectionCard>
  );
}

function InUse({ recent }: { recent: HomeRecord[] }) {
  const t = useT(DEFAULT_HOME_CATALOGS);
  const locale = useConsoleLocale();
  const router = useRouter();
  const titleOf = (r: HomeRecord) => r.title.trim() || t("untitled");
  const first = recent[0]!;
  const title = titleOf(first);
  const next = upcoming(first.date);
  const day = (date: string) =>
    formatAbsoluteDate(date, Date.now(), { locale });
  return (
    <>
      <Move
        title={
          next ? t("next.dated", { title, date: day(next) }) : t("next.plain")
        }
      >
        <Button
          as={Link}
          href={openPath("entity", first.id)}
          color="primary"
          radius="md"
          className="max-w-full"
        >
          <span className="truncate">{t("next.button", { title })}</span>
        </Button>
      </Move>
      <div className="flex flex-col divide-y divide-foreground/[0.05] border-t border-foreground/[0.05]">
        {recent.map((r) => (
          <ResourceRow
            key={r.id}
            primary={titleOf(r)}
            secondary={r.date ? day(r.date) : undefined}
            status={statusPillFor(r.status) ?? undefined}
            onSelect={() => router.push(openPath("entity", r.id))}
          />
        ))}
      </div>
    </>
  );
}

/** The space itself: what it is for, then its own next move. */
export function OwnLead({
  own,
  space,
  unread,
  reload,
}: {
  own: DefaultHomeRead["own"];
  space: HomeSpace;
  /** An extension could not be read: having no type is not being empty. */
  unread: boolean;
  reload: Reload;
}) {
  const t = useT(DEFAULT_HOME_CATALOGS);
  const market = useMarketplaceModal();
  const { firstStep: step, recent } = own;
  const [purpose] = (space.purpose ?? "").split(/(?<=[.!?])\s/);
  return (
    <SectionCard title={space.name}>
      {purpose && (
        <p className="max-w-prose pb-2 type-row-title text-foreground/70">
          {purpose}
        </p>
      )}
      {own.failed ? (
        <Unread what="unread.latest" name={space.name} reload={reload} />
      ) : unread && !step ? (
        <Unread name={space.name} reload={reload} />
      ) : recent.length > 0 ? (
        <InUse recent={recent} />
      ) : step ? (
        <FirstMove step={step} space={space} onAdded={reload.run} />
      ) : (
        <Move
          title={t("own.empty.title", { space: space.name })}
          body={t("own.empty.body")}
        >
          {market ? (
            <Button
              color="primary"
              radius="md"
              onPress={() => market.open({ filter: { kind: "template" } })}
            >
              {t("own.empty.button")}
            </Button>
          ) : (
            <Button
              as={Link}
              href={navHref("marketplace")}
              color="primary"
              radius="md"
            >
              {t("own.empty.button")}
            </Button>
          )}
        </Move>
      )}
    </SectionCard>
  );
}
