"use client";

/**
 * The open section of a space's default Home: ONE extension (or the space
 * itself when none is on) with its next move first, then what it holds. The
 * page's one filled button is here.
 */
import type { ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button } from "@heroui/react";
import { formatAbsoluteDate } from "@synap-core/types/value-format";
import { useConsoleLocale, useT } from "../../../../lib/i18n/locale-provider";
import { navHref } from "../../../../lib/console-nav";
import { ResourceRow } from "../../../(admin)/components/resource-row";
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
  typeHref,
  upcoming,
  usedTypes,
  type DefaultHomeRead,
  type HomeExtension,
  type HomeFirstStep,
  type HomeRecord,
  type HomeType,
} from "./model";
import { TypeRows } from "./type-rows";

export interface HomeSpace {
  id: string;
  name: string;
  /** The reader may add a record here (`homeAccessOf`). */
  canWrite: boolean;
}

const DOOR =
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
  title = step.title,
  body = step.body,
  space,
  onAdded,
}: {
  step: HomeFirstStep;
  title?: string;
  body?: string;
  space: HomeSpace;
  onAdded: () => void;
}) {
  const t = useT(DEFAULT_HOME_CATALOGS);
  return (
    <Move title={title} body={body}>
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

export function ExtensionLead({
  ext,
  space,
  onAdded,
}: {
  ext: HomeExtension;
  space: HomeSpace;
  onAdded: () => void;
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
        <Move title={t("ext.unlisted")}>
          <Button as={Link} href={extensions} color="primary" radius="md">
            {t("ext.unlisted.button")}
          </Button>
        </Move>
      ) : recent.length === 0 ? (
        <FirstMove step={step} space={space} onAdded={onAdded} />
      ) : (
        <InUse recent={recent} />
      )}
      <Holds
        spaceId={space.id}
        types={ext.types}
        stepType={recent.length > 0 ? step?.type : null}
        shown={recent.length}
      />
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

/** Its types: with records, each a door; before the first one, what it adds. */
function Holds({
  spaceId,
  types,
  stepType,
  shown,
}: {
  spaceId: string;
  types: HomeType[];
  /** The type whose records are listed above. */
  stepType: string | null | undefined;
  shown: number;
}) {
  const t = useT(DEFAULT_HOME_CATALOGS);
  const used = usedTypes(types).filter(
    (x) => x.slug !== stepType || x.count > shown
  );
  const words = usedTypes(types).length === 0;
  if (words ? types.length === 0 : used.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-x-5 gap-y-1 border-t border-foreground/[0.05] pt-3 type-caption text-foreground/70">
      {words && (
        <span className="font-medium text-foreground">{t("adds")}</span>
      )}
      {words
        ? types.map((x) => <span key={x.slug}>{x.name}</span>)
        : used.map((x) => (
            <Link
              key={x.slug}
              href={typeHref(spaceId, x.slug)}
              className={DOOR}
            >
              {t("type.count", { name: x.name, count: x.count })}
            </Link>
          ))}
    </div>
  );
}

/** No extension is on: the space leads with its own first step. */
export function OwnLead({
  own,
  space,
  onAdded,
}: {
  own: DefaultHomeRead["own"];
  space: HomeSpace;
  onAdded: () => void;
}) {
  const t = useT(DEFAULT_HOME_CATALOGS);
  const market = useMarketplaceModal();
  const { firstStep: step, types } = own;
  const started = types.some((x) => x.slug === step?.type && x.count > 0);
  return (
    <SectionCard title={space.name}>
      {step ? (
        <FirstMove
          step={step}
          {...(started
            ? { title: t("own.more", { space: space.name }), body: "" }
            : {})}
          space={space}
          onAdded={onAdded}
        />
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
      <TypeRows types={types} spaceId={space.id} />
    </SectionCard>
  );
}
