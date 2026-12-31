"use client";

/**
 * Editing a skill or a rule on its own page (founder, 10–11 Dec 2026: one
 * object, one home): the header's Edit, the ⋯ menu (Turn off, Delete) and
 * the facts' "Change" doors, which open the SAME form on the field they
 * name. A pod admin's doors; anyone else reads the page.
 *
 * Which door the pod takes each edit through, decided by the row:
 *   • an instruction skill, or a rule written as plain words (`form:
 *     "prose"`, `skills.getRule`): `skills.update` (its words are its body;
 *     a prose rule whose name IS its words keeps the two in step);
 *   • a rule the rule loop wrote (`form: "loop"`): `skills.updateRule`, sent
 *     back as the pod read it (draft, what it joins and runs) with only the
 *     words and where changed.
 *
 * A rule's strength and a skill's delivery are fields of this form too. A
 * prose rule's strength has its own door (`skills.updateRule`, sent with its
 * words and place unchanged); only what changed is sent, so a change of
 * delivery alone never re-asks for the words' approval.
 *
 * Where: a rule the loop wrote moves anywhere (its door takes a space); a
 * skill or a prose rule moves between Everywhere and Only me, and a space's
 * own stays in its space (`skills.update` takes no space). Each answer is
 * the pod's: updated, filed for approval, or its refusal in its own words.
 */

import {
  Button,
  Dropdown,
  DropdownItem,
  DropdownMenu,
  DropdownTrigger,
  Input,
  Select,
  SelectItem,
  Textarea,
} from "@heroui/react";
import { MoreHorizontal, Pencil } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import {
  readRuleStrength,
  type RuleStrength,
} from "@synap-core/types/skill-rule";
import { everyTurnSkillFits } from "@synap-core/types/space-brief";
import { resolveActionLabel } from "@synap-core/types/vocabulary";
import { navHref } from "../../../../lib/console-nav";
import { readableError } from "../../../../lib/format";
import { useT } from "../../../../lib/i18n/locale-provider";
import { trpc } from "../../../../lib/trpc";
import { useSetSkillApproved } from "../../../_lib/presence/use-request-doors";
import { ConfirmModal } from "../../components/confirm-modal";
import { FormModal } from "../../components/form-modal";
import { SegmentedChoice } from "../../components/segmented-choice";
import { KNOWHOW_CATALOGS } from "../../../_lib/knowhow/copy";
import {
  agentTypeChoices,
  agentTypesPatch,
  editPlanOf,
  sameWords,
  saveProseRule,
  type EditableRow,
} from "./edit-model";
import {
  everyTurnSetting,
  scopeOf,
  skillReach,
} from "../../../_lib/knowhow/knowhow-model";
import { DeliveryChoice, StrengthChoice } from "./choices";
import { FiledModal } from "./filed-modal";

type WhereChoice = "pod" | "workspace" | "user";

/** Which field a door opened the form on (it takes the focus). */
export type EditField = "words" | "where" | "agents" | "strength" | "reaches";

/** A "Change" door beside a fact: it opens the page's one edit form. */
export function ChangeDoor({
  value,
  onPress,
  href,
}: {
  value: ReactNode;
  /** Opens this page's edit form on the field. */
  onPress?: () => void;
  /** Or the page where the field is set (a space's own skills: its space). */
  href?: string;
}) {
  const t = useT(KNOWHOW_CATALOGS);
  const cls =
    "rounded-sm type-meta text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40";
  return (
    <span className="flex flex-wrap items-center gap-x-2">
      <span>{value}</span>
      {href ? (
        <Link href={href} className={cls}>
          {t("edit.change")}
        </Link>
      ) : (
        <button type="button" onClick={onPress} className={cls}>
          {t("edit.change")}
        </button>
      )}
    </span>
  );
}

export function KnowhowEditForm({
  kind,
  row,
  focus,
  onClose,
}: {
  kind: "skill" | "rule";
  row: EditableRow;
  focus: EditField;
  onClose: () => void;
}) {
  const t = useT(KNOWHOW_CATALOGS);
  const utils = trpc.useUtils();
  const spaces = trpc.workspaces.list.useQuery(undefined, {
    staleTime: 60_000,
    retry: false,
  });
  // The same read `RuleBody` makes: which form the rule is, and what to send
  // back unchanged. NOT_FOUND = a rule known by its slug only: plain words.
  const rule = trpc.skills.getRule.useQuery(
    {
      id: row.id,
      ...(row.workspaceId ? { workspaceId: row.workspaceId } : {}),
    },
    { enabled: kind === "rule", retry: false }
  );
  const ruleRead =
    kind !== "rule"
      ? null
      : rule.data
        ? {
            form: rule.data.rule.form,
            intent: rule.data.rule.rule.intent,
            draft: rule.data.rule.rule.draft === true,
            factSkillId: rule.data.rule.rule.factSkillId ?? null,
            automationIds: rule.data.divergence.behaviours
              .filter((b) => b.status !== "missing")
              .map((b) => b.automationId),
          }
        : rule.error?.data?.code === "NOT_FOUND"
          ? "words-only"
          : null;
  const plan = editPlanOf(kind, row, ruleRead);

  const [name, setName] = useState(row.name);
  const [words, setWords] = useState<string | null>(null);
  const [where, setWhere] = useState<WhereChoice>(scopeOf(row));
  const [spaceId, setSpaceId] = useState<string | null>(row.workspaceId);
  const startTypes = (row.agentTypes ?? []).filter(Boolean);
  const [allAgents, setAllAgents] = useState(startTypes.length === 0);
  const [agentTypes, setAgentTypes] = useState<string[]>(startTypes);
  // Which agents: a skill's, offered from the pod's agents (one per type).
  const agents = trpc.agentUsers.list.useQuery(
    { includeComputers: false },
    { enabled: kind === "skill", staleTime: 30_000, retry: false }
  );
  const typeChoices = agentTypeChoices(agents.data ?? [], startTypes);
  // A rule known by its `rules/` slug alone has no strength door.
  const storedStrength =
    kind === "rule" && ruleRead !== null && ruleRead !== "words-only"
      ? readRuleStrength(row.metadata)
      : null;
  const [pickedStrength, setStrength] = useState<RuleStrength | null>(null);
  const strength = pickedStrength ?? storedStrength;
  const strengthChanged = strength !== storedStrength;
  const storedEveryTurn = everyTurnSetting(row.metadata);
  const [everyTurn, setEveryTurn] = useState(storedEveryTurn);
  const bySpace =
    kind === "skill" && skillReach(row, spaces.data ?? []).bySpace;
  const [error, setError] = useState<string | null>(null);
  /** What was filed for approval, said in place of the form; null = nothing. */
  const [filed, setFiled] = useState<string | null>(null);
  const shownWords = words ?? plan?.words ?? "";

  const reread = () =>
    Promise.all([
      utils.skills.get.invalidate({ id: row.id }),
      utils.skills.getRule.invalidate(),
      utils.skills.list.invalidate(),
      utils.knowhow.reachesNow.invalidate({ skillId: row.id }),
    ]);
  const done = async (result: { status: string; reason?: string }) => {
    if (result.status === "updated") {
      await reread();
      onClose();
    } else if (result.status === "proposed") setFiled(t("edit.proposed"));
    else setError(result.reason || t("edit.failed"));
  };
  const fail = (err: { message: string }) =>
    setError(readableError(err.message) ?? t("edit.failed"));
  const update = trpc.skills.update.useMutation({
    onSuccess: done,
    onError: fail,
  });
  const updateRule = trpc.skills.updateRule.useMutation({
    onSuccess: done,
    onError: fail,
  });

  // A prose rule saved with its strength is two writes: neither may close the
  // form on its own answer.
  const proseWords = trpc.skills.update.useMutation();
  const proseStrength = trpc.skills.updateRule.useMutation();

  const pending =
    update.isPending ||
    updateRule.isPending ||
    proseWords.isPending ||
    proseStrength.isPending;
  const canSubmit =
    plan !== null &&
    shownWords.trim().length > 0 &&
    (kind === "rule" || name.trim().length > 0) &&
    (where !== "workspace" || spaceId !== null) &&
    (kind !== "skill" || allAgents || agentTypes.length > 0);

  const typesPatch = agentTypesPatch(startTypes, allAgents, agentTypes);
  const tooLong =
    kind === "skill" &&
    !everyTurnSkillFits({
      name,
      description: row.description,
      body: shownWords,
    });
  const submit = async () => {
    if (!plan) return;
    setError(null);
    const nextWords = shownWords.trim();
    if (plan.door === "rule") {
      updateRule.mutate({
        id: row.id,
        intent: nextWords,
        scope:
          where === "workspace" && spaceId
            ? { kind: "workspace" as const, workspaceId: spaceId }
            : { kind: where === "user" ? ("user" as const) : ("pod" as const) },
        draft: plan.draft,
        ...(plan.factSkillId ? { factSkillId: plan.factSkillId } : {}),
        automationIds: [...plan.automationIds],
        ...(strength ? { strength } : {}),
      });
      return;
    }
    const patch = {
      // Only what changed: a body sent back re-asks its approval.
      ...(nextWords !== plan.words.trim() ? { body: nextWords } : {}),
      // A skill's name is its own field; a prose rule whose name is its
      // words keeps the two in step (its title IS the rule).
      ...(kind === "skill"
        ? name.trim() !== row.name
          ? { name: name.trim() }
          : {}
        : nextWords !== plan.words.trim() && sameWords(row.name, plan.words)
          ? { name: nextWords.slice(0, 255) }
          : {}),
      ...(plan.whereChoices.length > 1 && where !== scopeOf(row)
        ? { scope: where === "user" ? ("user" as const) : ("pod" as const) }
        : {}),
      ...(kind === "skill" && typesPatch !== undefined
        ? { agentTypes: typesPatch }
        : {}),
      ...(kind === "skill" && !bySpace && everyTurn !== storedEveryTurn
        ? { everyTurn: everyTurn && !tooLong }
        : {}),
    };
    if (strengthChanged && strength && rule.data) {
      let outcome;
      try {
        outcome = await saveProseRule({
          stored: rule.data.rule.rule,
          patch,
          saveWords: () => proseWords.mutateAsync({ id: row.id, ...patch }),
          saveStrength: ({ intent, scope }) =>
            proseStrength.mutateAsync({
              id: row.id,
              intent,
              scope,
              automationIds: [],
              strength,
            }),
        });
      } catch (err) {
        return fail(err as { message: string }); // Nothing was saved.
      }
      if (outcome.status === "refused") {
        const why =
          (outcome.reason && readableError(outcome.reason)) || t("edit.failed");
        if (!outcome.wordsSaved) return setError(why);
        await reread();
        return setError(t("edit.strengthRefused", { reason: why }));
      }
      if (outcome.status === "updated") return void done(outcome);
      if (outcome.wordsSaved) await reread();
      return setFiled(
        outcome.what === "all"
          ? t("edit.proposed")
          : outcome.what === "strength"
            ? t("edit.strengthProposed")
            : t("edit.strengthNotFiled")
      );
    }
    if (Object.keys(patch).length === 0) onClose();
    else update.mutate({ id: row.id, ...patch });
  };

  const title = kind === "skill" ? t("edit.skill.title") : t("edit.rule.title");
  if (filed) {
    return <FiledModal title={title} message={filed} onClose={onClose} />;
  }

  const choices = plan?.whereChoices ?? [];
  const whereLabel: Record<WhereChoice, string> = {
    pod: t("where.everywhere"),
    workspace: t("where.space"),
    user: t("where.onlyYou"),
  };
  return (
    <FormModal
      title={title}
      submitLabel={t("edit.save")}
      isPending={pending}
      canSubmit={canSubmit}
      error={
        error ??
        (kind === "rule" && rule.isError && ruleRead === null
          ? t("rule.failed")
          : null)
      }
      onSubmit={() => void submit()}
      onClose={onClose}
    >
      {kind === "skill" && (
        <Input
          label={t("create.name")}
          labelPlacement="outside"
          value={name}
          onValueChange={setName}
          size="sm"
          radius="md"
          variant="bordered"
          maxLength={255}
        />
      )}
      <Textarea
        label={
          kind === "skill" ? t("create.skill.words") : t("create.rule.words")
        }
        labelPlacement="outside"
        value={shownWords}
        onValueChange={setWords}
        minRows={kind === "skill" ? 6 : 2}
        size="sm"
        radius="md"
        variant="bordered"
        isDisabled={plan === null}
        autoFocus={focus === "words"}
      />
      {choices.length > 1 ? (
        <div className="flex flex-col gap-1.5">
          <span className="type-meta text-foreground">{t("create.where")}</span>
          <SegmentedChoice
            radio
            ariaLabel={t("create.where")}
            active={where}
            onSelect={setWhere}
            options={choices.map((key) => ({ key, label: whereLabel[key] }))}
          />
        </div>
      ) : (
        // A space's own skill stays in its space: said, never a dead control.
        focus === "where" &&
        row.scope === "workspace" && (
          <p className="type-meta text-foreground/65">{t("edit.whereFixed")}</p>
        )
      )}
      {where === "workspace" && choices.includes("workspace") && (
        <Select
          label={t("create.where.space")}
          labelPlacement="outside"
          size="sm"
          radius="md"
          variant="bordered"
          isLoading={spaces.isLoading}
          errorMessage={spaces.isError ? t("create.spacesFailed") : undefined}
          isInvalid={spaces.isError}
          selectedKeys={spaceId ? [spaceId] : []}
          onSelectionChange={(keys) => {
            const first = [...(keys as Set<string>)][0];
            setSpaceId(first ?? null);
          }}
        >
          {(spaces.data ?? []).map((s) => (
            <SelectItem key={s.id}>{s.name}</SelectItem>
          ))}
        </Select>
      )}
      {strength && (
        <StrengthChoice
          value={strength}
          onChange={setStrength}
          autoFocus={focus === "strength"}
        />
      )}
      {kind === "skill" &&
        (bySpace ? (
          <p className="type-meta text-foreground/65">{t("reach.bySpace")}</p>
        ) : (
          <DeliveryChoice
            everyTurn={everyTurn}
            onChange={setEveryTurn}
            tooLong={tooLong}
            autoFocus={focus === "reaches"}
          />
        ))}
      {kind === "skill" && (
        <div className="flex flex-col gap-1.5">
          <span className="type-meta text-foreground">{t("fact.agents")}</span>
          <SegmentedChoice
            radio
            ariaLabel={t("fact.agents")}
            active={allAgents ? "every" : "some"}
            onSelect={(key) => setAllAgents(key === "every")}
            options={[
              { key: "every", label: t("agents.every") },
              { key: "some", label: t("agents.some") },
            ]}
          />
          {!allAgents && (
            <Select
              aria-label={t("agents.pick")}
              selectionMode="multiple"
              size="sm"
              radius="md"
              variant="bordered"
              autoFocus={focus === "agents"}
              isLoading={agents.isLoading}
              isInvalid={agents.isError}
              errorMessage={agents.isError ? t("agents.listFailed") : undefined}
              selectedKeys={new Set(agentTypes)}
              onSelectionChange={(keys) =>
                setAgentTypes([...(keys as Set<string>)].map(String))
              }
            >
              {typeChoices.map((c) => (
                <SelectItem key={c.agentType}>{c.label}</SelectItem>
              ))}
            </Select>
          )}
        </div>
      )}
    </FormModal>
  );
}

/**
 * The header's doors for a pod admin: Edit, and the ⋯ menu (Turn off when it
 * is on, Delete), each confirmed. Turning off asks no proof (the pod gates
 * only the yes); Delete is the pod's call (deleted, or filed for approval).
 */
export function KnowhowHeaderDoors({
  kind,
  id,
  name,
  approved,
  onEdit,
}: {
  kind: "skill" | "rule";
  id: string;
  name: string;
  approved: boolean;
  onEdit: () => void;
}) {
  const t = useT(KNOWHOW_CATALOGS);
  const router = useRouter();
  const utils = trpc.useUtils();
  const [dialog, setDialog] = useState<"off" | "delete" | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const close = () => {
    setDialog(null);
    setNote(null);
  };
  const turnOff = useSetSkillApproved(undefined, {
    onSuccess: async () => {
      close();
      await Promise.all([
        utils.skills.get.invalidate({ id }),
        utils.skills.list.invalidate(),
        utils.knowhow.reachesNow.invalidate({ skillId: id }),
        utils.knowhow.overview.invalidate(),
      ]);
    },
    onError: (err) => setNote(readableError(err.message) ?? t("edit.failed")),
  });
  // Filed once: asking again shows that state, never a second request.
  const [deleteFiled, setDeleteFiled] = useState(false);
  const remove = trpc.skills.delete.useMutation({
    onSuccess: async (result) => {
      if (result.status === "proposed") {
        setDeleteFiled(true);
        return;
      }
      await utils.skills.list.invalidate();
      router.push(navHref(kind === "rule" ? "rules" : "skills"));
    },
    onError: (err) => setNote(readableError(err.message) ?? t("edit.failed")),
  });
  const more = t("edit.more", { name });
  const del = resolveActionLabel("delete");
  return (
    <>
      <Button
        size="sm"
        radius="md"
        variant="flat"
        startContent={<Pencil className="h-3.5 w-3.5" aria-hidden />}
        onPress={onEdit}
      >
        {t("edit.edit")}
      </Button>
      <Dropdown placement="bottom-end">
        <DropdownTrigger>
          <Button
            size="sm"
            radius="md"
            variant="light"
            isIconOnly
            aria-label={more}
          >
            <MoreHorizontal className="h-4 w-4" aria-hidden />
          </Button>
        </DropdownTrigger>
        <DropdownMenu
          aria-label={more}
          onAction={(key) => setDialog(key === "off" ? "off" : "delete")}
        >
          {[
            ...(approved
              ? [<DropdownItem key="off">{t("edit.turnOff")}</DropdownItem>]
              : []),
            <DropdownItem key="delete" className="text-danger" color="danger">
              {del}
            </DropdownItem>,
          ]}
        </DropdownMenu>
      </Dropdown>
      <ConfirmModal
        isOpen={dialog === "off"}
        onClose={close}
        onConfirm={() => turnOff.mutate({ id, approved: false })}
        title={t("edit.turnOffTitle", { name })}
        consequence={
          kind === "rule" ? t("edit.turnOffRule") : t("edit.turnOffSkill")
        }
        confirmLabel={t("edit.turnOff")}
        confirmColor="primary"
        isPending={turnOff.isPending}
      >
        {note && <p className="type-meta text-status-down">{note}</p>}
      </ConfirmModal>
      {dialog === "delete" && deleteFiled && (
        <FiledModal
          title={t("edit.deleteTitle", { name })}
          message={t("edit.deleteProposed")}
          onClose={close}
        />
      )}
      <ConfirmModal
        isOpen={dialog === "delete" && !deleteFiled}
        onClose={close}
        onConfirm={() => remove.mutate({ id })}
        title={t("edit.deleteTitle", { name })}
        consequence={
          kind === "rule" ? t("edit.deleteRule") : t("edit.deleteSkill")
        }
        confirmLabel={del}
        confirmColor="danger"
        isPending={remove.isPending}
      >
        {note && <p className="type-meta text-status-down">{note}</p>}
      </ConfirmModal>
    </>
  );
}
