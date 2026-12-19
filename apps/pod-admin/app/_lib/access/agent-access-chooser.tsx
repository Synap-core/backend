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
 *  2. How much: the preset radio. Normal is pre-selected on a first connect
 *     (the declared AI default); Ask first; Read & suggest. Full access only
 *     for a person's own key, never for an AI.
 *  3. Where: "All spaces", or the spaces chosen, as one chip opening a menu.
 *  4. Always asks you: read-only, from the pod's mode and its floors, with
 *     the pod's mode as a door.
 *  5. One sentence of what Save changes, then Save (offered only when it
 *     changes something; on a first connect it is Connect).
 * Only under Customise: the area levels (`AccessEditor`), then "By kind…"
 * (`KeyPermissionsModal`, the old grid), then how its changes land (the
 * posture, `WriteModeChoice`). The grid never shows by default.
 *
 * Saved as the key's grant (`apiKeys.setGrants`, the single limit of the AI)
 * and the agent's posture (`agentUsers.setPosture`), each only when it
 * changed, both with the proof of presence. The rules are
 * `agent-access-model`; this file only draws them.
 *
 * States: reading its posture = a skeleton; a failed read = the failure with
 * Retry, never a guessed preset; a failed spaces read keeps "All spaces" and
 * says it could not list them.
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
  Radio,
  RadioGroup,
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
import { writeModeLabel } from "../../../lib/agent-writes/agent-writes";
import { redirectToLoginIfUnauthorized } from "../../../lib/auth-redirect";
import { navHref } from "../../../lib/console-nav";
import { useConsoleLocale, useT } from "../../../lib/i18n/locale-provider";
import { trpc } from "../../../lib/trpc";
import { KeyPermissionsModal } from "../../(admin)/keys/_lib/key-permissions-modal";
import { ResourceRowError } from "../../(admin)/components/resource-row";
import {
  useSetAgentPosture,
  useSetKeyGrants,
} from "../presence/use-sensitive-actions";
import { WriteModeChoice } from "../write-mode-choice";
import { AccessEditor } from "./access-editor";
import { useHolderAccess } from "./access-summary";
import { andList, type AccessReadingLike } from "./access-view";
import { ACCESS_CATALOGS } from "./copy";
import { AGENT_ACCESS_CATALOGS } from "./agent-access-copy";
import {
  alwaysAsks,
  chooserPicks,
  chooserSentence,
  chooserStart,
  chooserWrites,
  draftOfPick,
  pickOf,
  whereOfSelection,
  whereWords,
  type AccessDraft,
  type AccessPick,
  type LiveGrant,
  type PostureChoice,
} from "./agent-access-model";

export interface AgentAccessChooserProps {
  /** The AI's key: its grant is what the chooser sets. */
  keyId: string;
  /** The agent whose posture it sets; null for a key that is no agent's. */
  agentUserId: string | null;
  /** The AI's name ("Synap AI"). */
  name: string;
  /** The person it acts for; null = the viewer ("Acts for you"). */
  actsFor?: string | null;
  /** The key's live grants, as its read serves them ([] = none yet). */
  grants: readonly LiveGrant[];
  /** A person's own key: Full access may be offered. Never for an AI. */
  personKey?: boolean;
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

export function AgentAccessChooser(props: AgentAccessChooserProps) {
  const t = useT(AGENT_ACCESS_CATALOGS);
  const variant = props.variant ?? "dialog";
  // Customise's editors open in place of the chooser, then hand back to it.
  const [editor, setEditor] = useState<null | "areas" | "byKind">(null);
  const body = (
    <ChooserBody
      {...props}
      variant={variant}
      onAreas={() => setEditor("areas")}
      onByKind={() => setEditor("byKind")}
    />
  );
  return (
    <>
      {variant === "inline" ? (
        body
      ) : (
        <Modal
          isOpen={(props.isOpen ?? true) && editor === null}
          onOpenChange={(open) => !open && props.onClose?.()}
          size="xl"
          scrollBehavior="inside"
        >
          <ModalContent>
            <ModalHeader className="text-[15px]">
              {t("chooser.title", { name: props.name })}
            </ModalHeader>
            {body}
          </ModalContent>
        </Modal>
      )}
      {editor === "areas" ? (
        <AreasEditor
          keyId={props.keyId}
          onClose={() => setEditor(null)}
          onByKind={() => setEditor("byKind")}
        />
      ) : null}
      {editor === "byKind" ? (
        <KeyPermissionsModal
          keyId={props.keyId}
          keyName={props.name}
          confinedSpaceId={null}
          onClose={() => setEditor(null)}
        />
      ) : null}
    </>
  );
}

/** The area levels of Customise: `AccessEditor` over the key's own reading. */
function AreasEditor({
  keyId,
  onClose,
  onByKind,
}: {
  keyId: string;
  onClose: () => void;
  onByKind: () => void;
}) {
  const read = useHolderAccess({ kind: "key", id: keyId });
  const reading = read.data as AccessReadingLike | undefined;
  if (!reading) return null;
  return (
    <AccessEditor reading={reading} onClose={onClose} onByKind={onByKind} />
  );
}

/** Reads what it needs (its posture), then the form on what it has now. */
function ChooserBody(
  props: AgentAccessChooserProps & {
    variant: "dialog" | "inline";
    onAreas: () => void;
    onByKind: () => void;
  }
) {
  const t = useT(AGENT_ACCESS_CATALOGS);
  const gov = trpc.agentUsers.governance.useQuery(
    { agentUserId: props.agentUserId ?? "" },
    { enabled: !!props.agentUserId, staleTime: 60_000, retry: false }
  );
  const wrap = (node: ReactNode) =>
    props.variant === "dialog" ? (
      <ModalBody>{node}</ModalBody>
    ) : (
      <div className="flex flex-col gap-5">{node}</div>
    );
  if (props.agentUserId && gov.isLoading)
    return wrap(
      <div
        role="status"
        aria-label={t("chooser.loading")}
        className="h-40 rounded-lg bg-foreground/[0.04] shimmer-pulse"
      />
    );
  if (props.agentUserId && (gov.isError || !gov.data))
    return wrap(
      <ResourceRowError
        message={t("chooser.loadFailed")}
        onRetry={() => void gov.refetch()}
      />
    );
  const stored = (gov.data as { postures?: { pod?: string | null } } | undefined)
    ?.postures?.pod;
  const posture: PostureChoice = isAgentWriteMode(stored)
    ? agentPostureOfWriteMode(stored)
    : null;
  return <ChooserForm {...props} posture={posture} />;
}

function modeOfPosture(posture: PostureChoice): AgentWriteMode {
  return posture ?? "pod-default";
}

function ChooserForm(
  props: AgentAccessChooserProps & {
    variant: "dialog" | "inline";
    posture: PostureChoice;
    onAreas: () => void;
    onByKind: () => void;
  }
) {
  const t = useT(AGENT_ACCESS_CATALOGS);
  const ta = useT(ACCESS_CATALOGS);
  const locale = useConsoleLocale();
  const utils = trpc.useUtils();
  const start = useMemo(
    () => chooserStart(props.grants, props.posture),
    [props.grants, props.posture]
  );
  const [draft, setDraft] = useState<AccessDraft>(start);
  const [customising, setCustomising] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const setGrants = useSetKeyGrants();
  const setPosture = useSetAgentPosture();
  const pending = setGrants.isPending || setPosture.isPending;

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
  const chip =
    draft.where.kind === "all"
      ? t("chooser.where.all")
      : t("chooser.where.only", { spaces: where(draft.where) });

  const pick = pickOf(draft);
  const picks = chooserPicks({ personKey: !!props.personKey });
  const mode = podMode.data?.mode ?? null;
  const asks = alwaysAsks({ posture: draft.posture, podMode: mode });
  const modeWords = podModeWords({ locale });
  const sentence = chooserSentence(start, draft);
  const writes = chooserWrites(start, draft);
  const changed = sentence.kind !== "none";
  const presetName = (p: AccessPick) => t(`chooser.preset.${p}.name`);
  const line =
    sentence.kind === "none"
      ? t("chooser.change.none")
      : sentence.kind === "preset"
        ? t("chooser.change.preset", {
            name: props.name,
            preset: presetName(sentence.pick),
            where: where(sentence.where),
          })
        : sentence.kind === "custom"
          ? t("chooser.change.custom", {
              name: props.name,
              where: where(sentence.where),
            })
          : t("chooser.change.posture", {
              name: props.name,
              mode: writeModeLabel(modeOfPosture(sentence.posture)),
            });

  async function save() {
    if (!changed || pending) return;
    setError(null);
    try {
      if (writes.grants)
        await setGrants.mutateAsync({
          keyId: props.keyId,
          grants: writes.grants,
        });
    } catch (err) {
      if (
        redirectToLoginIfUnauthorized(
          err as { data?: { code?: string | null } | null } | null
        )
      )
        return;
      setError(t("chooser.failed"));
      return;
    }
    try {
      if (writes.posture && props.agentUserId)
        await setPosture.mutateAsync({
          agentUserId: props.agentUserId,
          posture: writes.posture.value,
        });
    } catch (err) {
      if (
        redirectToLoginIfUnauthorized(
          err as { data?: { code?: string | null } | null } | null
        )
      )
        return;
      setError(t("chooser.postureFailed"));
      return;
    } finally {
      void utils.synapAi.status.invalidate();
      void utils.access.forHolder.invalidate();
      void utils.apiKeys.list.invalidate();
      void utils.grantRoles.holders.invalidate();
      if (props.agentUserId)
        void utils.agentUsers.governance.invalidate({
          agentUserId: props.agentUserId,
        });
    }
    addToast({
      title: t("chooser.saved", { name: props.name }),
      color: "default",
    });
    props.onSaved?.();
    props.onClose?.();
  }

  const content = (
    <>
      <p className="flex items-center gap-1.5 text-[12.5px] text-foreground/70">
        <ShieldCheck aria-hidden className="h-3.5 w-3.5 shrink-0" />
        {props.actsFor
          ? t("chooser.who", { person: props.actsFor })
          : t("chooser.who.you")}
      </p>

      <RadioGroup
        label={t("chooser.howMuch")}
        size="sm"
        value={pick ?? ""}
        isDisabled={pending}
        onValueChange={(v) => {
          const next = picks.find((p) => p === v);
          if (next) setDraft(draftOfPick(next, draft.where));
        }}
        description={pick === null ? t("chooser.custom") : undefined}
        data-testid="chooser-presets"
      >
        {picks.map((p) => (
          <Radio
            key={p}
            value={p}
            description={t(`chooser.preset.${p}.line`)}
          >
            {presetName(p)}
            {p === "normal" ? (
              <span className="ml-1.5 text-tiny text-foreground/65">
                {t("chooser.recommended")}
              </span>
            ) : null}
          </Radio>
        ))}
      </RadioGroup>

      <div className="flex flex-col gap-1.5">
        <p className="text-small text-foreground/65">{t("chooser.where")}</p>
        <div>
          <Dropdown>
            <DropdownTrigger>
              <Button
                size="sm"
                radius="md"
                variant="flat"
                isDisabled={pending}
                endContent={<ChevronDown aria-hidden className="h-3.5 w-3.5" />}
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
                ...(spaces.data ?? []).map((w) => ({ id: w.id, name: w.name })),
              ]}
            >
              {(item) => <DropdownItem key={item.id}>{item.name}</DropdownItem>}
            </DropdownMenu>
          </Dropdown>
        </div>
        {spaces.isError ? (
          <p className="text-[12px] text-foreground/65">
            {t("chooser.where.failed")}{" "}
            <Button
              size="sm"
              variant="light"
              radius="md"
              onPress={() => void spaces.refetch()}
            >
              {t("chooser.retry")}
            </Button>
          </p>
        ) : null}
      </div>

      <div className="flex flex-col gap-1.5" data-testid="chooser-asks">
        <p className="text-small text-foreground/65">{t("chooser.asks")}</p>
        <ul className="flex flex-col gap-0.5 text-[12.5px] text-foreground/85">
          {asks.map((a) => (
            <li key={a}>{t(`chooser.asks.${a}`)}</li>
          ))}
        </ul>
        <Link
          href={navHref("settings")}
          className="self-start rounded-sm text-[12px] text-foreground/70 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
        >
          {mode
            ? t("chooser.asks.mode", { mode: modeWords.mode(mode).label })
            : t("chooser.asks.modeUnread")}
        </Link>
      </div>

      <div className="flex flex-col gap-2">
        <div>
          <Button
            size="sm"
            variant="light"
            radius="md"
            aria-expanded={customising}
            onPress={() => setCustomising((c) => !c)}
            className="px-0 text-[12.5px] text-foreground/75"
            data-testid="chooser-customise"
          >
            {customising
              ? t("chooser.customise.hide")
              : t("chooser.customise")}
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
            <CustomiseDoor
              label={t("chooser.customise.byKind")}
              line={t("chooser.customise.byKind.line")}
              onPress={props.onByKind}
            />
            {props.agentUserId ? (
              <WriteModeChoice
                label={t("chooser.customise.posture")}
                value={modeOfPosture(draft.posture)}
                isDisabled={pending}
                onChange={(m) =>
                  setDraft((d) => ({
                    ...d,
                    posture: agentPostureOfWriteMode(m),
                  }))
                }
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
        className="text-[12.5px] text-foreground/85"
        aria-live="polite"
        data-testid="chooser-sentence"
      >
        {line}
      </p>
      {error ? (
        <p role="alert" className="text-[12.5px] text-danger">
          {error}
        </p>
      ) : null}
      <div className="flex justify-end gap-2">
        {props.variant === "dialog" ? (
          <Button
            size="sm"
            variant="flat"
            radius="md"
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
      <ModalFooter className="flex-col items-stretch gap-2">{footer}</ModalFooter>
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
        onPress={onPress}
      >
        {label}
      </Button>
      <span className="text-[12px] text-foreground/65">{line}</span>
    </div>
  );
}
