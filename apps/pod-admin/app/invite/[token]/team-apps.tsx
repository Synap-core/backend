"use client";

/**
 * "The apps your team uses", on the invite's Done screen: what the pod's admin
 * approved for everyone (`apps.podApproved`, a door any signed-in member reads;
 * it names no one's connections). One row per app, one button to its own
 * address. That address is the approval's verified origin: the service keeps
 * only an https origin (`httpsOrigin`), and `publisherExit` checks the scheme
 * again at the link, so there is never a free-text link here. No approved app,
 * a read still going or a failed read: nothing is drawn, never an error wall.
 */
import { SquareCode } from "lucide-react";
import { permissionLabel } from "@synap-core/types/grants";
import { trpc } from "../../../lib/trpc";
import { externalProps } from "../../../lib/exit-link";
import { publisherExit } from "../../../lib/open-in";
import { HostName } from "../../_lib/host-name";
import { inviteT } from "./copy";

const BUTTON =
  "inline-flex min-h-11 w-full items-center justify-center rounded-medium bg-primary px-4 type-caption font-medium text-primary-foreground sm:w-auto";

/** The few words that say what an app may do, never a wall of permissions. */
function mayDo(permissions: readonly string[]): string | null {
  if (permissions.length === 0) return null;
  const shown = permissions.slice(0, 2).map(permissionLabel).join(" · ");
  return permissions.length > 2 ? `${shown} …` : shown;
}

/** Gated by `enabled`: a person not signed in yet cannot read it. */
export function useTeamApps(enabled: boolean) {
  const q = trpc.apps.podApproved.useQuery(undefined, {
    enabled,
    retry: false,
    staleTime: 60_000,
  });
  return enabled && !q.isError ? (q.data ?? []) : [];
}

type Apps = ReturnType<typeof useTeamApps>;

/** The apps that have a safe address to open; the rest are not offered. */
export function openableApps(list: Apps) {
  return list.flatMap((app) => {
    const exit = publisherExit(app.href);
    return exit ? [{ app, exit }] : [];
  });
}

export function TeamApps({ apps }: { apps: ReturnType<typeof openableApps> }) {
  const t = inviteT();
  if (apps.length === 0) return null;
  return (
    <section aria-labelledby="team-apps" className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h2 id="team-apps" className="type-caption font-medium text-foreground">
          {t("done.apps.title")}
        </h2>
        <p className="type-meta text-foreground/65">{t("done.apps.lead")}</p>
      </div>
      <ul className="flex flex-col gap-3">
        {apps.map(({ app, exit }) => (
          <li
            key={app.clientId ?? app.href ?? app.name}
            className="flex flex-col gap-3 rounded-medium p-3 ring-1 ring-inset ring-foreground/10"
          >
            <div className="flex min-w-0 items-start gap-3">
              <SquareCode
                aria-hidden
                className="mt-0.5 h-5 w-5 shrink-0 text-foreground/70"
              />
              <div className="min-w-0">
                {/* An app Synap has not checked goes by its domain: the name
                    it gives itself is its own words. */}
                {app.verified || !app.domain ? (
                  <p className="break-words type-caption font-medium">
                    {app.name}
                  </p>
                ) : (
                  <HostName
                    host={app.domain}
                    className="type-caption font-medium text-foreground"
                  />
                )}
                {mayDo(app.permissions) ? (
                  <p className="type-meta text-foreground/65">
                    {mayDo(app.permissions)}
                  </p>
                ) : null}
              </div>
            </div>
            <a
              href={exit.href}
              {...externalProps(exit.href)}
              className={BUTTON}
            >
              {t("done.apps.open", {
                name: app.verified || !app.domain ? app.name : app.domain,
              })}
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}
