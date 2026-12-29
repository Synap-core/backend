"use client";

/**
 * AgentAccessChooser — the ONE way a person sets what an AI may do (founder,
 * 19 Dec 2026: "one way for all agents, base defaults, override by
 * exception, no clicking every box"). Every screen that sets an AI's access
 * opens this, never the kind-by-kind grid directly (tripwire
 * `__tripwires__/one-agent-access-chooser.test.ts`).
 *
 * Rungs, one decision each:
 *  1. Who: the AI, and the person it acts for.
 *  2. Role (founder, 22 Dec 2026): the built-in roles and the pod's own
 *     (never Full access). The one on is the one the pod says it HOLDS
 *     (`grantRoles.holders`); changed since, none is on and it reads
 *     "{Role} · customised".
 *  3. Where: "All spaces", or the spaces chosen. A role that names its spaces
 *     locks it ("{Space} only").
 *  4. How its writes land: a setting of its own (the agent's posture,
 *     `WriteModeChoice`), which Read & suggest pre-sets to asking first.
 *  5. Always asks you: read-only (`AI_PRESET_ALWAYS_ASKS`), plus what its
 *     posture or the pod's Careful mode adds; the pod's mode as a door that
 *     opens in a new tab (the draft stays).
 *  6. One sentence of what Save changes, then Save (offered only when it
 *     changes something; on a first connect it is Connect).
 * Only under Customise: the area levels (`AccessEditor`), then "By kind…"
 * (`KeyPermissionsModal`, the old grid). The grid never shows by default.
 *
 * Saved, for EVERY agent (Synap AI included): the role through
 * `access.change {kind: 'role'}` (the pod builds the grant, writes every live
 * key, releases a held agent and records the role; it may file a proposal
 * instead), then the posture (`agentUsers.setPosture`). Each only when it
 * changed, with the proof of presence. A failed save says why
 * (`WriteRefusal`). The rules are `agent-access-model`; this file only draws
 * them.
 *
 * The draft lives in `AgentAccessChooser`, which stays mounted while a
 * Customise editor is open (HeroUI unmounts a closed modal's children), so
 * the person's unsaved pick, places and posture come back with them. It is
 * keyed by what is saved: when an editor saved something, the chooser
 * restarts from it.
 *
 * States: reading its posture or the roles = a skeleton; a failed read = the
 * failure with Retry, never a guessed role; a failed spaces read keeps "All
 * spaces" and says it could not list them; By area… shows its own loading and
 * failure.
 */

import {
  Button,
  Dropdown,
  DropdownItem,
  DropdownMenu,
  DropdownTrigger,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  addToast,
} from "@heroui/react";
import { ChevronDown, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { useMemo, useState, type ReactNode } from "react";
import {
  agentPostureOfWriteMode,
  isAgentWriteMode,
  type AgentWriteMode,
} from "@synap-core/types/agents";
import { podModeWords } from "@synap-core/types/governance-rules";
import { resolveObjectNounPlural } from "@synap-core/types/vocabulary";
import type { GrantRole } from "@synap-core/types/grants";
import { writeModeLabel } from "../../../lib/agent-writes/agent-writes";
import { redirectToLoginIfUnauthorized } from "../../../lib/auth-redirect";
import { settingsHref } from "../../../lib/console-nav";
import { useConsoleLocale, useT } from "../../../lib/i18n/locale-provider";
import { trpc } from "../../../lib/trpc";
import { KeyPermissionsModal } from "../../(admin)/keys/_lib/key-permissions-modal";
import { ResourceRowError } from "../../(admin)/components/resource-row";
import { WriteRefusal, writeRefusalDetail } from "../receipt/write-refusal";
import type { DecisionError } from "../receipt/decision-receipt";
import { useSetAgentPosture } from "../presence/use-sensitive-actions";
import { useAgentGrants } from "./use-agent-grants";
import { PresetRadio } from "./access-preset-radio";
import { WriteModeChoice } from "../write-mode-choice";
import { AccessEditor } from "./access-editor";
import { useHolderAccess, type HolderRef } from "./access-summary";
import { andList, areaWord, type AccessReadingLike } from "./access-view";
import { ACCESS_CATALOGS } from "./copy";
import { AGENT_ACCESS_CATALOGS } from "./agent-access-copy";
import { useRolesData } from "../../(admin)/permissions/_lib/use-roles";
import {
  STANDARD_ROLE_ID,
  heldRoleLabel,
  roleLine,
  roleName,
  roleOfAgent,
  roleWhere,
  type HeldRole,
} from "./roles";
import { ROLES_CATALOGS } from "./roles-copy";
import {
  aiRoles,
  alwaysAsks,
  chooserSentence,
  chooserStart,
  chooserWrites,
  pickRole,
  roleSpaces,
  whereOfSelection,
  whereWords,
  type AccessDraft,
  type LiveGrant,
  type PostureChoice,
} from "./agent-access-model";

export interface AgentAccessChooserProps {
  /**
   * The AI's one key when the screen has it (Synap AI's pod-held key): By
   * kind… edits it.
   */
  keyId?: string | null;
  /** The agent whose role and posture it sets. */
  agentUserId: string;
  /** The AI's name ("Synap AI"). */
  name: string;
  /** The person it acts for; null = the viewer ("Acts for you"). */
  actsFor?: string | null;
  /** The key's live grants, as its read serves them ([] = none yet). */
  grants: readonly LiveGrant[];
  /** `dialog` (a Change button's) or `inline` (a page's own section). */
  variant?: "dialog" | "inline";
  /** The dialog's open state (it stays mounted to close). */
  isOpen?: boolean;
  onClose?: () => void;
  /** After a save. */
  onSaved?: () => void;
}

/** The menu's key for "All spaces". */
const ALL_KEY = "__all__";

/** The person's unsaved choices, kept while a Customise editor is open. */
interface HeldDraft {
  /** What was saved when they were made (`savedKey`): stale once it moves. */
  readonly key: string;
  readonly draft: AccessDraft;
  readonly customising: boolean;
}

/** What is saved now, as one key: grants, posture and the role held. */
function savedKey(
  grants: readonly LiveGrant[],
  posture: PostureChoice,
  held: HeldRole | undefined
): string {
  return JSON.stringify([grants, posture, held ?? null]);
}

type Utils = ReturnType<typeof trpc.useUtils>;

/**
 * Every read that shows an AI's access, refreshed after any write to it
 * (the chooser's save, or a Customise editor's): its callers read
 * `synapAi.status` or `apiKeys.list`, the panels `access.*`, Needs you the
 * "Review this AI's access" row (`signals`).
 */
function refreshAccess(utils: Utils, agentUserId: string) {
  void utils.synapAi.status.invalidate();
  void utils.access.forHolder.invalidate();
  void utils.access.refused.invalidate();
  void utils.apiKeys.list.invalidate();
  void utils.grantRoles.holders.invalidate();
  void utils.signals.invalidate();
  void utils.agentUsers.governance.invalidate({ agentUserId });
}

export function AgentAccessChooser(props: AgentAccessChooserProps) {
  const t = useT(AGENT_ACCESS_CATALOGS);
  const utils = trpc.useUtils();
  const variant = props.variant ?? "dialog";
  // Customise's editors open in place of the chooser, then hand back to it.
  const [editor, setEditor] = useState<null | "areas" | "byKind">(null);
  // The draft lives here: this component stays mounted while an editor is
  // open, the modal's body does not (M1 of the #2216 review).
  const [held, setHeld] = useState<HeldDraft | null>(null);
  const holder = chooserHolder(props);
  const closeEditor = () => {
    setEditor(null);
    refreshAccess(utils, props.agentUserId);
  };
  const close = () => {
    setHeld(null);
    props.onClose?.();
  };
  const body = (
    <ChooserBody
      {...props}
      onClose={close}
      variant={variant}
      held={held}
      onHeld={setHeld}
      onAreas={() => setEditor("areas")}
      onByKind={props.keyId ? () => setEditor("byKind") : undefined}
    />
  );
  return (
    <>
      {variant === "inline" ? (
        body
      ) : (
        <Modal
          isOpen={(props.isOpen ?? true) && editor === null}
          onOpenChange={(open) => !open && close()}
          size="xl"
          classNames={{ closeButton: "min-h-11 min-w-11" }}
          scrollBehavior="inside"
        >
          <ModalContent>
            <ModalHeader className="type-body">
              {t("chooser.title", { name: props.name })}
            </ModalHeader>
            {body}
          </ModalContent>
        </Modal>
      )}
      {editor === "areas" ? (
        <AreasEditor
          holder={holder}
          name={props.name}
          onClose={closeEditor}
          onByKind={props.keyId ? () => setEditor("byKind") : undefined}
        />
      ) : null}
      {editor === "byKind" && props.keyId ? (
        <KeyPermissionsModal
          keyId={props.keyId}
          keyName={props.name}
          confinedSpaceId={null}
          onClose={closeEditor}
        />
      ) : null}
    </>
  );
}

/**
 * Whose reading Customise › By area edits: the one key when the screen has
 * it (Synap AI's access IS its key, decision 9bd40dfc), else the agent.
 */
function chooserHolder(props: AgentAccessChooserProps): HolderRef {
  return props.keyId
    ? { kind: "key", id: props.keyId }
    : { kind: "agent", id: props.agentUserId };
}

/**
 * The area levels of Customise: `AccessEditor` over the holder's reading.
 * Its own dialog while the reading loads or fails (the chooser's is closed
 * by then): a skeleton, then the failure with Retry and Back, never a blank
 * screen with no way out (M3 of the #2216 review).
 */
function AreasEditor({
  holder,
  name,
  onClose,
  onByKind,
}: {
  holder: HolderRef;
  name: string;
  onClose: () => void;
  onByKind?: () => void;
}) {
  const t = useT(AGENT_ACCESS_CATALOGS);
  const read = useHolderAccess(holder);
  const reading = read.data as AccessReadingLike | undefined;
  if (reading)
    return (
      <AccessEditor reading={reading} onClose={onClose} onByKind={onByKind} />
    );
  return (
    <Modal
      isOpen
      onOpenChange={(open) => !open && onClose()}
      size="xl"
      classNames={{ closeButton: "min-h-11 min-w-11" }}
      data-testid="chooser-areas-pending"
    >
      <ModalContent>
        <ModalHeader className="type-body">
          {t("chooser.title", { name })}
        </ModalHeader>
        <ModalBody>
          {read.isLoading ? (
            <div
              role="status"
              aria-label={t("chooser.loading")}
              className="h-40 rounded-lg bg-foreground/[0.04] shimmer-pulse"
            />
          ) : (
            <ResourceRowError
              message={t("chooser.loadFailed")}
              onRetry={() => void read.refetch()}
            />
          )}
        </ModalBody>
        <ModalFooter>
          <Button
            size="sm"
            variant="flat"
            radius="md"
            className="min-h-11 min-w-11"
            onPress={onClose}
          >
            {t("chooser.back")}
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

/** Reads what it needs (its posture, the roles), then the form on it. */
function ChooserBody(
  props: AgentAccessChooserProps & {
    variant: "dialog" | "inline";
    held: HeldDraft | null;
    onHeld: (h: HeldDraft) => void;
    onAreas: () => void;
    onByKind?: () => void;
  }
) {
  const t = useT(AGENT_ACCESS_CATALOGS);
  const { roles, stored, held } = useRolesData({ people: false });
  const gov = trpc.agentUsers.governance.useQuery(
    { agentUserId: props.agentUserId },
    { staleTime: 60_000, retry: false }
  );
  const wrap = (node: ReactNode) =>
    props.variant === "dialog" ? (
      <ModalBody>{node}</ModalBody>
    ) : (
      <div className="flex flex-col gap-5">{node}</div>
    );
  if (gov.isLoading || stored.isLoading || held.isLoading)
    return wrap(
      <div
        role="status"
        aria-label={t("chooser.loading")}
        className="h-40 rounded-lg bg-foreground/[0.04] shimmer-pulse"
      />
    );
  if (gov.isError || !gov.data || !stored.data || !held.data)
    return wrap(
      <ResourceRowError
        message={t("chooser.loadFailed")}
        onRetry={() => {
          void gov.refetch();
          void stored.refetch();
          void held.refetch();
        }}
      />
    );
  const pod = (gov.data as { postures?: { pod?: string | null } }).postures
    ?.pod;
  const posture: PostureChoice = isAgentWriteMode(pod)
    ? agentPostureOfWriteMode(pod)
    : null;
  return (
    <ChooserForm
      {...props}
      posture={posture}
      roles={roles}
      heldRole={roleOfAgent(held.data.roles, props.agentUserId)}
    />
  );
}

function modeOfPosture(posture: PostureChoice): AgentWriteMode {
  return posture ?? "pod-default";
}

function ChooserForm(
  props: AgentAccessChooserProps & {
    variant: "dialog" | "inline";
    posture: PostureChoice;
    roles: readonly GrantRole[];
    heldRole: HeldRole | undefined;
    held: HeldDraft | null;
    onHeld: (h: HeldDraft) => void;
    onAreas: () => void;
    onByKind?: () => void;
  }
) {
  const t = useT(AGENT_ACCESS_CATALOGS);
  const ta = useT(ACCESS_CATALOGS);
  const tr = useT(ROLES_CATALOGS);
  const locale = useConsoleLocale();
  const utils = trpc.useUtils();
  const start = useMemo(
    () => chooserStart(props.grants, props.posture, props.heldRole),
    [props.grants, props.posture, props.heldRole]
  );
  // The draft follows what is saved: kept while it is the same (an editor
  // opened and closed with no save), restarted from it once it moved.
  const key = savedKey(props.grants, props.posture, props.heldRole);
  const kept = props.held?.key === key ? props.held : null;
  const draft = kept?.draft ?? start;
  const customising = kept?.customising ?? false;
  const setDraft = (next: AccessDraft | ((d: AccessDraft) => AccessDraft)) =>
    props.onHeld({
      key,
      draft: typeof next === "function" ? next(draft) : next,
      customising,
    });
  const setCustomising = (next: (c: boolean) => boolean) =>
    props.onHeld({ key, draft, customising: next(customising) });
  const [error, setError] = useState<{
    title: string;
    detail: string;
  } | null>(null);
  const grantsWriter = useAgentGrants();
  const setPosture = useSetAgentPosture();
  const pending = grantsWriter.isPending || setPosture.isPending;

  const spaces = trpc.workspaces.list.useQuery(undefined, {
    staleTime: 60_000,
  });
  const podMode = trpc.governanceRules.podMode.useQuery(undefined, {
    staleTime: 30_000,
    retry: false,
  });
  const spaceName = (id: string) =>
    (spaces.data ?? []).find((w) => w.id === id)?.name;
  const where = (w: AccessDraft["where"]) =>
    whereWords(
      w,
      {
        all: t("chooser.change.allSpaces"),
        count: (n) => t("chooser.where.count", { n }),
        and: (items) => andList(ta, items),
      },
      spaceName
    );
  const offered = aiRoles(props.roles);
  const picked = offered.find((r) => r.id === draft.role);
  const lockedSpaces = roleSpaces(picked);
  const roleWords = {
    area: (id: Parameters<typeof areaWord>[1]) => areaWord(ta, id),
    and: (items: string[]) => andList(ta, items),
  };
  const spacesChip = (role: GrantRole) =>
    roleWhere(tr, roleWords.and, role.grant, spaceName).chip!;
  const chip =
    picked && lockedSpaces
      ? spacesChip(picked)
      : draft.where.kind === "all"
        ? t("chooser.where.all")
        : t("chooser.where.only", { spaces: where(draft.where) });
  // Held, but changed since: the pod's own word, "Normal · customised".
  const heldNow = props.roles.find((r) => r.id === props.heldRole?.roleId);
  const customNote =
    props.heldRole && heldNow && props.heldRole.state !== "holds"
      ? t("chooser.role.drifted", {
          role: heldRoleLabel(tr, props.heldRole, heldNow),
        })
      : t("chooser.custom");

  const mode = podMode.data?.mode ?? null;
  const asks = alwaysAsks({ posture: draft.posture, podMode: mode });
  const modeWords = podModeWords({ locale });
  const sentence = chooserSentence(start, draft, picked);
  const writes = chooserWrites(start, draft, picked);
  const changed = sentence.kind !== "none";
  const line =
    sentence.kind === "none"
      ? t("chooser.change.none")
      : sentence.kind === "role"
        ? t("chooser.change.role", {
            role: roleName(tr, picked!),
            where: where(sentence.where),
          })
        : t("chooser.change.posture", {
            name: props.name,
            mode: writeModeLabel(modeOfPosture(sentence.posture)),
          });

  /** A refusal as the person reads it: our title, the pod's typed reason. */
  function refused(err: unknown, title: string): boolean {
    if (
      redirectToLoginIfUnauthorized(
        err as { data?: { code?: string | null } | null } | null
      )
    )
      return true;
    setError({ title, detail: writeRefusalDetail(err as DecisionError) });
    return false;
  }

  async function save() {
    if (!changed || pending) return;
    setError(null);
    const failedTitle = t("chooser.failed", { name: props.name });
    let outcome: "applied" | "proposed" = "applied";
    try {
      if (writes.role)
        outcome = await grantsWriter.saveRole(props.agentUserId, writes.role);
    } catch (err) {
      refreshAccess(utils, props.agentUserId);
      refused(err, failedTitle);
      return;
    }
    try {
      if (writes.posture)
        await setPosture.mutateAsync({
          agentUserId: props.agentUserId,
          posture: writes.posture.value,
        });
    } catch (err) {
      refused(
        err,
        outcome === "proposed"
          ? t("chooser.proposedWritesFailed")
          : writes.role
            ? t("chooser.postureFailed")
            : failedTitle
      );
      return;
    } finally {
      refreshAccess(utils, props.agentUserId);
    }
    addToast({
      title:
        outcome === "proposed"
          ? writes.posture
            ? t("chooser.proposedWrites")
            : t("chooser.proposed")
          : start.firstConnect
            ? t("chooser.connected", { name: props.name })
            : t("chooser.saved", { name: props.name }),
      color: "default",
    });
    props.onSaved?.();
    props.onClose?.();
  }

  const content = (
    <>
      <p className="flex items-center gap-1.5 type-meta text-foreground/70">
        <ShieldCheck aria-hidden className="h-3.5 w-3.5 shrink-0" />
        {props.actsFor
          ? t("chooser.who", { person: props.actsFor })
          : t("chooser.who.you")}
      </p>

      <PresetRadio
        label={t("chooser.role")}
        value={picked?.id ?? null}
        isDisabled={pending}
        customNote={customNote}
        options={offered.map((r) => {
          const own = roleLine(tr, r, roleWords);
          return {
            id: r.id,
            name: roleName(tr, r),
            line: roleSpaces(r)
              ? tr("role.summary.join", { head: own, tail: spacesChip(r) })
              : own,
            recommended:
              r.id === STANDARD_ROLE_ID ? t("chooser.recommended") : undefined,
          };
        })}
        onChange={(id) => setDraft((d) => pickRole(d, start, id))}
      />

      <div className="flex flex-col gap-1.5">
        <p className="text-small text-foreground/65">{t("chooser.where")}</p>
        {lockedSpaces ? (
          <p
            className="type-meta text-foreground/85"
            data-testid="chooser-where-locked"
          >
            {chip}
            <span className="block type-meta text-foreground/65">
              {t("chooser.where.locked")}
            </span>
          </p>
        ) : (
          <div>
            <Dropdown>
              <DropdownTrigger>
                <Button
                  size="sm"
                  radius="md"
                  variant="flat"
                  className="min-h-11 min-w-11"
                  isDisabled={pending || !picked}
                  endContent={
                    <ChevronDown aria-hidden className="h-3.5 w-3.5" />
                  }
                  data-testid="chooser-where"
                >
                  {chip}
                </Button>
              </DropdownTrigger>
              <DropdownMenu
                aria-label={t("chooser.where.menu")}
                selectionMode="multiple"
                closeOnSelect={false}
                selectedKeys={
                  draft.where.kind === "all"
                    ? new Set([ALL_KEY])
                    : new Set(draft.where.ids)
                }
                onSelectionChange={(keys) => {
                  const selected =
                    keys === "all"
                      ? [ALL_KEY]
                      : [...keys].map((k) => String(k));
                  setDraft((d) => ({
                    ...d,
                    where: whereOfSelection(d.where, selected, ALL_KEY),
                  }));
                }}
                items={[
                  { id: ALL_KEY, name: t("chooser.where.all") },
                  ...(spaces.data ?? []).map((w) => ({
                    id: w.id,
                    name: w.name,
                  })),
                ]}
              >
                {(item) => (
                  <DropdownItem key={item.id} className="min-h-11">
                    {item.name}
                  </DropdownItem>
                )}
              </DropdownMenu>
            </Dropdown>
          </div>
        )}
        {!picked && !lockedSpaces ? (
          <p className="type-meta text-foreground/65">
            {t("chooser.where.needsRole")}
          </p>
        ) : null}
        {spaces.isError ? (
          <ResourceRowError
            compact
            message={t("chooser.where.failed")}
            onRetry={() => void spaces.refetch()}
          />
        ) : null}
      </div>

      <div className="flex flex-col gap-1.5" data-testid="chooser-writes">
        <p className="text-small text-foreground/65">{t("chooser.writes")}</p>
        <WriteModeChoice
          showAll
          label={t("chooser.writes")}
          value={modeOfPosture(draft.posture)}
          isDisabled={pending}
          onChange={(m) =>
            setDraft((d) => ({
              ...d,
              posture: agentPostureOfWriteMode(m),
              postureSet: true,
            }))
          }
        />
      </div>

      <div className="flex flex-col gap-1.5" data-testid="chooser-asks">
        <p className="text-small text-foreground/65">{t("chooser.asks")}</p>
        <ul className="flex flex-col gap-0.5 type-meta text-foreground/85">
          {asks.map((a) => (
            <li key={a}>
              {a === "structure"
                ? t("chooser.asks.structure", {
                    mode: modeWords.mode("careful").label,
                  })
                : a === "personalities"
                  ? t("chooser.asks.personalities", {
                      noun: resolveObjectNounPlural("personality", locale),
                    })
                  : t(`chooser.asks.${a}`)}
            </li>
          ))}
        </ul>
        {/* A door that says where it goes, in a new tab: the draft stays.
            For whoever may change the mode; the others read it. */}
        {podMode.data && !podMode.data.canManage ? (
          <p className="type-meta text-foreground/65">
            {t("chooser.asks.modeIs", {
              mode: modeWords.mode(podMode.data.mode).label,
            })}
          </p>
        ) : (
          <Link
            href={settingsHref("podDefaults")}
            target="_blank"
            rel="noopener"
            className="inline-flex min-h-11 min-w-11 items-center self-start rounded-sm type-meta text-primary underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
            data-testid="chooser-mode-door"
          >
            {mode
              ? t("chooser.asks.mode", { mode: modeWords.mode(mode).label })
              : t("chooser.asks.modeUnread")}
          </Link>
        )}
      </div>

      <div className="flex flex-col gap-2">
        <div>
          <Button
            size="sm"
            variant="light"
            radius="md"
            aria-expanded={customising}
            onPress={() => setCustomising((c) => !c)}
            className="min-h-11 min-w-11 px-0 type-meta text-foreground/75"
            data-testid="chooser-customise"
          >
            {customising ? t("chooser.customise.hide") : t("chooser.customise")}
          </Button>
        </div>
        {customising ? (
          <div
            className="flex flex-col gap-3 border-l border-foreground/10 pl-3"
            data-testid="chooser-customise-body"
          >
            <CustomiseDoor
              label={t("chooser.customise.areas")}
              line={t("chooser.customise.areas.line")}
              onPress={props.onAreas}
            />
            {props.onByKind ? (
              <CustomiseDoor
                label={t("chooser.customise.byKind")}
                line={t("chooser.customise.byKind.line")}
                onPress={props.onByKind}
              />
            ) : null}
          </div>
        ) : null}
      </div>
    </>
  );

  const footer = (
    <>
      <p
        className="type-meta text-foreground/85"
        aria-live="polite"
        data-testid="chooser-sentence"
      >
        {line}
      </p>
      {error ? (
        <WriteRefusal focus title={error.title} detail={error.detail} />
      ) : null}
      <div className="flex justify-end gap-2">
        {props.variant === "dialog" ? (
          <Button
            size="sm"
            variant="flat"
            radius="md"
            className="min-h-11 min-w-11"
            onPress={() => props.onClose?.()}
          >
            {t("chooser.cancel")}
          </Button>
        ) : null}
        {changed ? (
          <Button
            size="md"
            color="primary"
            radius="md"
            className="min-h-11 min-w-11"
            isLoading={pending}
            onPress={() => void save()}
          >
            {start.firstConnect ? t("chooser.connect") : t("chooser.save")}
          </Button>
        ) : null}
      </div>
    </>
  );

  return props.variant === "dialog" ? (
    <>
      <ModalBody className="gap-5">{content}</ModalBody>
      <ModalFooter className="flex-col items-stretch gap-2">
        {footer}
      </ModalFooter>
    </>
  ) : (
    <div className="flex flex-col gap-5" data-testid="agent-access-chooser">
      {content}
      <div className="flex flex-col gap-2">{footer}</div>
    </div>
  );
}

/** One door of Customise: its button and what it opens. */
function CustomiseDoor({
  label,
  line,
  onPress,
}: {
  label: string;
  line: string;
  onPress: () => void;
}) {
  return (
    <div className="flex flex-col items-start gap-0.5">
      <Button
        size="sm"
        variant="flat"
        radius="md"
        className="min-h-11 min-w-11"
        onPress={onPress}
      >
        {label}
      </Button>
      <span className="type-meta text-foreground/65">{line}</span>
    </div>
  );
}
