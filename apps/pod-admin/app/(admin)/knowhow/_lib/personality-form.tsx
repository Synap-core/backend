"use client";

/**
 * A personality, written or edited (`personalities.upsert`): its name, what it
 * is for, its words, the skills it loads and the rules it brings. A signed-in
 * person writes their own; a pod admin also writes everyone's. It never
 * changes access, so nothing here offers to.
 *
 * `only` opens it on one of its two pickers (the personality page's "Add" on
 * "Skills it loads" or "Rules it brings"): same write, the rest sent as read.
 */

import { Input, Select, SelectItem, Textarea } from "@heroui/react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { isRuleSkill } from "@synap-core/types/skill-rule";
import { readableError } from "../../../../lib/format";
import { useT } from "../../../../lib/i18n/locale-provider";
import { trpc } from "../../../../lib/trpc";
import { KNOWHOW_CATALOGS } from "../../../_lib/knowhow/copy";
import {
  personalityHref,
  type KnowhowSkillSource,
} from "../../../_lib/knowhow/knowhow-model";
import { FormModal } from "../../components/form-modal";
import { SegmentedChoice } from "../../components/segmented-choice";
import { useConsoleRole } from "../../components/side-nav-role";
import { useAllSkills } from "../../tools/_lib/use-all-skills";
import {
  newPersonalitySlug,
  pickedIds,
  refsToSend,
  type EditablePersonality,
} from "./personality-model";

export function PersonalityForm({
  personality,
  only,
  onClose,
}: {
  /** Absent: a new one. */
  personality?: EditablePersonality;
  /** An existing one, edited on that picker alone. */
  only?: "skills" | "rules";
  onClose: () => void;
}) {
  const t = useT(KNOWHOW_CATALOGS);
  const role = useConsoleRole();
  const router = useRouter();
  const utils = trpc.useUtils();
  const skills = useAllSkills();
  // Every ref in use, archived ones too: a new one must not write over any.
  const all = trpc.personalities.list.useQuery(
    { includeArchived: true },
    { enabled: !personality, retry: false }
  );
  const [name, setName] = useState(personality?.name ?? "");
  const [description, setDescription] = useState(
    personality?.description ?? ""
  );
  const [instructions, setInstructions] = useState(
    personality?.instructions ?? ""
  );
  const [scope, setScope] = useState(personality?.scope ?? "person");
  const [picked, setPicked] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const known = (skills.skills ?? []) as readonly KnowhowSkillSource[];
  const chosen = picked ?? pickedIds(personality?.skills ?? [], known);
  const groups = [
    {
      key: "skills",
      label: t("personality.pickSkills"),
      rows: known.filter((s) => s.kind === "instruction" && !isRuleSkill(s)),
    },
    {
      key: "rules",
      label: t("personality.pickRules"),
      rows: known.filter(isRuleSkill),
    },
  ].filter((group) => !only || group.key === only);

  const save = trpc.personalities.upsert.useMutation({
    onSuccess: async (result) => {
      await Promise.all([
        utils.personalities.list.invalidate(),
        utils.personalities.get.invalidate(),
        // What a personality holds changes how it is delivered.
        utils.knowhow.overview.invalidate(),
      ]);
      onClose();
      if (!personality && result.personality)
        router.push(personalityHref(result.personality.slug));
    },
    onError: (err) =>
      setError(readableError(err.message) ?? t("personality.saveFailed")),
  });

  type Upsert = Parameters<typeof save.mutate>[0];
  const ready =
    skills.skills !== null && (personality ? true : all.data !== undefined);
  const submit = () => {
    setError(null);
    save.mutate({
      slug:
        personality?.slug ??
        newPersonalitySlug(
          name,
          (all.data?.personalities ?? []).map((p) => p.slug)
        ),
      name: name.trim(),
      description: description.trim() || null,
      instructions,
      skills: refsToSend(personality?.skills ?? [], chosen, known),
      scope,
      // Not shown here, so sent back as read: the upsert replaces the row.
      icon: personality?.icon ?? null,
      contextRefs: (personality?.contextRefs ?? []) as Upsert["contextRefs"],
      toolEmphasis: [...(personality?.toolEmphasis ?? [])],
      modelTier: (personality?.modelTier ?? null) as Upsert["modelTier"],
    });
  };

  return (
    <FormModal
      title={
        only
          ? groups[0]!.label
          : personality
            ? t("personality.edit.title")
            : t("personality.new")
      }
      submitLabel={personality ? t("edit.save") : t("create.save")}
      isPending={save.isPending}
      canSubmit={ready && name.trim().length > 0}
      error={
        error ??
        (skills.isError
          ? t("skills.failed")
          : all.isError
            ? t("personalities.failed")
            : null)
      }
      onSubmit={submit}
      onClose={onClose}
    >
      {!only && (
        <>
          <Input
            label={t("create.name")}
            labelPlacement="outside"
            value={name}
            onValueChange={setName}
            size="sm"
            radius="md"
            variant="bordered"
            maxLength={200}
            autoFocus
          />
          <Input
            label={t("personality.purpose")}
            labelPlacement="outside"
            value={description}
            onValueChange={setDescription}
            size="sm"
            radius="md"
            variant="bordered"
            maxLength={300}
          />
          <Textarea
            label={t("personality.words")}
            labelPlacement="outside"
            placeholder={t("personality.instructions.hint")}
            value={instructions}
            onValueChange={setInstructions}
            minRows={5}
            size="sm"
            radius="md"
            variant="bordered"
          />
        </>
      )}
      {groups.map((group) => (
        <Select
          key={group.key}
          label={group.label}
          labelPlacement="outside"
          selectionMode="multiple"
          size="sm"
          radius="md"
          variant="bordered"
          isLoading={skills.isLoading}
          selectedKeys={
            new Set(chosen.filter((id) => group.rows.some((s) => s.id === id)))
          }
          onSelectionChange={(keys) => {
            const inGroup = new Set(group.rows.map((s) => s.id));
            setPicked([
              ...chosen.filter((id) => !inGroup.has(id)),
              ...[...(keys as Set<string>)].map(String),
            ]);
          }}
        >
          {group.rows.map((s) => (
            <SelectItem key={s.id}>{s.name}</SelectItem>
          ))}
        </Select>
      ))}
      {/* Whose it is, chosen once, at the start. */}
      {!personality && role === "admin" && (
        <div className="flex flex-col gap-1.5">
          <span className="text-[12.5px] text-foreground">
            {t("personality.who")}
          </span>
          <SegmentedChoice
            radio
            ariaLabel={t("personality.who")}
            active={scope}
            onSelect={setScope}
            options={[
              { key: "person", label: t("where.onlyYou") },
              { key: "pod", label: t("personality.everyone") },
            ]}
          />
        </div>
      )}
    </FormModal>
  );
}
