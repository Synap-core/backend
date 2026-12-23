"use client";

/**
 * The apps step (`/start/apps`): the applications this pod already approved
 * (`apps.podApproved`), each a door that opens the app. Nothing here approves
 * or changes anything. Empty is an INVITATION (what an approved app is, and
 * the Applications page where an admin approves one), never a blank; a
 * FAILED read is an error with Retry. Continue only.
 */
import Link from "next/link";
import { useState } from "react";
import { Button, Chip } from "@heroui/react";
import { SquareCode } from "lucide-react";
import { permissionLabel } from "@synap-core/types/grants";
import { trpc } from "../../../lib/trpc";
import { navHref } from "../../../lib/console-nav";
import { ExitLink } from "../../../lib/exit-link";
import { publisherExit } from "../../../lib/open-in";
import { useT } from "../../../lib/i18n/locale-provider";
import { HostName } from "../../_lib/host-name";
import { ResourceRowError } from "../../(admin)/components/resource-row";
import { StepActions } from "../_lib/step-actions";
import { visibleApps } from "./_lib/apps-model";
import { en, fr } from "./_lib/copy";

const CATALOGS = { en, fr };

export function AppsStepForm() {
  const t = useT(CATALOGS);
  const [showAll, setShowAll] = useState(false);
  const apps = trpc.apps.podApproved.useQuery(undefined, {
    staleTime: 60_000,
    retry: false,
  });
  const { shown, hidden } = visibleApps(apps.data ?? [], showAll);

  return (
    <>
      <div className="flex flex-col gap-1.5">
        <h1 className="font-heading text-[22px] font-semibold leading-tight tracking-tight text-foreground">
          {t("title")}
        </h1>
        <p className="text-[13.5px] text-foreground/70">{t("lead")}</p>
      </div>

      {apps.isError ? (
        <ResourceRowError
          message={t("failed")}
          retrying={apps.isFetching}
          onRetry={() => void apps.refetch()}
        />
      ) : apps.isLoading ? (
        <p
          role="status"
          aria-busy="true"
          className="text-[12.5px] text-foreground/60"
        >
          {t("loading")}
        </p>
      ) : (apps.data ?? []).length === 0 ? (
        <div className="flex flex-col items-start gap-2 rounded-lg border border-dashed border-foreground/15 px-4 py-4">
          <p className="text-[13.5px] font-medium text-foreground">
            {t("emptyTitle")}
          </p>
          <p className="text-[12.5px] text-foreground/70">{t("empty")}</p>
          <Button
            as={Link}
            href={navHref("apps")}
            size="sm"
            variant="flat"
            radius="md"
          >
            {t("emptyDoor")}
          </Button>
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          {shown.map((app) => {
            const exit = publisherExit(app.href);
            return (
              <div
                key={app.clientId ?? app.href ?? app.name}
                className="flex items-center justify-between gap-3 rounded-lg bg-content1 p-3 ring-1 ring-inset ring-foreground/10"
              >
                <div className="flex min-w-0 items-start gap-3">
                  <SquareCode
                    size={18}
                    className="mt-0.5 shrink-0 text-foreground/70"
                    aria-hidden
                  />
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      {/* An app Synap has not checked goes by its domain: the
                          name it gives itself is its own words. */}
                      {app.verified || !app.domain ? (
                        <p className="break-words text-[14px] font-medium">
                          {app.name}
                        </p>
                      ) : (
                        <HostName
                          host={app.domain}
                          className="min-w-0 text-[14px] font-medium text-foreground"
                        />
                      )}
                      {app.verified && (
                        <Chip size="sm" variant="flat">
                          {t("synapApp")}
                        </Chip>
                      )}
                    </div>
                    {app.permissions.length > 0 && (
                      <p className="mt-0.5 text-[12px] leading-5 text-foreground/65">
                        {app.permissions.map(permissionLabel).join(" · ")}
                      </p>
                    )}
                  </div>
                </div>
                {exit && (
                  <ExitLink
                    exit={exit}
                    label={t("open")}
                    ariaLabel={t("openApp", { name: app.name })}
                  />
                )}
              </div>
            );
          })}
          {hidden > 0 && (
            <div>
              <Button
                size="sm"
                variant="light"
                radius="md"
                onPress={() => setShowAll(true)}
              >
                {t("showAll", { count: hidden + shown.length })}
              </Button>
            </div>
          )}
        </div>
      )}

      <StepActions
        step="apps"
        action="continue"
        backHref="/start/projects"
        labels={{
          continue: t("continue"),
          back: t("back"),
          recordFailed: t("recordFailed"),
        }}
      />
    </>
  );
}
