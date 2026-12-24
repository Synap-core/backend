"use client";

/**
 * "Extensions" on a space's default Home: one row each, opening in place on
 * its own quiet first step and the way to manage it. The ones that are off are
 * one line. The page's filled button is never here.
 */
import { useState } from "react";
import Link from "next/link";
import { Puzzle } from "lucide-react";
import { nounInSentence } from "@synap-core/types/vocabulary";
import { useConsoleLocale, useT } from "../../../../lib/i18n/locale-provider";
import { ResourceRow } from "../../../(admin)/components/resource-row";
import { SectionCard } from "../../../(admin)/components/section-card";
import { spaceTabHref } from "../../../(admin)/workspaces/[id]/_lib/space-tabs";
import { AddRecordButton } from "./add-record";
import { DEFAULT_HOME_CATALOGS } from "./copy";
import { DOOR, Unread, type HomeSpace, type Reload } from "./lead";
import { byCount, justAdded, usedTypes, type HomeExtension } from "./model";

export function ExtensionRows({
  on,
  off,
  space,
  reload,
}: {
  on: HomeExtension[];
  off: HomeExtension[];
  space: HomeSpace;
  reload: Reload;
}) {
  const t = useT(DEFAULT_HOME_CATALOGS);
  const locale = useConsoleLocale();
  const [opened, setOpened] = useState<string | null>(null);
  if (on.length + off.length === 0) return null;
  const extensions = spaceTabHref(space.id, "extensions");
  const about = (e: HomeExtension) => {
    const used = byCount(usedTypes(e.types).filter((x) => !x.role));
    if (used.length > 0)
      return used
        .slice(0, 2)
        .map((x) =>
          t("type.count", {
            name: nounInSentence(x.count === 1 ? x.name : x.plural),
            count: x.count,
          })
        )
        .join(", ");
    if (!e.firstStep) return t("ext.noTypes");
    return justAdded(e)
      ? t("mark.justAdded")
      : t("ext.notStarted", { title: e.firstStep.title });
  };
  return (
    <SectionCard variant="flat" title={t("ext.title")}>
      <div className="flex flex-col divide-y divide-foreground/[0.05]">
        {on.map((e) =>
          e.failed ? (
            <Unread key={e.slug} name={e.name} reload={reload} />
          ) : (
            <div key={e.slug}>
              <ResourceRow
                Icon={Puzzle}
                primary={e.name}
                secondary={about(e)}
                expanded={opened === e.slug}
                onSelect={() => setOpened(opened === e.slug ? null : e.slug)}
              />
              {opened === e.slug && (
                <div className="flex flex-col items-start gap-3 pb-4 pl-10 pr-3">
                  {e.firstStep && e.recent.length === 0 && (
                    <p className="max-w-prose type-caption text-foreground/70">
                      {e.firstStep.body || e.firstStep.title}
                    </p>
                  )}
                  <div className="flex flex-wrap items-center gap-4">
                    {e.firstStep &&
                      (space.canWrite ? (
                        <AddRecordButton
                          quiet
                          step={e.firstStep}
                          workspaceId={space.id}
                          onClosed={reload.run}
                        />
                      ) : (
                        <p className="type-caption text-foreground/70">
                          {t("readOnly")}
                        </p>
                      ))}
                    <Link
                      href={extensions}
                      aria-label={t("manage.label", { name: e.name })}
                      className={DOOR}
                    >
                      {t("manage")}
                    </Link>
                  </div>
                </div>
              )}
            </div>
          )
        )}
      </div>
      {off.length > 0 && (
        <p className="type-caption text-foreground/70">
          {t("off", {
            n: off.length,
            names: new Intl.ListFormat(locale).format(off.map((e) => e.name)),
          })}{" "}
          <Link
            href={extensions}
            className="text-foreground underline underline-offset-2"
          >
            {t("off.door")}
          </Link>
        </p>
      )}
    </SectionCard>
  );
}
