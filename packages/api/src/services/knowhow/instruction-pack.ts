/**
 * THE INSTRUCTION PACK — the instructions one AI reader receives from the pod
 * (its rules, the skills it always carries, the index of the others, the
 * personality it wears), prepared once and numbered (plan 7a2c4701, contract
 * "Le paquet de consignes : le contrat").
 *
 * The frontier (founder, 26 Dec 2026): the POD decides what is said and to
 * whom; the intelligence service (IS) decides how it is sent (model, tools,
 * order, provider cache, history); an APP brings the facts of the moment. So a
 * pack holds words chosen for a reader and its rights, and nothing about a
 * model, a tool list, the hour, the history or the app's data.
 *
 * NOTHING IS SWITCHED: the IS still composes its own instructions. The one
 * caller today is the standing read of a connected agent
 * (`./standing-for-agent.ts`). What each reader receives today is kept, word
 * for word, in `__fixtures__/witness/` (`instruction-pack.witness.test.ts`).
 *
 * ── ONE DERIVATION ─────────────────────────────────────────────────────────
 * The rows, the space and the personality come from `readTurnInputs`
 * (`./agent-reach.ts`), their placement and words from `placeTurnSkills`
 * (`./turn-tiers.ts`). This file only picks, per reader ({@link READERS}),
 * which of them it carries, and stamps the version.
 *
 * ── SECURITY (design k2 §2 C) ──────────────────────────────────────────────
 *   1. The rows are read INSIDE the key's grant (`runWithGrant`), so the row
 *      door applies its own fence (EXECUTABLE_SKILLS): a space rule outside
 *      the grant's places is dropped, and a place no scope reaches is refused
 *      (`grant`), never answered with an empty pack. No second fence here.
 *   2. An agent that connects is served only when its key could read skills by
 *      its normal door, the `synap_load_skill` fence (LOAD_SKILL).
 *   3. Prepared only when the key's person IS the agent's person, else
 *      refused: `person`. Everything is read as that person.
 *   4. A reader's pack goes to that reader's kind of agent only: an agent the
 *      pod runs is never served a connected agent's pack (its turn carries the
 *      words already), nor the reverse (`house-agent`, `outside-agent`).
 *   5. A turn's space is one its person can still read, checked BEFORE the
 *      rows, else refused (`space`): the row door only drops the rules of a
 *      space they left, and nothing would say so. An agent that connects keeps
 *      what it is served today there.
 *   6. The rights and the identity it was computed under are part of the
 *      version: the same words under other rights are another pack.
 */

import { runForPerson } from "../../access/person-grant.js";
import { createHash } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { type KeyGrant } from "@synap/database";
import { createLogger } from "@synap-core/core";
import { writesCode } from "@synap-core/types/agents";
import {
  readRuleStrength,
  type RuleStrength,
} from "@synap-core/types/skill-rule";
import {
  isFencedGrant,
  LOAD_SKILL,
  mcpToolAllowed,
} from "../../access/grant-door-fence.js";
import { SYSTEM_SKILL_TEACHING } from "../capabilities/system-skill-teaching.js";
import { ANSWERS_AS } from "./agent-type-names.js";
import {
  reachDelivery,
  readTurnInputs,
  type AgentReach,
  type ReachAgentRow,
  type WornPersonality,
} from "./agent-reach.js";
import { ownRulesOf } from "./own-rules.js";
import {
  isForAgentType,
  isInstructionRow,
  personalitySkillsText,
  placeTurnSkills,
  type TurnSkillRow,
  type TurnTier,
} from "./turn-tiers.js";

const logger = createLogger({ module: "knowhow/instruction-pack" });

/** The shape's number: a reader that does not know it asks for nothing. */
export const INSTRUCTION_PACK_CONTRACT = 1;

/**
 * Who reads. Known before the question is: no model guesses it.
 *   - `app-question`: a question asked inside a connected app;
 *   - `pod-chat`: a conversation in the pod's own surfaces;
 *   - `playbook-run`: a turn of a playbook run;
 *   - `background-task`: any other turn nobody waits on (an automation, an
 *     agent that is woken, a recap);
 *   - `connected-agent`: an agent that connects by itself;
 *   - `coding-agent`: one that connects and writes code, or that we cannot
 *     tell ({@link connectedReaderOf}).
 */
export type PackReader =
  | "app-question"
  | "pod-chat"
  | "playbook-run"
  | "background-task"
  | "connected-agent"
  | "coding-agent";

interface ReaderProfile {
  /** `turn`: words the IS puts in a prompt; `connects`: served to the agent. */
  delivery: "turn" | "connects";
  /** The skills written at read time: in the block, or apart (`moving`). */
  generated: "inline" | "apart";
  /** Synap's own guides (`system/*`). */
  guides: boolean;
  /** Whose personality: the turn's, the agent's own default, or none. */
  personality: "turn" | "own" | "none";
  /** It also gets the rows kept for agents that write code. */
  codes?: true;
}

const LIVE_TURN = {
  delivery: "turn",
  generated: "apart",
  guides: true,
  personality: "turn",
} as const;
const CONNECTS = {
  delivery: "connects",
  generated: "inline",
  guides: false,
  personality: "own",
} as const;

/**
 * What each reader carries. WHO a rule or skill is for is the row's own mark
 * (`agentTypes`; nothing = everyone), read by the placement before any budget.
 */
const READERS: Readonly<Record<PackReader, ReaderProfile>> = {
  "app-question": LIVE_TURN,
  "pod-chat": LIVE_TURN,
  "playbook-run": {
    delivery: "turn",
    generated: "inline",
    guides: false,
    personality: "none",
  },
  // No personality, as today: the queue that starts these turns carries none.
  "background-task": {
    delivery: "turn",
    generated: "inline",
    guides: true,
    personality: "none",
  },
  "connected-agent": CONNECTS,
  "coding-agent": { ...CONNECTS, codes: true },
};

/**
 * Which of the two an agent that connects is, from what the pod stores: its
 * type is the program that holds its key ({@link writesCode}: the floor, then
 * the installed templates and their aliases). A program we CANNOT identify
 * keeps the coding rules, as it did before any rule was marked: a rule too
 * many, never a rule lost in silence.
 */
export async function connectedReaderOf(
  agent: ReachAgentRow
): Promise<"connected-agent" | "coding-agent"> {
  // Neither: the pack refuses it (`house-agent`), and nothing is read first.
  if (reachDelivery(agent) === "turn") return "connected-agent";
  const type = agent.agentType ?? agent.agentMetadata?.agentType;
  let codes = writesCode(type);
  // The floor names every official program: read the templates only past it.
  if (codes === null && type) {
    try {
      const { loadInstalledAgentTemplates } =
        await import("../agent-templates/installed.js");
      codes = writesCode(type, await loadInstalledAgentTemplates());
    } catch (err) {
      logger.warn({ err, agentType: type }, "agent templates not read");
    }
  }
  return codes === false ? "connected-agent" : "coding-agent";
}

/** Why no pack is given. Never an empty pack. */
export type PackRefusal =
  "house-agent" | "outside-agent" | "grant" | "person" | "space";

/** The parts a pack is made of, in the order a prompt reads them today. */
export type PackSectionKey =
  | "rules"
  | "space-skills"
  | "core-skills"
  | "index"
  | "left-out"
  | "personality-skills"
  | "personality";

/** One of Synap's guides. The IS keeps it when it sends one of its tools. */
export interface PackGuide {
  /** The ref `load_skill` takes. */
  ref: string;
  group: string;
  /** Kept when ONE of these is sent; empty = always kept. */
  tools: string[];
  summary: string;
  /** An always-on guide's words, sent whole while the budget lasts. */
  body?: string;
}

/** What a set of guides may weigh once the tools are known (tokens). */
export const PACK_GUIDE_BODIES_TOKENS = 6_800;

export interface InstructionPack {
  contract: typeof INSTRUCTION_PACK_CONTRACT;
  reader: PackReader;
  /**
   * The type and the space it was prepared for. A turn can hand work to
   * another agent, or in another space, on the same credential: the IS uses a
   * pack only where both match.
   */
  computedFor: { agentType: string | null; workspaceId: string | null };
  /**
   * A hash of the reader, who and what rights it was computed for, and every
   * word below but `moving`. NULL when a part could not be read: such a pack
   * serves one question and is never kept.
   */
  version: string | null;
  /** The present parts only, none empty, in reading order. */
  sections: Array<{ key: PackSectionKey; text: string }>;
  /** Synap's guides, in catalogue order: chosen by the IS with its tools. */
  guides: { items: PackGuide[]; bodiesBudgetTokens: number };
  /** Words rewritten about once a minute: outside the version, never kept. */
  moving: string;
  /** The rules whose words are in `rules`, and those left out of it. */
  rules: Array<{ id: string; name: string; strength: RuleStrength }>;
  skipped: Array<{ id: string; name: string; why: "too-long" | "no-room" }>;
  /** Skills carried every time (a reader that connects gets names only). */
  everyTurnSkills: Array<{
    id: string;
    name: string;
    /** Its load ref; null when it has none (a skill written at read time). */
    ref: string | null;
    why: "space" | "core" | "personality";
  }>;
  /** Whose words `personality` holds; null = none. */
  personality: { slug: string; name: string } | null;
  /** A part that could not be read: never the same as "none". */
  unavailable: AgentReach["unavailable"];
}

export type PackAnswer =
  | { status: "prepared"; pack: InstructionPack }
  | { status: "unchanged"; version: string }
  | { status: "refused"; why: PackRefusal };

/** The ONE stamp of served words: 16 hex characters of their hash. */
export function versionOf(served: unknown): string {
  return createHash("sha256")
    .update(JSON.stringify(served))
    .digest("hex")
    .slice(0, 16);
}

/**
 * A grant as it enters the version: the database gives its scopes, and their
 * lists, in no fixed order, and the same rights must be the same version.
 */
function rightsOf(grant: KeyGrant | null): unknown {
  if (!grant) return null;
  const inOrder = (v: unknown) => (Array.isArray(v) ? [...v].sort() : v);
  const scopes = grant.scopes
    .map((scope) =>
      JSON.stringify(
        Object.entries(scope)
          .sort(([a], [b]) => (a < b ? -1 : 1))
          .map(([key, value]) => [key, inOrder(value)])
      )
    )
    .sort();
  return { clientId: grant.clientId, scopes };
}

/** One section's words, "" when the pack has none. */
export function packSection(pack: InstructionPack, key: PackSectionKey) {
  return pack.sections.find((s) => s.key === key)?.text ?? "";
}

type EveryTurnTier = InstructionPack["everyTurnSkills"][number]["why"];
const isEveryTurnTier = (t: TurnTier): t is EveryTurnTier =>
  t === "space" || t === "core" || t === "personality";

/**
 * Guides that teach an OUTSIDE agent how to start and report: the assistant
 * the pod runs is already in the conversation (IS `OUTSIDE_AGENT_SKILLS`).
 */
const OUTSIDE_AGENT_GUIDES: ReadonlySet<string> = new Set([
  "system/synap/operating-mode-rules",
  "system/synap/reflexes",
]);

type GuideRow = TurnSkillRow & {
  teachesTools?: string[] | null;
  skillGroup?: string | null;
};

/** Synap's guides an agent type may use, in the catalogue's order. */
function guidesOf(
  rows: readonly GuideRow[],
  agentType: string | undefined,
  teaching: typeof SYSTEM_SKILL_TEACHING
): PackGuide[] {
  const keys = Object.keys(teaching);
  const keyOf = (r: GuideRow) => r.slug!.slice("system/".length);
  const rank = (r: GuideRow) => {
    const i = keys.indexOf(keyOf(r));
    return i < 0 ? keys.length : i;
  };
  return rows
    .filter(
      (r) =>
        isInstructionRow(r) &&
        (r.slug ?? "").startsWith("system/") &&
        !OUTSIDE_AGENT_GUIDES.has(r.slug!) &&
        isForAgentType(r, agentType) &&
        // The row has no role mark of its own: the shipped catalogue has it.
        isForAgentType(
          { ...r, agentTypes: teaching[keyOf(r)]?.agentTypes ?? null },
          agentType
        )
    )
    .sort((a, b) => rank(a) - rank(b) || a.slug!.localeCompare(b.slug!))
    .map((r) => {
      const shipped = teaching[keyOf(r)];
      return {
        ref: r.slug!,
        group: r.skillGroup ?? shipped?.skillGroup ?? "core",
        tools: r.teachesTools?.length
          ? r.teachesTools
          : (shipped?.teachesTools ?? []),
        summary: r.description ?? shipped?.summary ?? keyOf(r),
        ...(r.alwaysOn && r.body ? { body: r.body } : {}),
      };
    });
}

/** The personality's words as a turn's prompt wears them (IS `SECTION_STORED_PERSONALITY`). */
function personalityText(p: WornPersonality): string {
  const lines = [`## Personality: ${p.name.trim()}`];
  if (p.instructions.trim()) lines.push(p.instructions.trim());
  if (p.contextRefs.length > 0)
    lines.push(
      `Context this personality reads first (open it with the pod tools when the question touches it): ${p.contextRefs.map((r) => `${r.kind} ${r.id}`).join(", ")}.`
    );
  if (p.toolEmphasis.length > 0)
    lines.push(
      `Prefer these tools when they fit: ${p.toolEmphasis.join(", ")}.`
    );
  return lines.join("\n");
}

/**
 * Prepare the pack of one reader, in one space (or none), for the key calling.
 * See the file head for the fences.
 *
 * @param grant the calling key's grant (null: no key grant).
 * @param keyPersonUserId the person the calling key acts for.
 * @param agentType the type the turn runs as, when it is not the agent row's.
 *   Either way the type that ANSWERS is used ({@link ANSWERS_AS}).
 * @param worn the personality the turn's door resolved (null: none), when the
 *   turn has a pick or a channel. Left out: the space's, else the agent's
 *   default. Read by the readers that wear the turn's only.
 * @param knownVersion the version the caller holds: `unchanged` when it is
 *   still the one.
 * @param readInputs the reader's inputs, when the caller already reads them.
 * @param author `me`: only the rules the person wrote (`./own-rules.ts`), and
 *   nothing else of the pack: no skill, no guide, no personality.
 * @param teaching the shipped guides' catalogue (a test gives its own).
 * @throws when the row read fails for another reason than the grant: with
 *   no rows there is no answer, never an empty one.
 */
export async function prepareInstructionPack(input: {
  reader: PackReader;
  agent: ReachAgentRow;
  workspaceId: string | null;
  grant: KeyGrant | null;
  keyPersonUserId: string;
  agentType?: string;
  worn?: WornPersonality | null;
  knownVersion?: string;
  readInputs?: () => ReturnType<typeof readTurnInputs>;
  author?: "me";
  teaching?: typeof SYSTEM_SKILL_TEACHING;
}): Promise<PackAnswer> {
  const { agent, grant, reader, workspaceId } = input;
  const profile = READERS[reader];
  const refused = (why: PackRefusal): PackAnswer => ({
    status: "refused",
    why,
  });
  const delivery = reachDelivery(agent);
  if (delivery !== profile.delivery)
    return refused(delivery === "turn" ? "house-agent" : "outside-agent");
  if (
    delivery === "connects" &&
    isFencedGrant(grant) &&
    !mcpToolAllowed(LOAD_SKILL, grant!)
  )
    return refused("grant");

  const personUserId = agent.createdByUserId ?? agent.id;
  if (input.keyPersonUserId !== personUserId) return refused("person");

  if (delivery === "turn" && workspaceId) {
    const { canRead, userPrincipal } = await import("../../access/door.js");
    if (
      !(await canRead(userPrincipal(personUserId), { workspace: workspaceId }))
    )
      return refused("space");
  }

  const wearer =
    profile.personality === "own"
      ? { agentUserId: agent.id }
      : profile.personality === "none"
        ? { worn: null }
        : input.worn !== undefined
          ? { worn: input.worn }
          : null;
  let inputs: Awaited<ReturnType<typeof readTurnInputs>>;
  try {
    inputs = await runForPerson(
      personUserId,
      grant,
      input.readInputs ??
        (() => readTurnInputs(personUserId, workspaceId, wearer))
    );
  } catch (err) {
    if (err instanceof TRPCError && err.code === "FORBIDDEN")
      return refused("grant");
    throw err;
  }

  // Before the rules are placed: another person's rule never takes room there.
  if (input.author === "me")
    inputs = {
      ...inputs,
      rows: await ownRulesOf(personUserId, inputs.rows),
      spaceAlwaysSlugs: [],
      personality: null,
      unavailable: [],
    };

  const { rows, personality } = inputs;
  const namedType =
    input.agentType ??
    agent.agentType ??
    agent.agentMetadata?.agentType ??
    undefined;
  const agentType =
    delivery === "turn" && namedType
      ? (ANSWERS_AS[namedType] ?? namedType)
      : namedType;
  const tiers = placeTurnSkills({
    rows,
    ...(agentType ? { agentType } : {}),
    codes: profile.codes === true,
    spaceAlwaysSlugs: inputs.spaceAlwaysSlugs,
    personality,
    generated: profile.generated,
  });

  const rules: InstructionPack["rules"] = [];
  const skipped: InstructionPack["skipped"] = [];
  const everyTurnSkills: InstructionPack["everyTurnSkills"] = [];
  for (const r of rows) {
    const placed = tiers.placed.get(r.id);
    if (!placed) continue;
    if (placed.tier === "rule") {
      if (placed.how === "always")
        rules.push({
          id: r.id,
          name: r.name,
          strength: readRuleStrength(r.metadata),
        });
      else if (placed.skipped)
        skipped.push({ id: r.id, name: r.name, why: placed.skipped });
    } else if (placed.how === "always" && isEveryTurnTier(placed.tier)) {
      everyTurnSkills.push({
        id: r.id,
        name: r.name,
        ref: String(r.id).startsWith("generated:") ? null : (r.slug ?? null),
        why: placed.tier,
      });
    }
  }

  // A reader that connects gets the rules' words, its personality's as they
  // are stored, and the NAMES of the skills: it loads a body itself.
  const inTurn = profile.delivery === "turn";
  const words: Array<[PackSectionKey, string]> = [
    ["rules", tiers.standingText],
    ...(inTurn
      ? ([
          ["space-skills", tiers.sections.space],
          ["core-skills", tiers.sections.core],
          ["index", tiers.sections.index],
          ["left-out", tiers.sections.leftOut],
          [
            "personality-skills",
            personality ? personalitySkillsText(rows, personality.skills) : "",
          ],
        ] satisfies Array<[PackSectionKey, string]>)
      : []),
    [
      "personality",
      !personality
        ? ""
        : inTurn
          ? personalityText(personality)
          : personality.instructions,
    ],
  ];
  const said = {
    sections: words
      .filter(([, text]) => text !== "")
      .map(([key, text]) => ({ key, text })),
    guides: {
      items: profile.guides
        ? guidesOf(rows, agentType, input.teaching ?? SYSTEM_SKILL_TEACHING)
        : [],
      bodiesBudgetTokens: PACK_GUIDE_BODIES_TOKENS,
    },
    rules,
    skipped,
    everyTurnSkills,
    personality: personality
      ? { slug: personality.slug, name: personality.name }
      : null,
  };
  // Filled as the reads fail, in no fixed order.
  const unavailable = [
    ...new Set([
      ...inputs.unavailable,
      ...(inputs.missingPersonality ? ["personality" as const] : []),
    ]),
  ].sort();
  const version =
    unavailable.length > 0
      ? null
      : versionOf({
          contract: INSTRUCTION_PACK_CONTRACT,
          reader,
          computedFor: {
            personUserId,
            agentUserId: agent.id,
            agentType: agentType ?? null,
            workspaceId,
            grant: rightsOf(grant),
          },
          ...said,
        });
  if (version && version === input.knownVersion)
    return { status: "unchanged", version };
  return {
    status: "prepared",
    pack: {
      contract: INSTRUCTION_PACK_CONTRACT,
      reader,
      computedFor: { agentType: agentType ?? null, workspaceId },
      version,
      ...said,
      moving: tiers.movingText,
      unavailable,
    },
  };
}
