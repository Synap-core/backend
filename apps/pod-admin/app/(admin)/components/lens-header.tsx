"use client";

/**
 * The LENS HEADER: the left of the console's top bar says WHERE you are, the
 * page shows WHAT you came for (design note 39964291 §2; founder, 22 Dec
 * 2026: "the best place should be on the header itself").
 *
 *   • the pod        the Synap mark + "Your pod", no colour
 *   • a project      mark / [plate] Project ▾
 *   • a space        mark / [plate] Space ▾
 *   • space in project  mark / [plate] Project › [plate] Space ▾
 *   • a goal         the project's (the goal is the page's own object)
 *
 * The small Synap mark stays first on every page and is the door to Home.
 * Each name is a door (the project's Home, the space inside the project, the
 * whole space); the ▾ opens the lens menu: About (the project's description,
 * which left the top of its page), Change Home, the whole space with the note
 * "This Home shows all of <space>", Leave. A wash of the places' identity
 * colours sits behind the names (`lensWash`, header style A): at most 24 %,
 * OKLab, fading out before Search. Every place has a slot (stored, else
 * derived from its id), so there is no "no colour" case.
 *
 * Reads: `projects.get` and `workspaces.adminGet`, the same cached reads the
 * sidebar makes (`use-scope-nav`). States: a name still loading is a quiet
 * placeholder; a place that cannot be read draws no name (the page says so,
 * with Retry), never a wrong one.
 */
import {
  Button,
  Drawer,
  DrawerBody,
  DrawerContent,
  DrawerHeader,
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@heroui/react";
import {
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  LogOut,
  Pencil,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { Suspense, useState, type ReactNode } from "react";
import { navHref } from "../../../lib/console-nav";
import { useT } from "../../../lib/i18n/locale-provider";
import { trpc } from "../../../lib/trpc";
import { SynapMark } from "../../_lib/brand/synap-mark";
import {
  identitySlot,
  settingsIdentity,
  type IdentityMarkInput,
} from "../../_lib/identity-mark/identity-mark-model";
import { EditableIdentityMark } from "../../_lib/identity-mark/editable-identity-mark";
import { IdentityMark } from "../../_lib/identity-mark/identity-mark";
import { LENS_CATALOGS } from "../../_lib/lens/copy";
import { projectSpaceHref } from "../../_lib/lens/hrefs";
import { lensWash } from "../../_lib/lens/lens-wash";
import {
  HomePicker,
  homeAccessOf,
  useHomeControl,
  useHomeState,
  type HomeScope,
} from "../../_lib/scope-home/scope-home";
import { lensOf, scopeHref, type Lens } from "./scope-nav/scope";

const STALE = { retry: false, staleTime: 30_000 } as const;

interface Place extends IdentityMarkInput {
  name: string;
  description?: string | null;
  workspaceId?: string | null;
}

/** The pod's own left slot, and the lens when a project or a space is open. */
export function LensHeader() {
  return (
    <Suspense fallback={<PodLens />}>
      <LensHeaderInner />
    </Suspense>
  );
}

function LensHeaderInner() {
  const lens = lensOf(usePathname() ?? "", useSearchParams());
  return lens ? <PlaceLens lens={lens} /> : <PodLens />;
}

function PodLens() {
  const t = useT(LENS_CATALOGS);
  return (
    <Link
      href={navHref("home")}
      aria-label={t("lens.pod.aria")}
      className="inline-flex shrink-0 items-center gap-2 rounded-md hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
    >
      <SynapMark size={18} className="shrink-0 select-none" />
      <span className="whitespace-nowrap type-caption font-medium tracking-tight text-foreground">
        {t("lens.pod")}
      </span>
    </Link>
  );
}

/** The mark, always first: the door to the pod's Home. */
function PodMark() {
  const t = useT(LENS_CATALOGS);
  return (
    <Link
      href={navHref("home")}
      aria-label={t("lens.pod.aria")}
      className="inline-flex h-7 shrink-0 items-center rounded-md px-1 hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
    >
      <SynapMark size={18} className="select-none" />
    </Link>
  );
}

function PlaceLens({ lens }: { lens: Lens }) {
  const t = useT(LENS_CATALOGS);
  const projectRead = trpc.projects.get.useQuery(
    { id: lens.projectId ?? "" },
    { ...STALE, enabled: lens.projectId !== null }
  );
  const spaceRead = trpc.workspaces.adminGet.useQuery(
    { id: lens.spaceId ?? "" },
    { ...STALE, enabled: lens.spaceId !== null }
  );
  const p = projectRead.data?.project;
  // Where a sub-project sits: its parent, when the reader can see it.
  const parent = projectRead.data?.parent ?? null;
  const project: Place | null =
    lens.projectId && p
      ? {
          id: p.id,
          name: p.name,
          colorSlot: p.colorSlot ?? null,
          icon: p.icon ?? null,
          description: p.description ?? null,
          workspaceId: p.workspaceId ?? null,
        }
      : null;
  const w = spaceRead.data as
    | { id: string; name: string; settings?: Record<string, unknown> | null }
    | undefined;
  const space: Place | null =
    lens.spaceId && w
      ? { id: w.id, name: w.name, ...settingsIdentity(w.settings) }
      : null;

  // A place still on its way has no colour yet: the wash arrives with it.
  const wash = lensWash(
    project ? identitySlot(project) : null,
    space ? identitySlot(space) : null
  );
  const loading =
    (lens.projectId !== null && projectRead.isLoading) ||
    (lens.spaceId !== null && spaceRead.isLoading);
  // A read that failed says so and offers another go, never a bare "Synap /".
  const failed =
    (lens.projectId !== null && projectRead.isError) ||
    (lens.spaceId !== null && spaceRead.isError);
  const retry = () => {
    if (projectRead.isError) void projectRead.refetch();
    if (spaceRead.isError) void spaceRead.refetch();
  };

  return (
    <div className="relative flex min-w-0 items-center gap-1.5 self-stretch">
      {wash && (
        <span
          aria-hidden
          data-lens-wash=""
          className="pointer-events-none absolute -left-4 inset-y-0 w-[min(34rem,60vw)]"
          style={{ background: wash.background }}
        />
      )}
      <PodMark />
      <span aria-hidden className="relative text-foreground/40">
        /
      </span>
      <div className="relative flex min-w-0 items-center gap-1">
        {loading && (
          <span
            role="status"
            aria-hidden
            className="h-4 w-24 animate-pulse rounded bg-foreground/[0.08]"
          />
        )}
        {failed && !loading && !project && !space && (
          <button
            type="button"
            onClick={retry}
            data-testid="lens-retry"
            className="inline-flex h-7 items-center rounded-md px-2 type-meta text-foreground/75 underline decoration-foreground/30 underline-offset-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
          >
            {t("lens.failed")}
          </button>
        )}
        {lens.projectId && project && parent && (
          <>
            <Link
              href={scopeHref(
                { kind: "project", id: parent.id },
                { kind: "home" }
              )}
              data-lens-parent={parent.id}
              aria-label={t("lens.parent", { name: parent.name })}
              className="inline-flex h-7 min-w-0 items-center rounded-md px-1 hover:bg-foreground/[0.06] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
            >
              <span className="max-w-[8ch] truncate type-caption text-foreground/65 sm:max-w-[18ch]">
                {parent.name}
              </span>
            </Link>
            <ChevronRight
              aria-hidden
              className="h-3.5 w-3.5 shrink-0 text-foreground/40"
            />
          </>
        )}
        {lens.projectId && project && (
          <PlaceDoor
            place={project}
            kind="project"
            href={scopeHref(
              { kind: "project", id: project.id },
              { kind: "home" }
            )}
            // On a phone the project part truncates first.
            narrow={space !== null}
          />
        )}
        {project && space && (
          <ChevronRight
            aria-hidden
            className="h-3.5 w-3.5 shrink-0 text-foreground/40"
          />
        )}
        {lens.spaceId && space && (
          <PlaceDoor
            place={space}
            kind="space"
            href={
              project
                ? projectSpaceHref(project.id, space.id)
                : scopeHref(
                    { kind: "workspace", id: space.id },
                    { kind: "home" }
                  )
            }
          />
        )}
        {(project || space) && <LensMenu project={project} space={space} />}
      </div>
    </div>
  );
}

function PlaceDoor({
  place,
  kind,
  href,
  narrow = false,
}: {
  place: Place;
  kind: "project" | "space";
  href: string;
  narrow?: boolean;
}) {
  return (
    <Link
      href={href}
      data-lens-place={kind}
      className="inline-flex h-7 min-w-0 items-center gap-1.5 rounded-md px-1 hover:bg-foreground/[0.06] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
    >
      <IdentityMark
        kind={kind === "space" ? "workspace" : "project"}
        place={place}
        size="xs"
      />
      <span
        className={`truncate type-caption font-medium text-foreground ${
          narrow
            ? "max-w-[7ch] sm:max-w-[22ch]"
            : "max-w-[18ch] sm:max-w-[28ch]"
        }`}
      >
        {place.name}
      </span>
    </Link>
  );
}

/**
 * The lens menu: at most six rows, only those that apply. The Home it
 * changes is the project's (a project lens) or the space's (a space lens);
 * inside a project a space has no Home of its own to change here.
 */
function LensMenu({
  project,
  space,
}: {
  project: Place | null;
  space: Place | null;
}) {
  const t = useT(LENS_CATALOGS);
  const [about, setAbout] = useState(false);
  const [open, setOpen] = useState(false);
  const pair = project !== null && space !== null;
  const homeScope: HomeScope = project
    ? {
        of: "project",
        id: project.id,
        name: project.name,
        workspaceId: project.workspaceId ?? null,
      }
    : {
        of: "workspace",
        id: space?.id ?? "",
        name: space?.name ?? "",
        workspaceId: space?.id ?? null,
      };
  // In a pair the Home read is the space's (what the page draws), so the
  // "shows all of <space>" note can say when the project does not narrow it.
  const pairHomeScope: HomeScope = {
    of: "workspace",
    id: space?.id ?? "",
    name: space?.name ?? "",
    workspaceId: space?.id ?? null,
  };
  const home = useHomeState(pair ? pairHomeScope : homeScope);
  const control = useHomeControl(homeScope);
  const homeIsSet = home.state === "cell" || home.state === "surface";
  const mayChange = homeAccessOf(homeScope, control.write) !== "read-only";
  const waiting = control.write.state.kind === "proposed";
  const unnarrowed =
    pair && (home.state === "surface" || home.state === "undrawable");
  const leaveName = (project ?? space)?.name ?? "";
  const row =
    "flex min-h-9 w-full items-center justify-between gap-2 rounded-md px-3 py-2 text-left type-meta text-foreground/85 hover:bg-content2/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40";

  return (
    <>
      <Popover placement="bottom-start" isOpen={open} onOpenChange={setOpen}>
        <PopoverTrigger>
          <Button
            isIconOnly
            variant="light"
            size="sm"
            radius="md"
            aria-label={t("lens.menu", { place: leaveName })}
            className="h-7 w-7 min-w-7 text-foreground/65"
          >
            <ChevronDown className="h-3.5 w-3.5" />
          </Button>
        </PopoverTrigger>
        <PopoverContent className="min-w-[240px] max-w-[320px] p-0">
          <div className="flex flex-col p-1">
            {project && (
              <button
                type="button"
                className={row}
                onClick={() => {
                  setOpen(false);
                  setAbout(true);
                }}
              >
                {t("lens.about", { project: project.name })}
              </button>
            )}
            {!pair && homeIsSet && mayChange && !waiting && (
              <button
                type="button"
                className={row}
                onClick={() => {
                  setOpen(false);
                  control.open();
                }}
              >
                {t("lens.changeHome")}
                <Pencil className="h-3.5 w-3.5 text-foreground/40" />
              </button>
            )}
            {pair && space && (
              <Link
                href={scopeHref(
                  { kind: "workspace", id: space.id },
                  { kind: "home" }
                )}
                className={row}
                onClick={() => setOpen(false)}
              >
                {t("lens.wholeSpaceNamed", { space: space.name })}
                <ArrowUpRight className="h-3 w-3 text-foreground/40" />
              </Link>
            )}
            {unnarrowed && project && space && (
              <p
                role="note"
                className="px-3 pb-2 pt-1 type-meta leading-snug text-foreground/65"
              >
                {t("lens.unfiltered", {
                  project: project.name,
                  space: space.name,
                })}
              </p>
            )}
            <div className="my-1 h-px bg-foreground/[0.05]" />
            <Link
              href={navHref("home")}
              className={row}
              onClick={() => setOpen(false)}
            >
              {t("lens.leave", { place: leaveName })}
              <LogOut className="h-3.5 w-3.5 text-foreground/40" />
            </Link>
          </div>
        </PopoverContent>
      </Popover>
      {project && (
        <AboutPanel
          project={project}
          open={about}
          onClose={() => setAbout(false)}
        />
      )}
      {control.picking && <HomePicker scope={homeScope} control={control} />}
    </>
  );
}

/** The project's description, off the top of its page: a side panel. */
function AboutPanel({
  project,
  open,
  onClose,
}: {
  project: Place;
  open: boolean;
  onClose: () => void;
}) {
  const t = useT(LENS_CATALOGS);
  const [all, setAll] = useState(false);
  const text = (project.description ?? "").trim();
  const [first, ...rest] = text.split(/\n\s*\n/);
  const long = rest.length > 0 || first.length > 320;
  const shown =
    all || !long
      ? text
      : first.length > 320
        ? `${first.slice(0, 320).trimEnd()}…`
        : first;
  let body: ReactNode;
  if (!text) {
    body = (
      <p className="text-small text-foreground/65">{t("lens.about.none")}</p>
    );
  } else {
    body = (
      <div className="flex flex-col items-start gap-2">
        <p className="whitespace-pre-line text-small text-foreground/85">
          {shown}
        </p>
        {long && !all && (
          <Button size="sm" variant="light" onPress={() => setAll(true)}>
            {t("lens.about.readAll")}
          </Button>
        )}
      </div>
    );
  }
  return (
    <Drawer
      isOpen={open}
      onClose={onClose}
      placement="right"
      size="xs"
      classNames={{ base: "max-w-[320px]" }}
    >
      <DrawerContent>
        <DrawerHeader className="flex items-center gap-3 text-small font-semibold">
          {/* The project's mark is changed here: its page no longer draws it. */}
          <EditableIdentityMark
            kind="project"
            workspaceId={project.workspaceId ?? null}
            place={{
              id: project.id,
              name: project.name,
              colorSlot: project.colorSlot ?? null,
              icon: project.icon ?? null,
            }}
          />
          {t("lens.about.title", { project: project.name })}
        </DrawerHeader>
        <DrawerBody className="pb-6">{body}</DrawerBody>
      </DrawerContent>
    </Drawer>
  );
}
