"use client";

/**
 * A space's HOME on pod admin's space page (design dddd1207, founder
 * decisions of 7 Dec 2026): the space's start page hosted INSIDE its page.
 *
 *   - The pod says what the space opens on (`surfaces.spaceHome`): the
 *     template's start page, else the main thing its contract derives
 *     (`homePlan`). Pod admin never draws the home itself: a declared CELL
 *     runs in a module frame (`CellByKey`), as the space map does.
 *   - A space opened with no project shows the WHOLE space. A picker lists the
 *     projects homed in the space or using it; choosing one stamps the
 *     project FILTER on the cell's reads (`identity.projectFilter`, frame
 *     contract 16: this space, only what is filed in the project). The host
 *     stamps it, never the cell's params; the project rides `?project=`.
 *   - The cell missing on this pod (a template declared a cell this pod does
 *     not hold) shows the space map with one quiet line, never a blank or
 *     "not found" (`CellByKey`'s own fallback).
 *   - A project with nothing filed in the space shows the empty state with
 *     the playbook that starts its work (`playbooks.run`), or says none fits.
 *
 * States, never folded: loading (skeleton), failed (Retry), the drawn home.
 * The picker's own read failing is said beside it, never "no projects".
 */

import { Button, Select, SelectItem, addToast } from "@heroui/react";
import { useRouter, useSearchParams } from "next/navigation";
import { useMemo, type ReactNode } from "react";
import { trpc } from "../../../lib/trpc";
import { useT } from "../../../lib/i18n/locale-provider";
import { ResourceRowError } from "../../(admin)/components/resource-row";
import { CellByKey } from "../object/content/rendered-object";
import { RendererSkeleton } from "../object/content/module-frame";
import { SpaceMap } from "../space-map/space-map";
import { SPACE_MAP_CATALOGS } from "../space-map/copy";
import { homePlan, pickedProject, projectStartPlaybooks } from "./model";

const ALL = "all";

export function SpaceHome({
  workspaceId,
  name,
  door,
}: {
  workspaceId: string;
  name: string;
  /** The page's door beside a map that is not drawn (Open in app). */
  door?: ReactNode;
}) {
  const t = useT(SPACE_MAP_CATALOGS);
  const router = useRouter();
  const searchParams = useSearchParams();
  const read = trpc.surfaces.spaceHome.useQuery(
    { workspaceId },
    { retry: false, staleTime: 30_000 }
  );
  const plan = homePlan({
    isLoading: read.isLoading,
    error: read.error,
    data: read.data,
  });
  const projects = read.data?.projects ?? [];
  const project = pickedProject(searchParams.get("project"), projects);
  const chosen = projects.find((p) => p.id === project) ?? null;

  const choose = (id: string | null) => {
    const next = new URLSearchParams(searchParams.toString());
    if (id) next.set("project", id);
    else next.delete("project");
    const query = next.toString();
    router.replace(query ? `?${query}` : "?", { scroll: false });
  };

  const map = (note: string | null) => (
    <div className="flex flex-col gap-3">
      {note ? <p className="text-small text-foreground/65">{note}</p> : null}
      <SpaceMap
        anchor={{ kind: "workspace", id: workspaceId }}
        workspaceId={workspaceId}
        name={name}
        layer={null}
        door={door}
      />
    </div>
  );

  switch (plan.state) {
    case "loading":
      return <RendererSkeleton fill subject="cell" />;
    case "failed":
      return (
        <ResourceRowError
          message={t("home.loadFailed")}
          onRetry={() => void read.refetch()}
        />
      );
    case "door":
      return (
        <div className="flex flex-col gap-3">
          <p className="flex flex-wrap items-center gap-x-3 text-small text-foreground/85">
            {t("home.door", { title: plan.title })}
            <a
              href={plan.openUrl}
              className="rounded-sm text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
            >
              {t("home.door.open")}
            </a>
          </p>
          {map(null)}
        </div>
      );
    case "derived":
      return map(t("home.main", { noun: plan.noun }));
    case "map":
      return map(
        plan.reason === "unreadable" ? t("home.unreadable") : t("home.noMain")
      );
    case "cell":
      break;
  }

  return (
    <div className="flex flex-col gap-4">
      <ProjectPicker
        projects={projects}
        value={project}
        onChange={choose}
        failed={read.data?.projectsUnavailable ?? null}
      />
      {chosen ? (
        <ProjectEmpty
          workspaceId={workspaceId}
          projectId={chosen.id}
          projectName={chosen.name}
        />
      ) : null}
      {/* Another project is another frame: its reads are stamped at its start. */}
      <CellByKey
        key={project ?? ALL}
        cellKey={plan.cellKey}
        identity={{
          anchor: { kind: "workspace", id: workspaceId },
          ...(project ? { projectFilter: project } : {}),
        }}
        workspaceId={workspaceId}
        title={plan.title}
        fill
        fallback={map(t("home.unavailable"))}
        subject="cell"
      />
    </div>
  );
}

function ProjectPicker({
  projects,
  value,
  onChange,
  failed,
}: {
  projects: Array<{ id: string; name: string }>;
  value: string | null;
  onChange: (id: string | null) => void;
  failed: string | null;
}) {
  const t = useT(SPACE_MAP_CATALOGS);
  // OMIT: no project to pick and nothing failed: no picker at all.
  if (projects.length === 0 && !failed) return null;
  if (projects.length === 0) {
    return (
      <p role="status" className="text-small text-foreground/65">
        {t("home.project.unavailable")}
      </p>
    );
  }
  return (
    <Select
      size="sm"
      radius="md"
      variant="bordered"
      className="max-w-xs"
      label={t("home.project.label")}
      selectedKeys={[value ?? ALL]}
      disallowEmptySelection
      onSelectionChange={(keys) => {
        const key = Array.from(keys as Set<string>)[0];
        onChange(key && key !== ALL ? key : null);
      }}
    >
      {[
        <SelectItem key={ALL}>{t("home.project.all")}</SelectItem>,
        ...projects.map((p) => <SelectItem key={p.id}>{p.name}</SelectItem>),
      ]}
    </Select>
  );
}

/**
 * The empty state of a project in this space: shown only once the pod says
 * nothing is filed there (`entities.list` with the space AND the project,
 * `projectWithinWorkspace`: the intersection the frame door's filter reads).
 * A read that failed says so: it never reads as "empty".
 */
function ProjectEmpty({
  workspaceId,
  projectId,
  projectName,
}: {
  workspaceId: string;
  projectId: string;
  projectName: string;
}) {
  const t = useT(SPACE_MAP_CATALOGS);
  const filed = trpc.entities.list.useQuery(
    { workspaceId, projectId, projectWithinWorkspace: true, limit: 1 },
    { retry: false, staleTime: 15_000 }
  );
  const playbooks = trpc.playbooks.listAllPage.useQuery(
    { workspaceId, status: "active", limit: 100 },
    { retry: false, staleTime: 60_000, enabled: filed.data?.total === 0 }
  );
  const run = trpc.playbooks.run.useMutation({
    onSuccess: (_res, vars) => {
      void filed.refetch();
      const started = playbooks.data?.playbooks.find(
        (p) => p.id === vars.playbookId
      );
      addToast({
        title: t("home.empty.started", { name: started?.name ?? "" }),
        color: "success",
      });
    },
  });
  const rows = useMemo(() => playbooks.data?.playbooks ?? [], [playbooks.data]);
  const { fits, more } = useMemo(() => projectStartPlaybooks(rows), [rows]);

  if (filed.error) {
    return (
      <ResourceRowError
        message={t("home.empty.checkFailed")}
        onRetry={() => void filed.refetch()}
      />
    );
  }
  if (filed.data?.total !== 0) return null;
  return (
    <section
      aria-label={t("home.empty.title", { project: projectName })}
      className="flex flex-col gap-2 rounded-lg bg-content2 px-4 py-4"
    >
      <p className="text-small font-medium text-foreground">
        {t("home.empty.title", { project: projectName })}
      </p>
      <p className="text-small text-foreground/70">{t("home.empty.body")}</p>
      {playbooks.isLoading ? null : playbooks.error ? (
        <ResourceRowError
          message={t("home.empty.checkFailed")}
          onRetry={() => void playbooks.refetch()}
        />
      ) : fits.length === 0 ? (
        <p className="text-small text-foreground/65">
          {t("home.empty.noPlaybook")}
        </p>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          {fits.map((p) => (
            <Button
              key={p.id}
              size="sm"
              color="primary"
              isLoading={run.isPending && run.variables?.playbookId === p.id}
              onPress={() =>
                run.mutate({ playbookId: p.id, workspaceId, projectId })
              }
            >
              {t("home.empty.start", { name: p.name })}
            </Button>
          ))}
          {more > 0 ? (
            <span className="text-small text-foreground/65">
              {t("home.empty.more", { count: more })}
            </span>
          ) : null}
        </div>
      )}
      {run.error ? (
        <p role="alert" className="text-small text-danger">
          {run.error.message}
        </p>
      ) : null}
    </section>
  );
}
