"use client";

/**
 * Know-how's New (founder, 10–11 Dec 2026): ONE button that opens a picker,
 * skill, rule or personality, then ONE short form, and the person lands on
 * the new object's own page. No wizard.
 *
 *   • A skill: `skills.create` (kind `instruction`), through the presence
 *     door that asks no proof (`useCreateSkillUnproved`): where the pod asks
 *     a proof to create a skill ON, it is born off, and its page's "Read and
 *     turn on" turns it on with the proof.
 *   • A rule: `skills.createRule` with its words (`intent`) and where; the
 *     pod's gate answers created, proposed (filed for approval: Requests) or
 *     denied (its reason, shown in the form).
 *
 * Where: Everywhere (pod-wide; the pod refuses it to a reader without the
 * authority, in its own words), one space, or only you.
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
import { ChevronDown, Plus } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { readableError } from "../../../../lib/format";
import { useT } from "../../../../lib/i18n/locale-provider";
import { trpc } from "../../../../lib/trpc";
import { everyTurnSkillFits } from "@synap-core/types/space-brief";
import type { RuleStrength } from "@synap-core/types/skill-rule";
import { useCreateSkillUnproved } from "../../../_lib/presence/use-request-doors";
import { FormModal } from "../../components/form-modal";
import { SegmentedChoice } from "../../components/segmented-choice";
import { KNOWHOW_CATALOGS } from "../../../_lib/knowhow/copy";
import {
  PersonalityIcon,
  RuleIcon,
  SkillIcon,
} from "../../../_lib/knowhow/knowhow-parts";
import { knowhowHref } from "../../../_lib/knowhow/knowhow-model";
import { DeliveryChoice, StrengthChoice } from "./choices";
import { FiledModal } from "./filed-modal";
import { PersonalityForm } from "./personality-form";

type NewKind = "skill" | "rule";
type PickedKind = NewKind | "personality";
type WhereChoice = "pod" | "workspace" | "user";

export function KnowhowNewButton({ only }: { only?: NewKind }) {
  const t = useT(KNOWHOW_CATALOGS);
  const [open, setOpen] = useState<PickedKind | null>(null);
  const trigger = (
    <Button
      size={only ? "sm" : "md"}
      color="primary"
      radius="md"
      startContent={<Plus className="h-4 w-4" aria-hidden />}
      endContent={
        only ? undefined : <ChevronDown className="h-3.5 w-3.5" aria-hidden />
      }
      aria-label={only ? undefined : t("new.aria")}
      onPress={only ? () => setOpen(only) : undefined}
    >
      {only === "skill"
        ? t("skills.write")
        : only === "rule"
          ? t("rules.write")
          : t("new")}
    </Button>
  );
  return (
    <>
      {only ? (
        trigger
      ) : (
        <Dropdown placement="bottom-end">
          <DropdownTrigger>{trigger}</DropdownTrigger>
          <DropdownMenu
            aria-label={t("new.aria")}
            onAction={(key) => setOpen(String(key) as PickedKind)}
          >
            <DropdownItem
              key="skill"
              startContent={<SkillIcon className="h-4 w-4" aria-hidden />}
              description={t("new.skill.hint")}
            >
              {t("new.skill")}
            </DropdownItem>
            <DropdownItem
              key="rule"
              startContent={<RuleIcon className="h-4 w-4" aria-hidden />}
              description={t("new.rule.hint")}
            >
              {t("new.rule")}
            </DropdownItem>
            <DropdownItem
              key="personality"
              startContent={<PersonalityIcon className="h-4 w-4" aria-hidden />}
              description={t("new.personality.hint")}
            >
              {t("new.personality")}
            </DropdownItem>
          </DropdownMenu>
        </Dropdown>
      )}
      {open === "personality" ? (
        <PersonalityForm onClose={() => setOpen(null)} />
      ) : (
        open && <CreateForm kind={open} onClose={() => setOpen(null)} />
      )}
    </>
  );
}

function CreateForm({ kind, onClose }: { kind: NewKind; onClose: () => void }) {
  const t = useT(KNOWHOW_CATALOGS);
  const router = useRouter();
  const utils = trpc.useUtils();
  const spaces = trpc.workspaces.list.useQuery(undefined, {
    staleTime: 60_000,
    retry: false,
  });
  const [name, setName] = useState("");
  const [words, setWords] = useState("");
  const [where, setWhere] = useState<WhereChoice>("pod");
  const [spaceId, setSpaceId] = useState<string | null>(null);
  const [strength, setStrength] = useState<RuleStrength>("guidance");
  const [everyTurn, setEveryTurn] = useState(false);
  const tooLong =
    kind === "skill" && !everyTurnSkillFits({ name, body: words });
  const [error, setError] = useState<string | null>(null);
  const [proposed, setProposed] = useState(false);

  const scope =
    where === "workspace" && spaceId
      ? { kind: "workspace" as const, workspaceId: spaceId }
      : where === "user"
        ? { kind: "user" as const }
        : { kind: "pod" as const };

  const landed = async (id: string, objectKind: NewKind) => {
    await utils.skills.list.invalidate();
    await utils.knowhow.overview.invalidate();
    // A person on this page is a pod admin: the object's home.
    router.push(knowhowHref("admin", objectKind, id));
  };

  const createSkill = useCreateSkillUnproved({
    onSuccess: (result) => {
      if (result.status === "created") void landed(result.id, "skill");
      else setProposed(true);
    },
    onError: (err) =>
      setError(readableError(err.message) ?? t("create.failed")),
  });
  const createRule = trpc.skills.createRule.useMutation({
    onSuccess: (result) => {
      if (result.status === "created") void landed(result.ruleId, "rule");
      else if (result.status === "proposed") setProposed(true);
      else setError(result.reason || t("create.failed"));
    },
    onError: (err) =>
      setError(readableError(err.message) ?? t("create.failed")),
  });

  const pending = createSkill.isPending || createRule.isPending;
  const canSubmit =
    words.trim().length > 0 &&
    (kind === "rule" || name.trim().length > 0) &&
    (where !== "workspace" || spaceId !== null);

  const submit = () => {
    setError(null);
    if (kind === "skill") {
      void createSkill.mutateAsync({
        name: name.trim(),
        body: words.trim(),
        kind: "instruction",
        scope: scope.kind,
        ...(everyTurn && !tooLong ? { everyTurn: true } : {}),
        ...(scope.kind === "workspace"
          ? { workspaceId: scope.workspaceId }
          : {}),
      });
    } else {
      createRule.mutate({ intent: words.trim(), scope, strength });
    }
  };

  if (proposed) {
    return (
      <FiledModal
        title={
          kind === "skill" ? t("create.skill.title") : t("create.rule.title")
        }
        message={t("create.proposed")}
        onClose={onClose}
      />
    );
  }

  return (
    <FormModal
      title={
        kind === "skill" ? t("create.skill.title") : t("create.rule.title")
      }
      submitLabel={t("create.save")}
      isPending={pending}
      canSubmit={canSubmit}
      error={error}
      onSubmit={submit}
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
          autoFocus
          maxLength={255}
        />
      )}
      <Textarea
        label={
          kind === "skill" ? t("create.skill.words") : t("create.rule.words")
        }
        labelPlacement="outside"
        placeholder={
          kind === "skill"
            ? t("create.skill.wordsHint")
            : t("create.rule.wordsHint")
        }
        value={words}
        onValueChange={setWords}
        minRows={kind === "skill" ? 5 : 2}
        size="sm"
        radius="md"
        variant="bordered"
        autoFocus={kind === "rule"}
      />
      <div className="flex flex-col gap-1.5">
        <span className="text-[12.5px] text-foreground">
          {t("create.where")}
        </span>
        <SegmentedChoice
          radio
          ariaLabel={t("create.where")}
          active={where}
          onSelect={setWhere}
          options={[
            { key: "pod", label: t("where.everywhere") },
            { key: "workspace", label: t("where.space") },
            { key: "user", label: t("where.onlyYou") },
          ]}
        />
      </div>
      {/* The next choice appears only once the previous one asks for it
          (rules/ui-composition §12). */}
      {where === "workspace" && (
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
      {kind === "skill" ? (
        <DeliveryChoice
          everyTurn={everyTurn}
          onChange={setEveryTurn}
          tooLong={tooLong}
        />
      ) : (
        <StrengthChoice value={strength} onChange={setStrength} />
      )}
    </FormModal>
  );
}
