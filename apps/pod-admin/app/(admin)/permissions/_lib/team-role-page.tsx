"use client";

/**
 * A role FOR PEOPLE's page (team roles, 29 Dec 2026; design: pod document
 * 0c7c93e2). One object, one job: this page renders ONE role so its maker can
 * say what a person who holds it sees, creates, changes and deletes.
 *
 *   header    its name and line (a custom role edits in place; a default row
 *             keeps both; its permissions edit on every default row but Owner), the one line on who follows an edit (people live,
 *             keys keep their copy), Delete for a custom role, one rung away
 *             in a ⋯ menu
 *   Kinds     kinds × See · Create · Change · Delete, each cell one permission
 *             of the grant grammar (`role-kinds.ts`); a cell a wider line holds
 *             is drawn on and locked, never a control that does nothing. At
 *             rest only the kinds the role touches; "All kinds" is one rung
 *             away
 *   Acts      what the role answers for each act of `ANSWERED_ROLE_ACTS`
 *             (`setActs`), behind one rung with a one-line summary; only the
 *             answers the act takes and the role's base can carry; the Owner
 *             row is never limited
 *   Holders   the seats that point to a custom role (`teamRoleHolders`), each
 *             a door to the person; a default row lists none (its seats point
 *             to no role)
 *
 * The pod refuses a role wider than the editor's own, in words (`update`);
 * the refusal is shown, never swallowed. A failed read is said, never drawn
 * as an empty grid.
 */

import {
  addToast,
  Button,
  Checkbox,
  Dropdown,
  DropdownItem,
  DropdownMenu,
  DropdownTrigger,
  Input,
  Select,
  SelectItem,
} from "@heroui/react";
import {
  ArrowLeft,
  Check,
  ChevronDown,
  Lock,
  MoreHorizontal,
  Minus,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "@synap-core/api-types";
import {
  ANSWERED_ROLE_ACTS,
  ROLE_ANSWERS,
  answerWithin,
  covers,
  effectivePermissionsOn,
  GRANT_SUBJECT_CATALOG,
  grantSubjectNoun,
  isTeamRoleSystemKey,
  namesSubject,
  systemRolePermissions,
  isNoAskRoleAct,
  maxRoleAnswer,
  roleAnswer,
  teamRoleBase,
  type AnsweredRoleAct,
  type MemberRole,
  type RoleAnswer,
  type TeamRoleActs,
  HIDDEN_FIELDS,
} from "@synap-core/types/grants";
import {
  nounInSentence,
  resolveAccessLevelLabel,
  resolveObjectNoun,
  resolveObjectNounPlural,
  resolveActionLabel,
  resolveActionRunModeLabel,
} from "@synap-core/types/vocabulary";
import { consolePath } from "@synap-core/types/console";
import { navHref, personHref } from "../../../../lib/console-nav";
import { MD_UP, useMediaQuery } from "../../../../lib/use-media-query";
import { readableError } from "../../../../lib/format";
import { redirectToLoginIfUnauthorized } from "../../../../lib/auth-redirect";
import { useConsoleLocale, useT } from "../../../../lib/i18n/locale-provider";
import { trpc } from "../../../../lib/trpc";
import {
  KIND_ACTIONS,
  kindCell,
  setKindCell,
  type KindAction,
} from "../../../_lib/access/role-kinds";
import { ROLES_CATALOGS } from "../../../_lib/access/roles-copy";
import { podRoleName } from "../../../_lib/access/roles";
import { ConfirmModal } from "../../components/confirm-modal";
import { PageHeader, PageShell } from "../../components/page-header";
import {
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../components/resource-row";
import { SectionTitle } from "../../components/section-title";
import { HiddenFieldsSection } from "./hidden-fields-section";
import { PERMISSIONS_CATALOGS } from "./copy";
import { teamRoleWidens } from "./role-widens";
import { useUpdateRole } from "../../../_lib/presence/use-sensitive-actions";
import type { useRolesData } from "./use-roles";

/** Kinds drawn before "Show all N kinds" (lists are capped). */
const KINDS_SHOWN = 8;
/** Areas a role does not limit, named before "+N". */
const AREAS_SHOWN = 3;
/** Holders drawn before "Show all N". */
const HOLDERS_SHOWN = 5;

/** Do these permissions let their holder see every kind of record? */
const seesEveryKind = (permissions: readonly string[]) =>
  !namesSubject(permissions, "entity") ||
  permissions.some((p) => covers(p, "entity.*.read"));

type TeamEntry = ReturnType<typeof useRolesData>["team"][number];

/** A run mode word for each answer a role gives. */
const MODE_OF_ANSWER: Record<RoleAnswer, "never" | "ask" | "auto"> = {
  never: "never",
  asks_first: "ask",
  goes_ahead: "auto",
};

export function TeamRolePage({
  entry,
  canManage,
  allNames,
}: {
  entry: TeamEntry;
  canManage: boolean;
  /** Every role's name: a rename never meets one that exists. */
  allNames: readonly string[];
}) {
  const t = useT(PERMISSIONS_CATALOGS);
  const tr = useT(ROLES_CATALOGS);
  const locale = useConsoleLocale();
  const router = useRouter();
  const utils = trpc.useUtils();
  const role = entry.row;
  const systemKey = role.systemKey;
  const system = systemKey !== null;
  const base = (role.base ?? "viewer") as MemberRole;
  const shownName = system ? podRoleName(tr, systemKey, locale) : role.name;
  // A default row keeps its name; a custom one edits its name too. What a
  // row allows is editable on every row but Owner's (a pod admin, as themself).
  const editable = canManage && !system;
  const mayEditKinds = canManage && systemKey !== "owner";

  const profiles = trpc.profiles.list.useQuery(undefined, {
    staleTime: 60_000,
  });
  useEffect(() => {
    if (profiles.error) redirectToLoginIfUnauthorized(profiles.error);
  }, [profiles.error]);
  const kinds = useMemo(
    () =>
      (profiles.data?.profiles ?? [])
        .filter((p) => p.profileKind !== "role")
        .map((p) => ({
          slug: p.slug,
          name: p.displayName || resolveObjectNoun(p.slug, locale),
        })),
    [profiles.data, locale]
  );

  const wide = useMediaQuery(MD_UP);
  // Who holds a custom role (a default row's seats point to none).
  const held = trpc.grantRoles.teamRoleHolders.useQuery(
    { roleId: role.id },
    { staleTime: 30_000, enabled: !system }
  );
  useEffect(() => {
    if (held.error) redirectToLoginIfUnauthorized(held.error);
  }, [held.error]);
  const holdsAny = (held.data?.length ?? 0) > 0;
  const [name, setName] = useState(role.name);
  const [description, setDescription] = useState(role.description ?? "");
  useEffect(() => setName(role.name), [role.name]);
  useEffect(() => setDescription(role.description ?? ""), [role.description]);

  // A rename to a name that exists keeps what was typed and says so.
  const typed = name.trim();
  const nameTaken = typed !== role.name && allNames.includes(typed);

  const failed = (
    e: Parameters<typeof redirectToLoginIfUnauthorized>[0] & {
      message?: string;
    },
    sent?: readonly string[],
    sentAnswers?: TeamRoleActs
  ) => {
    if (redirectToLoginIfUnauthorized(e)) return;
    setFailedSave(true);
    addToast({
      title: tr("team.saveFailed"),
      description: readableError(e?.message),
      color: "danger",
    });
    setName(role.name);
    setDescription(role.description ?? "");
    // What was sent did not land: the list's own permissions stand, unless a
    // newer save has gone out since (it carries the newer list).
    if (!sent || sent === latestSent.current) setSentPermissions(null);
    if (!sentAnswers || sentAnswers === latestActs.current) setSentActs(null);
  };
  // A change that gives MORE waits here until an explicit Save; any other
  // applies at once and says "Saved" in place.
  const [pending, setPending] = useState<{
    permissions?: string[];
    acts?: TeamRoleActs;
  } | null>(null);
  const [savedOnce, setSavedOnce] = useState(false);
  const [failedSave, setFailedSave] = useState(false);
  const latestSent = useRef<readonly string[] | null>(null);
  // The answers last sent, held the same way: a second change before the
  // list reloads builds on them, and a widening is judged against them.
  const [sentActs, setSentActs] = useState<TeamRoleActs | null>(null);
  const latestActs = useRef<TeamRoleActs | null>(null);
  // The permissions last sent, held until the list shows them: a second edit
  // in between builds on them, never on the list's older copy.
  const [sentPermissions, setSentPermissions] = useState<string[] | null>(null);
  const stored = () => {
    void utils.grantRoles.list.invalidate();
    setSavedOnce(true);
  };
  const update = useUpdateRole({
    onSuccess: stored,
    onError: (e, vars) => failed(e, vars?.grant?.permissions),
  });
  const setActs = trpc.grantRoles.setActs.useMutation({
    onSuccess: stored,
    onError: (e, vars) => failed(e, undefined, vars?.acts),
  });
  const archive = trpc.grantRoles.archive.useMutation({
    onSuccess: () => {
      addToast({ title: tr("team.deleted"), color: "default" });
      void utils.grantRoles.list.invalidate();
      router.push(navHref("permRoles"));
    },
    onError: (e) => {
      setDeleting(false);
      failed(e);
    },
  });
  const [deleting, setDeleting] = useState(false);

  const listed = entry.grant.permissions;
  // A new list is the pod's own answer: it replaces what was held.
  useEffect(() => setSentPermissions(null), [listed]);
  const permissions = sentPermissions ?? listed;
  const shownPermissions = pending?.permissions ?? permissions;
  // A new role row is the pod's own answer: it replaces what was held.
  useEffect(() => setSentActs(null), [role.acts]);
  const actsNow = sentActs ?? (role.acts as TeamRoleActs);
  const shownActs = pending?.acts ?? actsNow;
  const sendActs = (acts: TeamRoleActs) => {
    setSentActs(acts);
    latestActs.current = acts;
    setActs.mutate({ id: role.id, acts });
  };
  // "Saved" shows only while neither of the two writes has failed.
  const saved = savedOnce && !failedSave;
  // What the grid draws. A role that names no record limits none: every kind is
  // seen and the rest follows its base, as the pod answers it.
  const unlimited = !namesSubject(shownPermissions, "entity");
  const gridPermissions = unlimited
    ? [
        ...shownPermissions,
        ...effectivePermissionsOn(
          {
            permissions: shownPermissions,
            base: systemKey ? base : teamRoleBase(shownPermissions),
          },
          "entity"
        ),
      ]
    : shownPermissions;
  const opensRecords =
    !!pending?.permissions &&
    !seesEveryKind(permissions) &&
    seesEveryKind(pending.permissions);
  const edit = (next: { permissions?: string[]; acts?: TeamRoleActs }) => {
    setSavedOnce(false);
    setFailedSave(false);
    const nextPermissions = next.permissions ?? permissions;
    const widens = teamRoleWidens(
      { permissions, base, acts: actsNow, systemKey },
      {
        permissions: nextPermissions,
        // A default role keeps its base; any other sits where its permissions do.
        base: systemKey ? base : teamRoleBase(nextPermissions),
        acts: next.acts ?? actsNow,
        systemKey,
      }
    );
    if (widens || pending) {
      setPending({ ...pending, ...next });
      return;
    }
    if (next.permissions) save({ permissions: next.permissions });
    if (next.acts) sendActs(next.acts);
  };
  const applyPending = () => {
    const held = pending;
    setPending(null);
    if (!held) return;
    if (held.permissions) save({ permissions: held.permissions });
    if (held.acts) sendActs(held.acts);
  };
  const save = (next: {
    name?: string;
    description?: string;
    permissions?: string[];
  }) => {
    const perms = next.permissions ?? [...permissions];
    if (perms.length === 0) {
      addToast({ title: t("role.atLeastOne"), color: "warning" });
      return;
    }
    setFailedSave(false);
    setSentPermissions(perms);
    latestSent.current = perms;
    update.mutate({
      id: role.id,
      name: (next.name ?? name).trim() || role.name,
      description: next.description ?? description,
      grant: { permissions: perms },
    });
  };

  return (
    <PageShell>
      {/* No "← Back" on a desktop: the top bar names the place. */}
      {wide ? null : (
        <Link
          href={navHref("permRoles")}
          className="mb-5 flex w-fit items-center gap-1.5 type-meta text-foreground/65 transition-colors hover:text-foreground"
        >
          <ArrowLeft aria-hidden className="h-3.5 w-3.5" />
          {t("roles.title")}
        </Link>
      )}
      {editable ? (
        <header className="mb-6 flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <Input
              aria-label={t("role.name")}
              value={name}
              onValueChange={setName}
              isInvalid={nameTaken}
              errorMessage={
                nameTaken ? tr("team.nameTaken", { name: typed }) : undefined
              }
              onBlur={() => {
                if (nameTaken) return;
                if (typed && typed !== role.name) save({ name });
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
              onBlur={() => {
                if (description.trim() !== (role.description ?? "").trim())
                  save({ description });
              }}
              variant="underlined"
              size="sm"
              classNames={{ input: "type-caption text-foreground/70" }}
            />
            <span className="type-meta text-foreground/55">
              {tr("team.live")}
            </span>
          </div>
          {/* Delete is one rung away: it stays off, with its reason, while
              people hold the role. */}
          <Dropdown placement="bottom-end">
            <DropdownTrigger>
              <Button
                isIconOnly
                size="sm"
                variant="light"
                radius="md"
                aria-label={tr("team.more")}
              >
                <MoreHorizontal aria-hidden className="h-4 w-4" />
              </Button>
            </DropdownTrigger>
            <DropdownMenu
              aria-label={tr("team.more")}
              disabledKeys={holdsAny ? ["delete"] : []}
              onAction={(key) => {
                if (key === "delete") setDeleting(true);
              }}
            >
              <DropdownItem
                key="delete"
                color="danger"
                className="text-danger"
                description={holdsAny ? tr("team.delete.held") : undefined}
              >
                {tr("team.delete")}
              </DropdownItem>
            </DropdownMenu>
          </Dropdown>
        </header>
      ) : (
        <PageHeader
          title={shownName}
          description={
            <>
              {role.description?.trim() || tr("team.default.line")}
              <span className="mt-1 block type-meta text-foreground/55">
                {tr("team.live")}
              </span>
            </>
          }
        />
      )}

      {pending ? (
        <div
          role="alert"
          className="mb-6 flex flex-wrap items-center gap-3 rounded-2xl bg-warning/10 px-4 py-3 ring-1 ring-inset ring-warning/30"
        >
          <span className="min-w-0 flex-1 type-caption text-foreground">
            {opensRecords
              ? tr("team.widen.records")
              : tr("team.widen.warning", { name: shownName })}
          </span>
          <Button
            size="sm"
            radius="md"
            variant="light"
            onPress={() => setPending(null)}
          >
            {tr("team.widen.cancel")}
          </Button>
          <Button
            size="sm"
            radius="md"
            color="primary"
            isLoading={update.isPending || setActs.isPending}
            onPress={applyPending}
          >
            {tr("team.widen.save")}
          </Button>
        </div>
      ) : saved ? (
        <p role="status" className="mb-6 type-meta text-foreground/65">
          {tr("team.saved")}
        </p>
      ) : null}

      <section
        aria-label={tr("team.kinds.title")}
        className="mb-8 flex flex-col gap-3"
      >
        <SectionTitle as="h2" title={tr("team.kinds.title")} />
        {systemKey === "owner" ? (
          <p className="type-meta text-foreground/65">
            {tr("team.kinds.ownerFixed")}
          </p>
        ) : null}
        {profiles.isLoading ? (
          <ResourceRowSkeleton count={4} />
        ) : profiles.isError ? (
          <ResourceRowError
            message={tr("team.kinds.failed")}
            onRetry={() => void profiles.refetch()}
          />
        ) : kinds.length === 0 ? (
          <p className="type-meta text-foreground/65">
            {tr("team.kinds.none")}
          </p>
        ) : (
          <KindsGrid
            kinds={kinds}
            permissions={gridPermissions}
            unlimited={unlimited}
            baseline={
              systemKey !== null && isTeamRoleSystemKey(systemKey)
                ? systemRolePermissions(systemKey)
                : undefined
            }
            editable={mayEditKinds}
            isSaving={update.isPending}
            onChange={(slug, action, on) => {
              const next = setKindCell(
                gridPermissions,
                kinds.map((k) => k.slug),
                slug,
                action,
                on
              );
              // A role holds at least one permission. With none left it limits
              // no record, which this line says.
              edit({
                permissions: next.length > 0 ? next : ["entity.*.read"],
              });
            }}
          />
        )}
        {system ? null : <NotLimited permissions={shownPermissions} />}
      </section>

      {HIDDEN_FIELDS.enabled ? (
        <HiddenFieldsSection
          roleId={role.id}
          roleName={shownName}
          cannotSee={role.cannotSee ?? []}
          isOwner={systemKey === "owner"}
          canManage={canManage}
          kinds={kinds}
          kindsLoading={profiles.isLoading}
          kindsFailed={profiles.isError}
          onRetryKinds={() => void profiles.refetch()}
        />
      ) : null}

      <ActsSection
        role={{ base, acts: shownActs, systemKey }}
        roleName={shownName}
        editable={canManage}
        isSaving={setActs.isPending}
        onChange={(act, answer) =>
          edit({ acts: { ...shownActs, [act]: answer } })
        }
      />

      {/* A seat on a default row points to no role, so it is not listed:
          the section is for a custom role only. */}
      {system ? null : <RoleHolders held={held} />}

      <ConfirmModal
        isOpen={deleting}
        onClose={() => setDeleting(false)}
        onConfirm={() => archive.mutate({ id: role.id })}
        title={tr("team.delete.title", { name: shownName })}
        consequence={tr("team.delete.body")}
        confirmLabel={tr("team.delete")}
        isPending={archive.isPending}
      />
    </PageShell>
  );
}

type TeamRoleHolder =
  inferRouterOutputs<AppRouter>["grantRoles"]["teamRoleHolders"][number];

/** Who holds a custom role: the seats that point to it, each a door to the person. */
function RoleHolders({
  held,
}: {
  held: {
    data: TeamRoleHolder[] | undefined;
    isLoading: boolean;
    isError: boolean;
    refetch: () => unknown;
  };
}) {
  const tr = useT(ROLES_CATALOGS);
  const [all, setAll] = useState(false);
  const seats = held.data ?? [];
  const shown = all ? seats : seats.slice(0, HOLDERS_SHOWN);
  const placeOf = (at: (typeof seats)[number]["at"]) => {
    if (at.kind === "pod") return { name: tr("pick.pod"), href: null };
    const name = at.name ?? tr("team.holders.hiddenPlace");
    if (at.kind === "space")
      return {
        name,
        href: at.name
          ? consolePath({ page: "space", id: at.workspaceId })
          : null,
      };
    return {
      name,
      href: at.name
        ? `${navHref("projects")}/${encodeURIComponent(at.projectId)}`
        : null,
    };
  };
  return (
    <section
      aria-label={tr("team.holders.title")}
      className="mb-8 flex flex-col gap-2"
    >
      <SectionTitle as="h2" title={tr("team.holders.title")} />
      {held.isLoading ? (
        <ResourceRowSkeleton count={2} />
      ) : held.isError ? (
        <ResourceRowError
          message={tr("team.holders.failed")}
          onRetry={() => void held.refetch()}
        />
      ) : seats.length === 0 ? (
        // INVITE: a role is given from a person's page.
        <p className="type-meta text-foreground/65">
          {tr("team.holders.none")}{" "}
          <Link
            href={navHref("members")}
            className="text-foreground underline underline-offset-2"
          >
            {tr("team.holders.give")}
          </Link>
        </p>
      ) : (
        <ul className="flex flex-col divide-y divide-foreground/[0.06] rounded-2xl bg-foreground/[0.04] ring-1 ring-inset ring-foreground/10">
          {shown.map((s) => {
            const place = placeOf(s.at);
            return (
              <li
                key={`${s.userId}:${s.at.kind}:${
                  s.at.kind === "space"
                    ? s.at.workspaceId
                    : s.at.kind === "project"
                      ? s.at.projectId
                      : ""
                }`}
                className="flex min-h-11 items-center justify-between gap-3 px-4 py-1.5"
              >
                <Link
                  href={personHref(s.userId)}
                  className="truncate type-caption text-foreground underline-offset-2 hover:underline"
                >
                  {s.userName ?? tr("team.holders.unnamed")}
                </Link>
                {place.href ? (
                  <Link
                    href={place.href}
                    className="truncate type-meta text-foreground/65 underline-offset-2 hover:underline"
                  >
                    {place.name}
                  </Link>
                ) : (
                  <span className="truncate type-meta text-foreground/65">
                    {place.name}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {!all && seats.length > HOLDERS_SHOWN ? (
        <div>
          <Button
            size="sm"
            variant="light"
            radius="md"
            onPress={() => setAll(true)}
          >
            {tr("team.holders.showAll", { n: seats.length })}
          </Button>
        </div>
      ) : null}
    </section>
  );
}

/** One kind per row, four cells; the first rows are the kinds the role touches. */
/** One line: the areas other than records that a role sets no limit on. */
function NotLimited({ permissions }: { permissions: readonly string[] }) {
  const tr = useT(ROLES_CATALOGS);
  const locale = useConsoleLocale();
  const areas = GRANT_SUBJECT_CATALOG.filter(
    (s) => s.subject !== "entity" && !namesSubject(permissions, s.subject)
  ).map((s) =>
    nounInSentence(resolveObjectNounPlural(grantSubjectNoun(s.subject), locale))
  );
  if (areas.length === 0) return null;
  const named = areas.slice(0, AREAS_SHOWN).join(", ");
  const more = areas.length - AREAS_SHOWN;
  return (
    <p className="type-meta text-foreground/65">
      {more > 0
        ? tr("team.notLimited.more", { areas: named, n: more })
        : tr("team.notLimited", { areas: named })}
    </p>
  );
}

function KindsGrid({
  kinds,
  permissions,
  unlimited,
  baseline,
  editable,
  isSaving,
  onChange,
}: {
  kinds: readonly { slug: string; name: string }[];
  permissions: readonly string[];
  /** The role names no record, so every kind is seen: said, no row at rest. */
  unlimited: boolean;
  /** A default row's own permissions: its kinds at rest are the ones that differ. */
  baseline?: readonly string[];
  editable: boolean;
  isSaving: boolean;
  onChange: (slug: string, action: KindAction, on: boolean) => void;
}) {
  const tr = useT(ROLES_CATALOGS);
  const locale = useConsoleLocale();
  const [all, setAll] = useState(false);
  const heads: Record<KindAction, string> = {
    read: resolveAccessLevelLabel("see", locale),
    create: resolveActionLabel("create", "imperative", locale),
    update: resolveAccessLevelLabel("change", locale),
    delete: resolveActionLabel("delete", "imperative", locale),
  };
  // At rest only the kinds the role touches (a line `entity.<kind>.…`, or a
  // wider line with a cell on): by name. A default row shows only the kinds
  // whose cells differ from what the row ships with. The rest are one rung away.
  const { ordered, touchedKinds } = useMemo(() => {
    const touched = (slug: string) =>
      !unlimited &&
      KIND_ACTIONS.some((a) =>
        baseline
          ? kindCell(permissions, slug, a) !== kindCell(baseline, slug, a)
          : kindCell(permissions, slug, a) !== "off"
      );
    const sorted = [...kinds].sort(
      (a, b) =>
        Number(touched(b.slug)) - Number(touched(a.slug)) ||
        a.name.localeCompare(b.name)
    );
    return {
      ordered: sorted,
      touchedKinds: sorted.filter((k) => touched(k.slug)),
    };
  }, [kinds, permissions, baseline, unlimited]);
  const shown = all ? ordered : touchedKinds.slice(0, KINDS_SHOWN);
  const cols =
    "grid grid-cols-[minmax(7rem,1fr)_repeat(4,minmax(3.5rem,4.5rem))]";
  if (baseline && !unlimited && !all && touchedKinds.length === 0)
    return (
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-foreground/[0.04] px-4 py-3 ring-1 ring-inset ring-foreground/10">
        <p className="type-meta text-foreground/65">{tr("team.kinds.same")}</p>
        <Button
          size="sm"
          variant="light"
          radius="md"
          onPress={() => setAll(true)}
        >
          {tr("team.kinds.changeOne")}
        </Button>
      </div>
    );
  return (
    <div className="flex flex-col rounded-2xl bg-foreground/[0.04] ring-1 ring-inset ring-foreground/10">
      <div
        className={`${cols} items-center gap-2 border-b border-foreground/[0.06] px-4 py-2 type-meta text-foreground/65`}
      >
        <span>{tr("team.kinds.kind")}</span>
        {KIND_ACTIONS.map((a) => (
          <span key={a} className="text-center">
            {heads[a]}
          </span>
        ))}
      </div>
      {unlimited || shown.length === 0 ? (
        <p className="px-4 py-3 type-meta text-foreground/65">
          {tr(unlimited ? "team.kinds.noLimit" : "team.kinds.noneNamed")}
        </p>
      ) : null}
      <div className="divide-y divide-foreground/[0.06]">
        {shown.map((k) => (
          <div
            key={k.slug}
            className={`${cols} min-h-11 items-center gap-2 px-4 py-1.5`}
          >
            <span className="truncate type-caption text-foreground">
              {k.name}
            </span>
            {KIND_ACTIONS.map((a) => {
              const cell = kindCell(permissions, k.slug, a);
              // Seen because the role names no record, not by a line of its own.
              const wider = cell === "on" && unlimited && a === "read";
              const cellArgs = { action: heads[a], kind: k.name };
              const label = tr("team.kinds.cell", cellArgs);
              return (
                <span
                  key={a}
                  className="flex justify-center"
                  title={wider ? tr("team.kinds.wider") : undefined}
                >
                  {editable && cell !== "locked" ? (
                    <Checkbox
                      aria-label={label}
                      isSelected={cell === "on"}
                      isDisabled={isSaving}
                      onValueChange={(on) => onChange(k.slug, a, on)}
                    />
                  ) : (
                    <span
                      role="img"
                      tabIndex={cell === "locked" ? 0 : undefined}
                      aria-label={tr(
                        cell === "off"
                          ? "team.kinds.cell.off"
                          : cell === "locked" || wider
                            ? "team.kinds.cell.locked"
                            : "team.kinds.cell.on",
                        cellArgs
                      )}
                      title={
                        cell === "locked" ? tr("team.kinds.locked") : undefined
                      }
                      className="inline-flex h-6 w-6 items-center justify-center text-foreground/60"
                    >
                      {cell === "off" ? (
                        <Minus
                          aria-hidden
                          className="h-3.5 w-3.5 text-foreground/30"
                        />
                      ) : cell === "locked" ? (
                        <Lock aria-hidden className="h-3.5 w-3.5" />
                      ) : (
                        <Check aria-hidden className="h-4 w-4" />
                      )}
                    </span>
                  )}
                </span>
              );
            })}
          </div>
        ))}
      </div>
      {!all && ordered.length > shown.length ? (
        <div className="border-t border-foreground/[0.06] px-2 py-1.5">
          <Button
            size="sm"
            variant="light"
            radius="md"
            onPress={() => setAll(true)}
          >
            {touchedKinds.length < ordered.length
              ? tr("team.kinds.allKinds")
              : tr("team.kinds.showAll", { n: ordered.length })}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/**
 * The acts a role answers for, drawn from `ANSWERED_ROLE_ACTS` (never a list
 * here): one rung away, with a one-line summary at rest. Each row offers only
 * the answers its act takes ("asks first" is no answer for an interaction)
 * and its base can carry (`maxRoleAnswer`), and shows the effective answer
 * (its own, else its base's: `roleAnswer`).
 */
function ActsSection({
  role,
  roleName,
  editable,
  isSaving,
  onChange,
}: {
  role: { base: MemberRole; acts: TeamRoleActs; systemKey: string | null };
  roleName: string;
  editable: boolean;
  isSaving: boolean;
  onChange: (act: AnsweredRoleAct, answer: RoleAnswer) => void;
}) {
  const tr = useT(ROLES_CATALOGS);
  const locale = useConsoleLocale();
  const [open, setOpen] = useState(false);
  const word = (a: RoleAnswer) =>
    resolveActionRunModeLabel(MODE_OF_ANSWER[a], locale);
  const owner = role.systemKey === "owner";
  const goesAhead = ANSWERED_ROLE_ACTS.filter(
    (act) => roleAnswer(role, act) === "goes_ahead"
  ).length;
  return (
    <section
      aria-label={tr("team.acts.title")}
      className="mb-8 flex flex-col gap-3"
    >
      {owner ? (
        <>
          <SectionTitle as="h2" title={tr("team.acts.title")} />
          <p className="type-meta text-foreground/65">
            {tr("team.acts.owner")}
          </p>
        </>
      ) : (
        <>
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen((o) => !o)}
            className="flex w-full items-center justify-between gap-3 rounded-2xl bg-foreground/[0.04] px-4 py-3 text-left ring-1 ring-inset ring-foreground/10"
          >
            <span className="flex flex-col">
              <span className="type-caption font-medium text-foreground">
                {tr("team.acts.title")}
              </span>
              <span className="type-meta text-foreground/65">
                {tr("team.acts.summary", {
                  n: goesAhead,
                  total: ANSWERED_ROLE_ACTS.length,
                })}
              </span>
            </span>
            <ChevronDown
              aria-hidden
              className={`h-4 w-4 text-foreground/60 transition-transform ${
                open ? "rotate-180" : ""
              }`}
            />
          </button>
          {open
            ? ANSWERED_ROLE_ACTS.map((act) => {
                const label = tr(`team.act.${act}`);
                const answer = roleAnswer(role, act);
                const max = maxRoleAnswer(role.base, act, role.systemKey);
                const offered = ROLE_ANSWERS.filter(
                  (a) =>
                    answerWithin(a, max) &&
                    !(a === "asks_first" && isNoAskRoleAct(act))
                );
                return (
                  <div
                    key={act}
                    className="flex min-h-12 flex-wrap items-center gap-3 rounded-2xl bg-foreground/[0.04] px-4 py-2 ring-1 ring-inset ring-foreground/10"
                  >
                    <span className="min-w-[9rem] flex-1 type-caption text-foreground">
                      {label}
                    </span>
                    {editable ? (
                      <Select
                        size="sm"
                        radius="md"
                        className="w-40"
                        aria-label={tr("team.acts.aria", {
                          act: label,
                          role: roleName,
                        })}
                        selectedKeys={[answer]}
                        disallowEmptySelection
                        isDisabled={isSaving}
                        onSelectionChange={(keys) => {
                          const next = [...keys][0] as RoleAnswer | undefined;
                          if (next && next !== answer) onChange(act, next);
                        }}
                      >
                        {offered.map((a) => (
                          <SelectItem key={a}>{word(a)}</SelectItem>
                        ))}
                      </Select>
                    ) : (
                      <span className="type-caption text-foreground">
                        {word(answer)}
                      </span>
                    )}
                  </div>
                );
              })
            : null}
        </>
      )}
    </section>
  );
}
