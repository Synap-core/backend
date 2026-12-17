"use client";

/**
 * "Apps your company uses" on Connected: the apps a pod admin approved for
 * everyone (`apps.podApproved`, decision 15a58e96), which every member reads.
 * Each row names the app by its domain, says what it may do in the reader's
 * own spaces, and opens it at its own https page. It lists apps, never who
 * connected them; the reader's own connections are the Applications below.
 */

import { Button, Card, CardBody, Chip, Spinner } from "@heroui/react";
import { SquareCode } from "lucide-react";
import { permissionLabel } from "@synap-core/types/grants";
import { trpc } from "../../../lib/trpc";
import { ExitLink } from "../../../lib/exit-link";
import { publisherExit } from "../../../lib/open-in";
import { HostName } from "../../_lib/host-name";
import { connectedT } from "./copy";

export function CompanyAppsSection() {
  const t = connectedT();
  const apps = trpc.apps.podApproved.useQuery(undefined, {
    staleTime: 60_000,
  });
  return (
    <section className="mb-9 space-y-3" aria-labelledby="company-apps">
      <div className="flex items-center justify-between gap-3">
        <h2 id="company-apps" className="text-sm font-medium text-foreground">
          {t("company.title")}
        </h2>
        {apps.data ? (
          <span className="text-xs text-foreground/65">{apps.data.length}</span>
        ) : null}
      </div>
      <p className="text-xs leading-5 text-foreground/65">
        {t("company.hint")}
      </p>

      {apps.isError ? (
        <div
          role="alert"
          className="rounded-lg border border-foreground/10 px-4 py-3"
        >
          <p className="text-xs text-danger">{t("company.failed")}</p>
          <Button
            size="sm"
            variant="flat"
            className="mt-2 min-h-10"
            isLoading={apps.isFetching}
            onPress={() => void apps.refetch()}
          >
            {t("company.retry")}
          </Button>
        </div>
      ) : apps.isLoading ? (
        <div className="flex items-center gap-3 px-1 py-3 text-sm text-foreground/65">
          <Spinner size="sm" /> {t("company.loading")}
        </div>
      ) : (apps.data ?? []).length === 0 ? (
        <div className="rounded-lg border border-dashed border-foreground/15 px-4 py-5 text-sm text-foreground/65">
          {t("company.empty")}
        </div>
      ) : (
        (apps.data ?? []).map((app) => {
          const exit = publisherExit(app.href);
          return (
            <Card
              key={app.clientId ?? app.href ?? app.name}
              shadow="none"
              className="border border-foreground/10 bg-content1"
            >
              <CardBody className="flex-row items-center justify-between gap-3 p-4">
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
                        <p className="break-words text-sm font-medium">
                          {app.name}
                        </p>
                      ) : (
                        <HostName
                          host={app.domain}
                          className="min-w-0 text-sm font-medium text-foreground"
                        />
                      )}
                      {app.verified ? (
                        <Chip size="sm" variant="flat">
                          {t("company.synapApp")}
                        </Chip>
                      ) : null}
                    </div>
                    {app.permissions.length > 0 ? (
                      <p className="mt-1 text-xs leading-5 text-foreground/65">
                        {app.permissions.map(permissionLabel).join(" · ")}
                      </p>
                    ) : null}
                  </div>
                </div>
                {exit ? (
                  <ExitLink exit={exit} label={t("company.open")} />
                ) : null}
              </CardBody>
            </Card>
          );
        })
      )}
    </section>
  );
}
