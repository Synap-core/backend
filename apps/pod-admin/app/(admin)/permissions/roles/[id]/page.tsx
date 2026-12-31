"use client";

/**
 * A role's page (preview `pm-role`, `pm-role-new`): what it allows area by
 * area, the two lines that bound it (writes still ask first unless an
 * exception says otherwise; a personality never changes access), what it
 * never allows, and who holds it.
 *
 *   built-in   fixed: the levels as marks, one primary, Duplicate, which
 *              makes "<name> (copy)", a custom role, and opens it
 *   custom     the role made here: its name and line edit in place, each
 *              area's level is the level control and saves on change
 *              (`grantRoles.update`, through `setAreaLevel`: the shared
 *              model narrows or widens exactly one area); Duplicate; Delete
 *              (`grantRoles.archive`), which never changes what was already
 *              given (a role is copied when it is given). While agents hold
 *              it exactly, "Also update the N agents that hold it" (on by
 *              default) gives them a changed level too (`grantRoles.reapply`,
 *              founder decision D2); customised agents are never touched. A
 *              change that would give those agents more waits under one
 *              warning line until it is saved; any other saves at once and
 *              says "Saved"
 *
 * Who holds it: the agents whose limits equal it today (`roles.ts`); a
 * failed read says so. The id is a preset id or a stored role's uuid; one
 * that is neither is "No such role" (gone), never an empty page.
 */

import { addToast, Button, Checkbox, Input } from "@heroui/react";
import {
  ArrowLeft,
  Check,
  ChevronRight,
  LayoutGrid,
  Lock,
  X,
} from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ACCESS_AREAS,
  AREA_LEVELS,
  areaLevelLabel,
  areaLevelsOfPermissions,
  parsePlace,
  placeSpaceIds,
  setAreaLevel,
  toGrantRoleInput,
  type AccessAreaId,
  type AreaLevel,
  type GrantRole,
} from "@synap-core/types/grants";
import { navHref, navSection } from "../../../../../lib/console-nav";
import { readableError } from "../../../../../lib/format";
import { redirectToLoginIfUnauthorized } from "../../../../../lib/auth-redirect";
import {
  useConsoleLocale,
  useT,
} from "../../../../../lib/i18n/locale-provider";
import { trpc } from "../../../../../lib/trpc";
import { ACCESS_CATALOGS } from "../../../../_lib/access/copy";
import { andList, areaWord } from "../../../../_lib/access/access-view";
import { AgentMark } from "../../../../_lib/object/provenance-chips";
import { AccessLevelMark, LevelBars } from "../../../../_lib/access/level-mark";
import { usePersonalAgentIds } from "../../../../_lib/access/personal-agents";
import { VerdictMark } from "../../../components/verdict-mark";
import { SegmentedLevelControl } from "../../../../_lib/access/level-control";
import { ROLES_CATALOGS } from "../../../../_lib/access/roles-copy";
import { holderHref } from "../../../components/access-grid/who-can-model";
import {
  builtInRoles,
  isBuiltInRole,
  type RoleHolderLike,
  roleLevels,
  roleLine,
  roleName,
  roleChangesAnything,
  roleNever,
  roleWhere,
} from "../../../../_lib/access/roles";
import { ConfirmModal } from "../../../components/confirm-modal";
import {
  PageHeader,
  PageShell,
  PageSkeleton,
} from "../../../components/page-header";
import { ResourceRowError } from "../../../components/resource-row";
import {
  useReapplyRole,
  useUpdateRole,
} from "../../../../_lib/presence/use-sensitive-actions";
import { PERMISSIONS_CATALOGS } from "../../_lib/copy";
import { TeamRolePage } from "../../_lib/team-role-page";
import { roleWidens } from "../../_lib/role-widens";
import { useCreateRole } from "../../_lib/use-create-role";
import { useRolesData } from "../../_lib/use-roles";
import { SectionTitle } from "../../../components/section-title";

/** Holders listed before "Show all N" (lists are capped). */
const HOLDERS_SHOWN = 5;

export default function RolePage() {
  const t = useT(PERMISSIONS_CATALOGS);
  const params = useParams<{ id: string }>();
  const id = decodeURIComponent(params.id ?? "");
  const data = useRolesData({ people: false });
  const preset = builtInRoles().find((r) => r.id === id) ?? null;
  // A role for people has its own page: kinds, acts, who follows it.
  const team = data.team.find((r) => r.id === id) ?? null;
  const role: GrantRole | null =
    preset ?? data.custom.find((r) => r.id === id) ?? null;

  if (team)
    return (
      <TeamRolePage
        key={team.id}
        entry={team}
        canManage={data.canManage}
        allNames={[...data.roles, ...data.team].map((r) => r.name)}
      />
    );
  if (!role) {
    if (data.stored.isLoading)
      return (
        <PageShell>
          <PageSkeleton rows={7} />
        </PageShell>
      );
    if (data.stored.isError)
      return (
        <PageShell>
          <BackToRoles />
          <ResourceRowError
            message={t("role.failed")}
            onRetry={() => void data.stored.refetch()}
          />
        </PageShell>
      );
    return (
      <PageShell>
        <BackToRoles />
        <PageHeader
          title={t("role.notFound.title")}
          description={t("role.notFound.body")}
        />
      </PageShell>
    );
  }
  return <RoleBody key={role.id} role={role} data={data} />;
}

/** A phone's way back; on a desktop the sidebar names Roles. */
function BackToRoles() {
  const t = useT(PERMISSIONS_CATALOGS);
  return (
    <Link
      href={navHref("permRoles")}
      className="mb-5 flex w-fit items-center gap-1.5 md:hidden type-meta text-foreground/65 transition-colors hover:text-foreground"
    >
      <ArrowLeft className="h-3.5 w-3.5" />
      {t("roles.title")}
    </Link>
  );
}

function RoleBody({
  role,
  data,
}: {
  role: GrantRole;
  data: ReturnType<typeof useRolesData>;
}) {
  const t = useT(PERMISSIONS_CATALOGS);
  const tr = useT(ROLES_CATALOGS);
  const ta = useT(ACCESS_CATALOGS);
  const locale = useConsoleLocale();
  const router = useRouter();
  const utils = trpc.useUtils();
  const words = useMemo(
    () => ({
      area: (id: AccessAreaId) => areaWord(ta, id),
      and: (items: string[]) => andList(ta, items),
    }),
    [ta]
  );
  const fixed = isBuiltInRole(role);
  // Only a pod admin edits a custom role and makes new ones (`canManage`);
  // anyone else reads it as they read a built-in role.
  const editable = !fixed && data.canManage;
  const madeBy = fixed ? null : (data.meta.get(role.id)?.madeBy ?? null);
  const levels = roleLevels(role);
  const where = useRoleWhere(role);
  const changes = roleChangesAnything(levels);
  const never = roleNever(tr, levels, words);
  const duplicate = useCreateRole(data.roles);

  // A custom role edits in place; each change saves the whole role (the
  // update door takes it whole), keeping what this page does not edit.
  const [name, setName] = useState(role.name);
  const [description, setDescription] = useState(role.description);
  useEffect(() => setName(role.name), [role.name]);
  useEffect(() => setDescription(role.description), [role.description]);
  const entry = data.holders.get(role.id);
  const holders = entry?.holders ?? [];
  // The agents an edit can follow: those that hold the role exactly.
  const following = holders.filter(
    (h) => h.kind === "agent" && h.state === "holds"
  ).length;
  const [alsoAgents, setAlsoAgents] = useState(true);
  // Read at save time: the level control can call an earlier `save`, which
  // would still see the box as it was when that render ran.
  const alsoAgentsNow = useRef(true);
  const chooseAlsoAgents = (on: boolean) => {
    alsoAgentsNow.current = on;
    setAlsoAgents(on);
  };
  const reapply = useReapplyRole();
  const [saved, setSaved] = useState(false);
  // A change that would give the holding agents more, not yet saved.
  const [pending, setPending] = useState<string[] | null>(null);
  const shownLevels = pending ? areaLevelsOfPermissions(pending) : levels;
  // What the agents still hold when giving them the edit did not go through.
  const [behind, setBehind] = useState<GrantRole["grant"] | null>(null);
  const giveToAgents = async (previous: GrantRole["grant"]) => {
    setBehind(null);
    // Read through the one parse (a stored empty list is no place: none).
    let previousSpaces: readonly string[] = [];
    try {
      previousSpaces = placeSpaceIds(parsePlace(previous, "key"));
    } catch {
      previousSpaces = [];
    }
    try {
      const out = await reapply.mutateAsync({
        id: role.id,
        previous: {
          permissions: [...previous.permissions],
          ...(previousSpaces.length
            ? { workspaceIds: [...previousSpaces] }
            : {}),
          ...(previous.projectIds?.length
            ? { projectIds: [...previous.projectIds] }
            : {}),
          ...(previous.entityIds?.length
            ? { entityIds: [...previous.entityIds] }
            : {}),
        },
      });
      const said = [
        out.updated > 0 ? t("role.reapplied", { n: out.updated }) : null,
        out.proposed > 0
          ? t("role.reapply.proposed", { n: out.proposed })
          : null,
      ].filter((line): line is string => line !== null);
      if (said.length > 0)
        addToast({ title: said.join(" · "), color: "default" });
      if (out.failed.length > 0)
        addToast({
          title: t("role.reapply.notUpdated", {
            names: andList(
              ta,
              out.failed.map((a) => a.name ?? "")
            ),
          }),
          color: "warning",
        });
    } catch (e) {
      if (
        redirectToLoginIfUnauthorized(
          e as Parameters<typeof redirectToLoginIfUnauthorized>[0]
        )
      )
        return;
      setBehind(previous);
      addToast({
        title: t("role.reapply.failed"),
        description: readableError((e as Error).message),
        color: "danger",
      });
    } finally {
      void utils.grantRoles.holders.invalidate();
      void utils.access.invalidate();
    }
  };
  const afterSaved = () => {
    setSaved(true);
    void utils.grantRoles.list.invalidate();
    void utils.grantRoles.holders.invalidate();
  };
  const update = useUpdateRole({
    onSuccess: afterSaved,
    onError: (e) => {
      if (redirectToLoginIfUnauthorized(e)) return;
      addToast({
        title: t("role.saveFailed"),
        description: readableError(e.message),
        color: "danger",
      });
      setName(role.name);
      setDescription(role.description);
    },
  });
  const save = (next: {
    name?: string;
    description?: string;
    permissions?: string[];
  }) => {
    const permissions = next.permissions ?? [...role.grant.permissions];
    if (permissions.length === 0) {
      addToast({ title: t("role.atLeastOne"), color: "warning" });
      return;
    }
    const input = toGrantRoleInput(
      (next.name ?? name).trim() || role.name,
      next.description ?? description,
      { ...role.grant, permissions }
    );
    // A new name or line changes what nobody holds.
    const previous = role.grant;
    const follow = !!next.permissions && alsoAgentsNow.current && following > 0;
    setSaved(false);
    update.mutate(
      {
        id: role.id,
        ...input,
        ...(role.uses ? { uses: [...role.uses] } : {}),
      },
      // A call's own handlers replace the page's: keep what saving does too.
      follow
        ? {
            onSuccess: () => {
              afterSaved();
              void giveToAgents(previous);
            },
          }
        : undefined
    );
  };

  const chooseLevel = (area: AccessAreaId, level: AreaLevel) => {
    const next = setAreaLevel(pending ?? role.grant.permissions, area, level);
    setSaved(false);
    const reachesAgents = alsoAgentsNow.current && following > 0;
    if (reachesAgents && roleWidens(role.grant.permissions, next)) {
      setPending(next);
      return;
    }
    setPending(null);
    save({ permissions: next });
  };

  const [deleting, setDeleting] = useState(false);
  const archive = trpc.grantRoles.archive.useMutation({
    onSuccess: () => {
      addToast({ title: t("role.archived"), color: "default" });
      void utils.grantRoles.list.invalidate();
      router.push(navHref("permRoles"));
    },
    onError: (e) => {
      if (redirectToLoginIfUnauthorized(e)) return;
      setDeleting(false);
      addToast({
        title: t("role.saveFailed"),
        description: readableError(e.message),
        color: "danger",
      });
    },
  });

  const levelWords = Object.fromEntries(
    AREA_LEVELS.map((l) => [l, areaLevelLabel(l, locale)])
  ) as Record<AreaLevel, string>;
  const shownName = roleName(tr, role);

  return (
    <PageShell>
      <BackToRoles />
      {!editable ? (
        <PageHeader
          title={shownName}
          description={
            <>
              {roleLine(tr, role, words)}
              {!fixed ? <RoleMeta where={where.chip} madeBy={madeBy} /> : null}
            </>
          }
          actions={
            data.canManage ? (
              <Button
                size="md"
                color="primary"
                radius="md"
                isLoading={duplicate.isPending}
                onPress={() => duplicate.run(role)}
              >
                {t("role.duplicate")}
              </Button>
            ) : undefined
          }
        />
      ) : (
        <header className="mb-6 flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <Input
              aria-label={t("role.name")}
              value={name}
              onValueChange={setName}
              onKeyDown={saveOnEnter}
              onBlur={() => {
                if (name.trim() && name.trim() !== role.name) save({ name });
                else setName(role.name);
              }}
              variant="underlined"
              classNames={{
                input:
                  "font-heading type-title font-medium tracking-tight text-foreground",
              }}
            />
            <Input
              aria-label={t("role.description")}
              placeholder={t("role.description.placeholder")}
              value={description}
              onValueChange={setDescription}
              onKeyDown={saveOnEnter}
              onBlur={() => {
                if (description.trim() !== role.description.trim())
                  save({ description });
              }}
              variant="underlined"
              size="sm"
              classNames={{ input: "type-caption text-foreground/70" }}
            />
            <RoleMeta where={where.chip} madeBy={madeBy} />
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Button
              size="sm"
              variant="flat"
              radius="md"
              isLoading={duplicate.isPending}
              onPress={() => duplicate.run(role)}
            >
              {t("role.duplicate")}
            </Button>
            <Button
              size="sm"
              variant="light"
              radius="md"
              color="danger"
              onPress={() => setDeleting(true)}
            >
              {t("role.archive")}
            </Button>
          </div>
        </header>
      )}

      <section
        aria-label={t("role.allows")}
        className="mb-8 flex flex-col gap-3"
      >
        <div className="flex items-center justify-between gap-3">
          <SectionTitle as="h2" title={t("role.allows")} />
          <span
            role="status"
            className="flex items-center gap-1 type-meta text-foreground/65"
          >
            {saved ? (
              <>
                <Check aria-hidden className="h-3.5 w-3.5" />
                {t("role.saved")}
              </>
            ) : null}
          </span>
        </div>
        <div className="flex flex-col divide-y divide-foreground/[0.06] rounded-2xl bg-foreground/[0.04] ring-1 ring-inset ring-foreground/10">
          {ACCESS_AREAS.map((a) => (
            <div
              key={a.id}
              className="flex min-h-12 flex-wrap items-center gap-3 px-4 py-2"
            >
              <span className="min-w-[9rem] flex-1 type-caption text-foreground">
                {areaWord(ta, a.id)}
              </span>
              {!editable ? (
                <AccessLevelMark level={levels[a.id]} locale={locale} />
              ) : (
                <SegmentedLevelControl
                  label={t("role.levelAria", {
                    area: areaWord(ta, a.id),
                    role: shownName,
                  })}
                  levels={AREA_LEVELS}
                  level={shownLevels[a.id]}
                  words={levelWords}
                  quiet="none"
                  mark={(l) => <LevelBars level={l} inherit />}
                  isDisabled={update.isPending || reapply.isPending}
                  onChange={(l) => chooseLevel(a.id, l)}
                />
              )}
            </div>
          ))}
        </div>
        {editable && following > 0 ? (
          <Checkbox
            size="sm"
            isSelected={alsoAgents}
            onValueChange={chooseAlsoAgents}
            isDisabled={update.isPending || reapply.isPending}
          >
            {t("role.reapply", { n: following })}
          </Checkbox>
        ) : null}
        {editable && pending ? (
          <div className="flex flex-wrap items-center gap-2">
            <span role="alert" className="flex-1 type-meta text-warning">
              {alsoAgents && following > 0
                ? t("role.widens", { n: following })
                : null}
            </span>
            <Button
              size="sm"
              variant="light"
              radius="md"
              onPress={() => setPending(null)}
            >
              {t("role.cancel")}
            </Button>
            <Button
              size="sm"
              variant="flat"
              radius="md"
              onPress={() => {
                setPending(null);
                save({ permissions: pending });
              }}
            >
              {t("role.widens.apply")}
            </Button>
          </div>
        ) : null}
        {editable && behind ? (
          <ResourceRowError
            message={t("role.reapply.failed")}
            onRetry={() => void giveToAgents(behind)}
          />
        ) : null}
        <div className="flex flex-col divide-y divide-foreground/[0.06] rounded-2xl ring-1 ring-inset ring-foreground/10">
          {/* A role that changes nothing has no writes to ask about. */}
          {changes ? (
            <BoundLine
              text={t("role.exceptions")}
              // The verdict as the shared chip, never a sentence: a role's
              // writes ask first unless an exception says otherwise.
              chip={<VerdictMark mode="ask" />}
              door={t("role.exceptions.door")}
              href={navHref("approvals")}
            />
          ) : null}
          <BoundLine
            text={t("role.personalities")}
            door={t("role.personalities.door")}
            // Know-how is the personalities' home (their own page lands
            // with lane W5a; its section page lists them).
            href={navSection("knowhow").href}
            lock
          />
        </div>
      </section>

      {!fixed ? (
        // Where a custom role applies, so one limited to a space never
        // reads as the whole pod (preview `pm-role-new`'s Where).
        <section
          aria-label={tr("role.where")}
          className="mb-8 flex flex-col gap-3"
        >
          <SectionTitle as="h2" title={tr("role.where")} />
          <div className="flex min-h-11 items-center gap-3 rounded-2xl bg-foreground/[0.04] px-4 py-2.5 type-caption ring-1 ring-inset ring-foreground/10">
            <span className="min-w-[9rem] text-foreground/65">
              {tr("role.where.spaces")}
            </span>
            <span className="flex-1 text-foreground">{where.words}</span>
          </div>
        </section>
      ) : null}

      {never.length > 0 ? (
        <section
          aria-label={t("role.never")}
          className="mb-8 flex flex-col gap-3"
        >
          <SectionTitle as="h2" title={t("role.never")} />
          <ul className="flex flex-wrap gap-2">
            {never.map((n) => (
              <li
                key={n}
                className="inline-flex items-center gap-1.5 rounded-md bg-foreground/[0.05] px-2 py-1 type-meta text-foreground/80"
              >
                <X aria-hidden className="h-3 w-3 text-foreground/50" />
                {n}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section
        aria-label={t("role.holders")}
        className="mb-8 flex flex-col gap-3"
      >
        <SectionTitle
          as="h2"
          title={t("role.holders")}
          count={data.held.isSuccess ? holders.length : null}
        />
        {entry?.match === "value" && holders.length > 0 ? (
          // Held by value: a built-in role leaves no trace, so these are the
          // holders whose access matches it. One quiet line says how.
          <p className="-mt-1 type-meta text-foreground/55">
            {fixed
              ? tr("role.holders.byAccess")
              : tr("role.holders.sameAccess", { role: shownName })}
          </p>
        ) : null}
        {data.held.isLoading ? (
          <PageSkeleton rows={2} />
        ) : data.held.isError ? (
          <ResourceRowError
            message={t("home.holdersFailed")}
            onRetry={() => void data.held.refetch()}
          />
        ) : holders.length === 0 ? (
          // INVITE: a role is given from an agent's page.
          <div className="flex flex-wrap items-center gap-3 rounded-2xl bg-foreground/[0.04] px-4 py-3 ring-1 ring-inset ring-foreground/10">
            <span className="flex-1 type-meta text-foreground/70">
              {t("role.holders.empty")}
            </span>
            <Button
              as={Link}
              href={navHref("agents")}
              size="sm"
              variant="flat"
              radius="md"
            >
              {t("role.holders.toAgents")}
            </Button>
          </div>
        ) : (
          <HolderList holders={holders} />
        )}
      </section>

      <ConfirmModal
        isOpen={deleting}
        onClose={() => setDeleting(false)}
        onConfirm={() => archive.mutate({ id: role.id })}
        title={t("role.archive.title", { name: shownName })}
        consequence={t("role.archive.body")}
        confirmLabel={t("role.archive.confirm")}
        isPending={archive.isPending}
      />
    </PageShell>
  );
}

/**
 * Where a role applies: "Everywhere", or its spaces by name ("Brand"), and
 * the header's chip only when it is limited ("Brand only": mark the
 * exception). A space whose name cannot be read is counted, never an id.
 */
function useRoleWhere(role: GrantRole) {
  const tr = useT(ROLES_CATALOGS);
  const ta = useT(ACCESS_CATALOGS);
  const spaces = trpc.workspaces.adminListAll.useQuery(undefined, {
    staleTime: 60_000,
    retry: false,
    enabled: !isBuiltInRole(role),
  });
  return roleWhere(
    tr,
    (items) => andList(ta, items),
    role.grant,
    (id) => spaces.data?.find((s) => s.id === id)?.name
  );
}

/**
 * A custom role's one mark, the same as its card's ("Custom"), then where
 * it is limited to as a chip, and who made it as a quiet second line.
 */
function RoleMeta({
  where,
  madeBy,
}: {
  where: string | null;
  madeBy: string | null;
}) {
  const tr = useT(ROLES_CATALOGS);
  return (
    <span className="flex flex-col gap-0.5">
      <span className="flex flex-wrap items-center gap-2 type-meta text-foreground/55">
        {tr("role.origin.custom")}
        {where ? (
          <span className="inline-flex items-center gap-1 rounded-md bg-foreground/[0.06] px-1.5 py-0.5 type-meta text-foreground/75 ring-1 ring-inset ring-foreground/10">
            <LayoutGrid aria-hidden className="h-3 w-3" />
            {where}
          </span>
        ) : null}
      </span>
      {madeBy ? (
        <span className="type-meta text-foreground/45">
          {tr("role.madeBy", { name: madeBy })}
        </span>
      ) : null}
    </span>
  );
}

function BoundLine({
  text,
  chip,
  door,
  href,
  lock = false,
}: {
  text: string;
  /** The verdict chip after the words (Writes [Asks first]). */
  chip?: ReactNode;
  door: string;
  href: string;
  lock?: boolean;
}) {
  return (
    <Link
      href={href}
      className="flex min-h-11 items-center gap-3 px-4 py-2.5 type-meta transition-colors hover:bg-foreground/[0.03]"
    >
      {lock ? (
        <Lock aria-hidden className="h-3.5 w-3.5 shrink-0 text-foreground/55" />
      ) : null}
      {chip ? (
        <span className="flex flex-1 items-center gap-2 text-foreground/80">
          {text}
          {chip}
        </span>
      ) : (
        <span className="flex-1 text-foreground/80">{text}</span>
      )}
      <span className="text-foreground/55">{door}</span>
      <ChevronRight aria-hidden className="h-4 w-4 text-foreground/40" />
    </Link>
  );
}

/**
 * Each holder, a door to its own page, led by its mark (the AI tile for a
 * person's Synap AI). A computer, an app or a key says what it is; an agent
 * is the default holder and says nothing (polish rule 1: mark the
 * exception). A key is a real object with its own page (Safety › Keys), so
 * it is named and opens there.
 */
function HolderList({ holders }: { holders: readonly RoleHolderLike[] }) {
  const t = useT(PERMISSIONS_CATALOGS);
  const tr = useT(ROLES_CATALOGS);
  const personal = usePersonalAgentIds();
  const [all, setAll] = useState(false);
  const shown = all ? holders : holders.slice(0, HOLDERS_SHOWN);
  return (
    <div className="flex flex-col divide-y divide-foreground/[0.06] rounded-2xl bg-foreground/[0.04] ring-1 ring-inset ring-foreground/10">
      {shown.map((h) => {
        const href = holderHref(h);
        const body = (
          <>
            <AgentMark
              name={h.name ?? ""}
              size="sm"
              ai={h.kind === "agent" && personal.has(h.id)}
            />
            <span className="flex-1 truncate">{h.name}</span>
            {h.kind !== "agent" ? (
              <span className="type-meta text-foreground/55">
                {tr(`role.holderKind.${h.kind}`)}
              </span>
            ) : null}
          </>
        );
        return href ? (
          <Link
            key={`${h.kind}:${h.id}`}
            href={href}
            className="flex min-h-11 items-center gap-3 px-4 py-2.5 type-caption text-foreground transition-colors hover:bg-foreground/[0.03]"
          >
            {body}
            <ChevronRight aria-hidden className="h-4 w-4 text-foreground/40" />
          </Link>
        ) : (
          <div
            key={`${h.kind}:${h.id}`}
            className="flex min-h-11 items-center gap-3 px-4 py-2.5 type-caption text-foreground"
          >
            {body}
          </div>
        );
      })}
      {!all && holders.length > HOLDERS_SHOWN ? (
        <div className="px-2 py-1.5">
          <Button
            size="sm"
            variant="light"
            radius="md"
            onPress={() => setAll(true)}
          >
            {t("role.holders.showAll", { n: holders.length })}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/** Leaving the field saves it: Enter leaves it. */
function saveOnEnter(e: { key: string; currentTarget: unknown }) {
  if (e.key === "Enter") (e.currentTarget as HTMLElement).blur();
}
