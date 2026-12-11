"use client";

/**
 * One skill, its own page — drawn by `/open/skill/:id`, the page a Tools row
 * (Instructions, Code) opens. It answers what Tools promises of every tool:
 * is it on, and what did it do.
 *
 * Read: `skills.get` in every space the reader can see (`allSpaces`: the page
 * is reached by id alone), user-floored, NOT_FOUND for one they cannot see.
 *
 *   • On or off is THE mark (`approvedStatus`, the Tools row's). An instruction
 *     that is off is turned on here, after its instructions are read whole in
 *     the confirmation (`skills.setApproved`; the pod re-checks the space
 *     owner or pod admin gate and its refusal stays in the dialog). Any other
 *     skill has a reach the pod reads server-side, which this page does not
 *     carry: it is turned on in the app.
 *   • An INSTRUCTION does not run: an agent reads it when it applies, and the
 *     pod records no such read (`GET /agent-skills/executable` and MCP
 *     `synap_load_skill` only read). So the page says it has no history and
 *     why, never an empty history that would read as "never used".
 *   • A code, declarative or builtin skill runs: its runs (`ToolRuns`).
 *   • An instruction skill and a rule are Know-how's (founder, 10–11 Dec
 *     2026): their facts, rail and rule body are Know-how's parts
 *     (`(admin)/knowhow/_lib/object-parts.tsx`): where it applies, how it
 *     reaches an agent, the rules and personalities around a skill; the
 *     skill a rule joins and the automations it runs. Their slug is a
 *     detail (Advanced), never a fact on the face.
 *   • A change waiting on it (a skill or rule update) is drawn here, in place
 *     of its body, and decided here (`ProposedChangesDoor`, the door the
 *     document, entity and session pages draw): a request about it opens on
 *     this page (`proposalOpenPath`, `?change=`). The approval is bound to
 *     the revision the page drew (`DecisionBar` sends `expectedRevision`).
 */

import { Button } from "@heroui/react";
import { useState } from "react";
import {
  buildObjectActionTitle,
  humanizeToken,
  resolveActionLabel,
  resolveObjectNoun,
} from "@synap-core/types/vocabulary";
import { trpc } from "../../../../lib/trpc";
import { skillObjectKind } from "@synap-core/types/skill-rule";
import { useSetSkillApproved } from "../../presence/use-request-doors";
import { formatRelative, readableError } from "../../../../lib/format";
import { ExitLink } from "../../../../lib/exit-link";
import { openIn } from "../../../../lib/open-in";
import { useT } from "../../../../lib/i18n/locale-provider";
import { ConfirmModal } from "../../../(admin)/components/confirm-modal";
import { ProposedObject } from "../../../proposal/[id]/ProposedObject";
import { objectLayerOf } from "../../../proposal/[id]/proposed-object-model";
import { TOOLS_CATALOGS } from "../../../(admin)/tools/_lib/copy";
import { KNOWHOW_CATALOGS } from "../../../(admin)/knowhow/_lib/copy";
import {
  RuleBody,
  SkillRail,
  ruleFacts,
  skillFacts,
} from "../../../(admin)/knowhow/_lib/object-parts";
import { skillRow } from "../../../(admin)/tools/_lib/skills-model";
import { approvedStatus } from "../../../(admin)/tools/_lib/tool-status";
import { toolWhere } from "../../../(admin)/tools/_lib/tools-model";
import { actionLabelFor } from "../../../(admin)/tools/_lib/tool-runs-model";
import { ContentBody } from "../content/content-block";
import { prepareContent } from "../content/markdown-model";
import { couldNotLoad, loadFailure } from "../load-failure";
import { useReauthOnUnauthorized } from "../use-reauth";
import type { ObjectFrame } from "./object-frame";
import { ToolRuns } from "./tool-runs";
import {
  ProposedChangesDoor,
  useProposedChanges,
} from "../proposed/proposed-changes";

const NO_VERBS = actionLabelFor([]);

export function SkillObject({
  id,
  frame,
  knowhow: knownAs,
}: {
  id: string;
  frame: ObjectFrame;
  /**
   * What the console route already knows it opens (Know-how's Skills or
   * Rules), so loading and a failed read say "skill" or "rule", never
   * "tool". The loaded row still decides the page (`skillObjectKind`).
   */
  knowhow?: "skill" | "rule";
}) {
  const t = useT(TOOLS_CATALOGS);
  const k = useT(KNOWHOW_CATALOGS);
  const utils = trpc.useUtils();
  const query = trpc.skills.get.useQuery(
    { id, allSpaces: true },
    { retry: false }
  );
  // The changes waiting on it, drawn and decided on this page; once one
  // lands, the skill is read again.
  const proposed = useProposedChanges(id, {
    onLanded: () => {
      void utils.skills.get.invalidate({ id });
      void utils.skills.list.invalidate();
    },
  });
  const workspaceId = query.data?.skill.workspaceId ?? null;
  const spaces = trpc.workspaces.list.useQuery(undefined, {
    enabled: Boolean(workspaceId),
    retry: false,
  });
  const [confirming, setConfirming] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  // With the proof of presence: turning a verb ON is setup (W3).
  const setApproved = useSetSkillApproved(
    query.data?.skill.name
      ? buildObjectActionTitle({
          action: "turn_on",
          objectKind: "skill",
          objectName: query.data.skill.name,
        })
      : null,
    {
      onSuccess: async () => {
        // The page stays: its mark turns to On, which is the whole receipt.
        setConfirming(false);
        setRefusal(null);
        await Promise.all([
          utils.skills.get.invalidate({ id }),
          utils.skills.list.invalidate(),
        ]);
      },
      onError: (err) => {
        // The pod's own words: who may turn it on is its call, not this page's.
        setRefusal(readableError(err.message) ?? t("skill.notTurnedOn"));
      },
    }
  );
  useReauthOnUnauthorized(query.error, setApproved.error);

  // The noun of a page not loaded yet: Know-how's, else Tools'.
  const pendingNoun =
    knownAs === "rule"
      ? resolveObjectNoun("rule")
      : knownAs === "skill"
        ? k("noun.skill")
        : "Tool";
  if (query.isLoading)
    return frame.loading(
      knownAs === "rule"
        ? k("loading.rule")
        : knownAs === "skill"
          ? k("loading.skill")
          : t("loading")
    );
  const skill = query.data?.skill;
  const fail = loadFailure(query.error, pendingNoun);
  if (fail || !skill) {
    return frame.failure({
      kind: "skill",
      id,
      failure: fail ?? couldNotLoad(pendingNoun),
    });
  }

  const instruction = skill.kind === "instruction";
  // A rule is pushed into the work it scopes, never a Tool (founder, 19 Nov
  // 2026): its page names it a Rule (`@synap-core/types/skill-rule`, the
  // predicate the Tools and Rules lists and the proposal titles read).
  const objectKind = skillObjectKind(skill);
  const row = skillRow(skill);
  const spaceName = (wsId: string) =>
    (spaces.data ?? []).find((s) => s.id === wsId)?.name;
  const turnOn = resolveActionLabel("turn_on");

  const primaryAction =
    !skill.approved && row.turnOn === "here" ? (
      <Button
        size="sm"
        color="primary"
        radius="md"
        onPress={() => {
          setRefusal(null);
          setConfirming(true);
        }}
      >
        {t("skill.readAndTurnOn")}
      </Button>
    ) : undefined;

  // Know-how's objects: an instruction skill, or a rule (whatever its kind).
  const knowhow = objectKind === "rule" ? "rule" : instruction ? "skill" : null;
  const body = skill.body?.trim();
  const instructionsSection = instruction && (
    <section className="flex flex-col gap-2">
      <h2 className="text-[13px] font-medium text-foreground">
        {knowhow ? k("object.words") : t("skill.instructions")}
      </h2>
      {body ? (
        <ContentBody prepared={prepareContent(body, "markdown")} />
      ) : skill.bodyDocumentId ? (
        <p className="text-[12.5px] text-foreground/65">
          {t("skill.inDocument")}{" "}
          <ExitLink
            exit={openIn({
              kind: "object",
              objectKind: "document",
              id: skill.bodyDocumentId,
            })}
            label={t("skill.readDocument")}
          />
        </p>
      ) : (
        <p className="text-[12.5px] text-foreground/65">{t("skill.noBody")}</p>
      )}
    </section>
  );

  return (
    <>
      {frame.object({
        header: {
          kind: objectKind,
          // A rule is not a registry kind yet: it draws the Rules mark, as
          // every Know-how list does (`knowhow-parts.tsx`).
          ...(objectKind === "rule"
            ? { profile: { uiHints: { icon: "ListChecks" } } }
            : {}),
          // The registry's `skill` noun is the umbrella "Tool": a Know-how
          // skill says Skill, as its list does; a rule, the rule noun.
          ...(knowhow
            ? {
                noun:
                  knowhow === "skill"
                    ? k("noun.skill")
                    : resolveObjectNoun("rule"),
              }
            : {}),
          title: skill.name,
          summary: skill.description?.trim() || undefined,
          // Know-how marks the exception only: Off, never On.
          status: knowhow
            ? skill.approved
              ? null
              : approvedStatus(skill)
            : approvedStatus(skill),
          breadcrumb: frame.breadcrumb?.(skill.name),
          primaryAction,
        },
        facts:
          knowhow === "skill"
            ? skillFacts(skill, spaces.data ?? [], t("fact.added"))
            : knowhow === "rule"
              ? ruleFacts(skill, spaces.data ?? [], t("fact.added"))
              : [
                  { label: t("fact.space"), value: toolWhere(row, spaceName) },
                  {
                    label: t("fact.kind"),
                    value:
                      objectKind === "rule"
                        ? resolveObjectNoun("rule")
                        : humanizeToken(skill.kind),
                  },
                  ...(row.slug
                    ? [{ label: t("fact.loadsBy"), value: row.slug }]
                    : []),
                  {
                    label: t("fact.added"),
                    value: formatRelative(row.createdAt, { empty: "—" }),
                  },
                ],
        children: (
          <ProposedChangesDoor changes={proposed}>
            {instruction ? (
              <>
                {instructionsSection}
                {/* Why a Tool has no history; a Know-how page draws none. */}
                {!knowhow && (
                  <p className="text-[12.5px] text-foreground/65">
                    {t("skill.silence")}
                  </p>
                )}
                {knowhow === "rule" && <RuleBody skill={skill} />}
              </>
            ) : (
              <>
                {knowhow === "rule" && <RuleBody skill={skill} />}
                <ToolRuns tool={{ skillId: id }} actionLabel={NO_VERBS} />
              </>
            )}
          </ProposedChangesDoor>
        ),
        ...(knowhow === "skill"
          ? { rail: <SkillRail skillId={skill.id} slug={row.slug} /> }
          : {}),
        advanced: {
          ids: [
            { label: t("id.tool"), value: skill.id },
            ...(knowhow && row.slug
              ? [{ label: k("id.loadsBy"), value: row.slug }]
              : []),
            ...(workspaceId
              ? [{ label: t("id.space"), value: workspaceId }]
              : []),
          ],
          raw: skill,
        },
      })}
      <ConfirmModal
        isOpen={confirming}
        onClose={() => {
          setConfirming(false);
          setRefusal(null);
        }}
        onConfirm={() => setApproved.mutate({ id, approved: true })}
        title={t("skill.turnOnTitle", { name: skill.name })}
        consequence={t("skill.turnOnConsequence")}
        confirmLabel={turnOn}
        confirmColor="warning"
        isPending={setApproved.isPending}
      >
        <div className="max-h-[50vh] overflow-y-auto">
          {row.record && (
            <ProposedObject
              view={objectLayerOf({ record: row.record, entity: false })}
            />
          )}
        </div>
        {refusal && <p className="text-[12.5px] text-status-down">{refusal}</p>}
      </ConfirmModal>
    </>
  );
}
