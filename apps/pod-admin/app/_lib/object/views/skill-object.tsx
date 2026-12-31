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
import { useEffect, useRef, useState } from "react";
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
import { KNOWHOW_CATALOGS } from "../../knowhow/copy";
import {
  RuleBody,
  RuleRail,
  SkillRail,
  ruleFacts,
  skillFacts,
  type FactDoors,
} from "../../../(admin)/knowhow/_lib/object-parts";
import {
  KnowhowEditForm,
  KnowhowHeaderDoors,
  type EditField,
} from "../../../(admin)/knowhow/_lib/edit-form";
import { sameWords } from "../../../(admin)/knowhow/_lib/edit-model";
import {
  ruleFactsOf,
  skillReach,
  TURN_ON_PARAM,
} from "../../knowhow/knowhow-model";
import { ruleIsEnded } from "../../knowhow/rules-model";
import { SkillOpened } from "../../knowhow/skill-opened";
import { RenewRuleModal } from "../../knowhow/renew-rule";
import { useConsoleRole } from "../../../(admin)/components/side-nav-role";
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
    // An expired rule opens too: its page is where it is renewed.
    { id, allSpaces: true, includeExpired: true },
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
  const [renewing, setRenewing] = useState(false);
  const spaces = trpc.workspaces.list.useQuery(undefined, {
    enabled: Boolean(workspaceId),
    retry: false,
  });
  const [confirming, setConfirming] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [editing, setEditing] = useState<EditField | null>(null);
  const role = useConsoleRole();
  const loaded = query.data?.skill;
  const isRule = loaded ? skillObjectKind(loaded) === "rule" : false;
  // A rule's form and the skill it joins: the reads `RuleBody` makes (one
  // cache), so the header can say "Its skill is off" beside the title.
  const ruleRead = trpc.skills.getRule.useQuery(
    {
      id,
      ...(loaded?.workspaceId ? { workspaceId: loaded.workspaceId } : {}),
    },
    { enabled: isRule, retry: false }
  );
  const factSkillId =
    ruleRead.data?.rule.rule.factSkillId ??
    (loaded && isRule ? ruleFactsOf(loaded.metadata).factSkillId : null);
  const fact = trpc.skills.get.useQuery(
    { id: factSkillId ?? "", allSpaces: true },
    { enabled: Boolean(isRule && factSkillId), retry: false }
  );
  const factOff = fact.data ? !fact.data.skill.approved : false;
  // With the proof of presence: turning a verb ON is setup (W3).
  const setApproved = useSetSkillApproved(
    query.data?.skill.name
      ? buildObjectActionTitle({
          action: "turn_on",
          // The row's noun: "Turn on Skill", "Turn on Tool".
          objectKind: skillObjectKind(query.data.skill),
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
          // Turned on, it reaches agents: the rail and the lists say so now.
          utils.knowhow.reachesNow.invalidate({ skillId: id }),
          utils.knowhow.overview.invalidate(),
        ]);
      },
      onError: (err) => {
        // The pod's own words: who may turn it on is its call, not this page's.
        setRefusal(readableError(err.message) ?? t("skill.notTurnedOn"));
      },
    }
  );
  useReauthOnUnauthorized(query.error, setApproved.error);

  // `?turnOn=1` (an "it is off" band's door, `turnOnHref`): open the
  // confirmation once, where its words are read whole before it turns on.
  const askedTurnOn = useRef(false);
  const turnsOnHere = loaded ? skillRow(loaded).turnOn === "here" : false;
  useEffect(() => {
    if (askedTurnOn.current || !loaded || loaded.approved || !turnsOnHere)
      return;
    if (new URLSearchParams(window.location.search).get(TURN_ON_PARAM) !== "1")
      return;
    askedTurnOn.current = true;
    setConfirming(true);
  }, [loaded, turnsOnHere]);

  // The noun of a page not loaded yet: Know-how's, else Tools'.
  const pendingNoun = resolveObjectNoun(
    knownAs === "rule"
      ? "rule"
      : knownAs === "skill"
        ? "instruction_skill"
        : "skill"
  );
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
  const knowhow =
    objectKind === "rule"
      ? "rule"
      : objectKind === "instruction_skill"
        ? "skill"
        : null;
  const body = skill.body?.trim();
  // A rule whose words ARE its title says them once, as the title.
  const wordsAreTitle =
    knowhow === "rule" && Boolean(body) && sameWords(skill.name, body ?? "");
  // A pod admin's doors on Know-how's objects; anyone else reads.
  const editable = knowhow !== null && role === "admin";
  const openEdit = (field: EditField) => () => setEditing(field);
  // A space's own skill (or prose rule) cannot move: no Change on its Where.
  const whereMovable =
    skill.scope !== "workspace" ||
    (knowhow === "rule" && ruleRead.data?.rule.form === "loop");
  // A space's own skill is set in its space (where, and how it reaches an
  // agent: the space lists its skills with a mode and a "when"): its Change
  // opens the space. Which agents is the skill's own.
  const spaceDoor =
    skill.scope === "workspace" && skill.workspaceId
      ? {
          href: openIn({
            kind: "object",
            objectKind: "workspace",
            id: skill.workspaceId,
          }).href,
        }
      : undefined;
  const ended = knowhow === "rule" && ruleIsEnded(ruleFactsOf(skill.metadata));
  // A space that sends it every turn sets that in the space.
  const bySpace = skillReach(skill, spaces.data ?? []).bySpace;
  const factDoors: FactDoors | undefined = editable
    ? {
        where: whereMovable ? openEdit("where") : spaceDoor,
        ...(knowhow === "skill"
          ? {
              reaches: (bySpace && spaceDoor) || openEdit("reaches"),
              agents: openEdit("agents"),
            }
          : {
              // A rule known by its slug alone has no strength to set.
              strength: ruleRead.data ? openEdit("strength") : undefined,
              until: () => setRenewing(true),
            }),
      }
    : undefined;
  const instructionsSection = instruction && !wordsAreTitle && (
    <section className="flex flex-col gap-2">
      <h2 className="type-caption font-medium text-foreground">
        {knowhow ? k("object.words") : t("skill.instructions")}
      </h2>
      {body ? (
        <ContentBody prepared={prepareContent(body, "markdown")} />
      ) : skill.bodyDocumentId ? (
        <p className="type-meta text-foreground/65">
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
        <p className="type-meta text-foreground/65">{t("skill.noBody")}</p>
      )}
    </section>
  );

  return (
    <>
      {frame.object({
        header: {
          // The row's registry kind (`skillObjectKind`): Skill, Rule or
          // Tool, with its own mark; the page never names it by hand.
          kind: objectKind,
          title: skill.name,
          summary: skill.description?.trim() || undefined,
          // Know-how marks the exception only: Off, never On; a rule in
          // effect whose skill is off says so (its cause is atop the body).
          status: ended
            ? { kind: "stale" as const, label: k("mark.ended") }
            : knowhow
              ? !skill.approved
                ? approvedStatus(skill)
                : knowhow === "rule" && factOff
                  ? { kind: "stale" as const, label: k("mark.skillOff") }
                  : null
              : approvedStatus(skill),
          breadcrumb: frame.breadcrumb?.(skill.name),
          primaryAction,
          ...(editable && knowhow
            ? {
                secondaryActions: (
                  <KnowhowHeaderDoors
                    kind={knowhow}
                    id={skill.id}
                    name={skill.name}
                    approved={skill.approved}
                    onEdit={openEdit("words")}
                  />
                ),
              }
            : {}),
        },
        facts:
          knowhow === "skill"
            ? skillFacts(skill, spaces.data ?? [], t("fact.added"), factDoors)
            : knowhow === "rule"
              ? ruleFacts(skill, spaces.data ?? [], t("fact.added"), factDoors)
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
            {!isRule && <SkillOpened skillId={skill.id} />}
            {instruction ? (
              <>
                {instructionsSection}
                {/* Why a Tool has no history; a Know-how page draws none. */}
                {!knowhow && (
                  <p className="type-meta text-foreground/65">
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
          ? { rail: <SkillRail skill={skill} /> }
          : knowhow === "rule"
            ? { rail: <RuleRail skill={skill} /> }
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
      {editing && knowhow && (
        <KnowhowEditForm
          kind={knowhow}
          row={skill}
          focus={editing}
          onClose={() => setEditing(null)}
        />
      )}
      {renewing && (
        <RenewRuleModal
          ruleId={skill.id}
          workspaceId={skill.workspaceId}
          onClose={() => setRenewing(false)}
        />
      )}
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
        {refusal && <p className="type-meta text-status-down">{refusal}</p>}
      </ConfirmModal>
    </>
  );
}
