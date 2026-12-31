/**
 * AN UNVERIFIED FACT FILES ONE "ACCEPT IT?" PROPOSAL, IT DOES NOT ACT
 * (connected sources, wave 1 slice 2; decision bc17d17f).
 *
 * A fact whose trust is `asserted` came from a source that holds only a shared
 * secret: no key's grant, no acting agent. The pod records it and delivers it,
 * but nothing that settles on it runs: not the sweep that completes or
 * withdraws the outcome a pull request names, and not a hold, a Wait or a
 * blocker's release (`readFactRows` reads trusted rows only).
 *
 * When one of them WOULD have acted, and no verified copy came in the time it is
 * given (`observations/wait-before-asking.ts`), this files ONE proposal for the
 * person, for the fact (`proposeAcceptFact`, generic: one per fact key, filed under a
 * lock). The words that name this family of facts are here, in a module that
 * already carries the dev-flow vocabulary, never in the generic layer.
 *
 * ON APPROVAL the same fact is recorded again as the person, at trust `keyed`
 * (`routers/proposals/executors/observation-accept.ts`): it supersedes the
 * asserted claim and every reaction then runs in full on the verified copy,
 * the sweep, the holds, the Waits and the releases alike. A keyed copy that
 * arrives first (the Action, the gap filler) withdraws the proposal.
 */

import { unverifiedFactHold } from "@synap/jobs/workers/hold-resume.js";
import { automationsMovingOnFact } from "@synap/jobs/workers/move-named-on-fact.js";
import { fenceUntrustedData } from "../agent-dispatch/binding-call.js";
import {
  producerDataOf,
  proposeAcceptFact,
} from "../observations/accept-unverified-fact.js";
import { listAcceptFact } from "../observations/accept-fact-list.js";
import type { UncheckedWhy } from "../../connectors/github-change.js";
import {
  podAdminUrl,
  sourcesConnectUrl,
} from "../../utils/pod-admin-origin.js";
import {
  resolveOpenSlots,
  type MergeSweepOutcome,
  type SweepInput,
} from "./merge-sweeper.js";

/** The fact as the sweep job holds it (the recorded row's own fields). */
export interface UnverifiedFact {
  type: string;
  /** The row's data, the pod's own stamps included. */
  data: Record<string, unknown>;
  eventId: string;
  factKey: string | null;
  subjectType: string | null;
  workspaceId: string | null;
  occurredAt: string | null;
}

export interface ProposeAssertedInput {
  /** What a sweep does with this fact; null: only a hold or a Wait waits on it. */
  kind: "merged" | "closed" | null;
  userId: string;
  producerAgentUserId?: string | null;
  /** The parsed payload of a fact a sweep acts on. */
  event: SweepInput["event"] | null;
  fact: UnverifiedFact;
}

const text = (v: unknown): string | null =>
  typeof v === "string" && v.trim() ? v.trim() : null;

/**
 * The sentence a person reads: what the unverified source says. Derived from
 * what the fact carries, never from its sender's prose. A free-text name goes
 * in `quoted`, fenced, for the body only.
 */
function sayings(
  kind: ProposeAssertedInput["kind"],
  event: SweepInput["event"] | null,
  data: Record<string, unknown>
): { says: string; settles: string; quoted?: string } {
  const repo = text(data.repo) ?? "a repository";
  if (kind && event) {
    const what = `${event.repo}#${event.number}`;
    return kind === "merged"
      ? {
          says: `${what} merged`,
          settles: `the outcomes it names, and whatever waits on ${what}`,
        }
      : {
          says: `${what} closed without merging`,
          settles: `the outcomes it names, and whatever waits on ${what}`,
        };
  }
  const number = typeof data.pr === "number" ? data.pr : null;
  if (number !== null) {
    return {
      says: `the checks of ${repo}#${number} finished`,
      settles: `whatever waits on them`,
    };
  }
  const workflow = text(data.workflow);
  if (workflow) {
    return {
      says: `a workflow run of ${repo} finished`,
      settles: `whatever waits on it`,
      quoted: fenceUntrustedData(workflow, "the source's workflow name"),
    };
  }
  return {
    says: `${repo} is healthy`,
    settles: `whatever waits on it`,
  };
}

/**
 * What the person reads when GitHub could not be asked about a repository's
 * merges: why, and the door that lets the pod check them by itself.
 */
export function uncheckedWords(
  repo: string,
  why: UncheckedWhy
): { title: string; intro: string } {
  const link = (label: string, url: string | null) =>
    url ? `[${label}](${url})` : label;
  const [ask, how] = {
    not_connected: [
      "Connect GitHub so the pod can check them by itself.",
      `${link("Connect GitHub", sourcesConnectUrl({ service: "github" }))}: once it reaches ${repo}, the pod checks these itself and this request ends.`,
    ],
    not_covered: [
      "Let your GitHub connection reach it so the pod can check them by itself.",
      `${link("Manage your GitHub connection", podAdminUrl("/settings/review#code-host"))}: once it reaches ${repo}, the pod checks these itself and this request ends.`,
    ],
    unreadable: [
      "GitHub gave the pod no answer about them.",
      "The pod asks again every hour, and this request ends when GitHub answers.",
    ],
  }[why] as [string, string];
  return {
    title: `${repo}: merges can't be checked. ${ask}`,
    intro:
      `A source that holds only a shared secret reported what is listed below, and work waits on it. The pod did not act on it.\n\n${how}\n\n` +
      `Or decide now: approve only if every line is true (leave out the ones that are not). The pod then records them as verified and carries on.`,
  };
}

/** What an unverified fact would have moved, had the pod trusted it. */
interface AssertedJudgement {
  outcomes: MergeSweepOutcome[];
  slots: Array<Omit<MergeSweepOutcome, "result">>;
  holdTarget: string | null;
  automationNames: string[];
  wouldAct: boolean;
}

/** Would anything act on this fact, now? Reads only: it files and moves nothing. */
export async function judgeAssertedFact(
  input: ProposeAssertedInput
): Promise<AssertedJudgement> {
  const { userId, kind, event, fact } = input;
  const outcomes: MergeSweepOutcome[] = [];
  const slots: AssertedJudgement["slots"] = [];
  if (kind && event) {
    const sweepInput: SweepInput = {
      userId,
      producerAgentUserId: input.producerAgentUserId ?? null,
      event,
    };
    const { open, answered } = await resolveOpenSlots(sweepInput);
    outcomes.push(...answered);
    for (const { base } of open) {
      // As the sweep: a merge into a feature branch is not on the default yet.
      if (kind === "merged" && event.intoDefault !== true) {
        outcomes.push({
          ...base,
          result: "not_default_base",
          reason: event.base
            ? `Merged into ${event.base}, not the default branch.`
            : "The producer did not say the merge was into the default branch.",
        });
      } else {
        slots.push(base);
      }
    }
  }
  // Would anything have acted? An open slot the sweep would move, a hold, a
  // Wait or a blocker the fact would settle, or one of the person's
  // automations that would move the records its text names (`move_named`
  // moves nothing on an unverified fact; finding 56960c4a).
  const holdTarget = await unverifiedFactHold({
    userId,
    type: fact.type,
    data: fact.data,
  });
  const automationNames = await automationsMovingOnFact({
    userId,
    eventType: fact.type,
    data: fact.data,
  });
  return {
    outcomes,
    slots,
    holdTarget,
    automationNames,
    wouldAct:
      slots.length > 0 || holdTarget !== null || automationNames.length > 0,
  };
}

/**
 * Files the ONE proposal of an unverified fact when something would have
 * acted on it; returns what the sweep would have reported (`proposed` per open
 * slot, or the outcome that needs no proposal), and the proposal when one stands
 * (`created`: this call filed it). One per fact, or one per repository for what
 * GitHub could not be asked about (`unchecked`).
 */
export async function proposeAssertedFact(
  input: ProposeAssertedInput,
  /** Set: GitHub could not be asked, so it joins its repository's one request. */
  unchecked?: UncheckedWhy
): Promise<{
  outcomes: MergeSweepOutcome[];
  proposal: { id: string; created: boolean } | null;
}> {
  const { userId, kind, event, fact } = input;
  const { outcomes, slots, holdTarget, automationNames, wouldAct } =
    await judgeAssertedFact(input);
  if (!wouldAct) return { outcomes, proposal: null };

  const said = sayings(kind, event, fact.data);
  const { says, quoted } = said;
  const settles =
    automationNames.length > 0
      ? `${said.settles}, and lets ${automationNames.map((n) => `"${n}"`).join(", ")} move the records it names`
      : said.settles;
  const subjectRef = text(fact.data.subjectRef) ?? fact.eventId;
  const filing = {
    userId,
    eventId: fact.eventId,
    factKey: fact.factKey,
    holdTarget,
    fact: {
      type: fact.type,
      subjectRef,
      subjectType: fact.subjectType ?? "observation",
      data: producerDataOf(fact.data),
      occurredAt: fact.occurredAt,
      workspaceId: fact.workspaceId,
    },
  };
  const { proposalId, created } =
    unchecked && event
      ? await listAcceptFact({
          ...filing,
          ...uncheckedWords(event.repo, unchecked),
          place: event.repo.toLowerCase(),
          name: says,
        })
      : await proposeAcceptFact({
          ...filing,
          title: `An unverified source says ${says}: accept it?`,
          reasoning:
            `A source that holds only a shared secret reported that ${says}. ` +
            `The pod recorded it but did not act on it: accepting it would settle ${settles}. ` +
            `Approve if it is true: the pod then records it as verified and carries on.` +
            (quoted ? `\n\n${quoted}` : ""),
        });
  for (const base of slots) {
    outcomes.push({ ...base, result: "proposed", proposalId });
  }
  return { outcomes, proposal: { id: proposalId, created } };
}
