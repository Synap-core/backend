/**
 * The review page's heading — what APPROVING WILL DO, in words.
 *
 * An Application asking for reach (`app/connect`) reads "<app> asks for
 * access" with one line per space, through the ONE wording every door shares
 * (`describeAppConnectProposal`); an agent's held-writes pack
 * (`agent/held_writes`) names the agent whose writes wait
 * (`describeHeldWritesProposal`) — it read "Held writes Agent"; a tool run
 * (`capability.run`) is the call it makes, its action and its tool ("Create
 * server · Hetzner cloud", the pod's `review.toolRun`) — it read "Run Tool";
 * a deploy approval names the step, commit and repo it lets ship
 * (`describeDevDeployProposal`) — it read "Approve deploy Session …"; every
 * other proposal is its imperative verb + noun (`buildObjectActionTitle`),
 * never the raw `proposalType` token.
 *
 * The object is named and kinded by the ONE subject derivation
 * (`proposalSubjectName`, `proposalSubjectKind`): a surface proposal reads
 * "Create Document "X"", never `Create Surface "Create Document "X""`, and an
 * automation archive names its automation (founder, 29 Nov 2026).
 *
 * `title` is the page header's words: the header draws the object's kind as
 * its glyph, so a named object reads "<verb> "<name>"" (the kind said once,
 * by the icon). With no name the kind stays written, the only identity left.
 */

import {
  describeAppConnectProposal,
  type AppConnectSummary,
} from "@synap-core/types/proposals/intent";
import { describeHeldWritesProposal } from "@synap-core/types/proposals/deferred-writes";
import { describeDevDeployProposal } from "@synap-core/types/proposals/dev-deploy";
import { describeVerbRunProposal } from "@synap-core/types/proposals/capability-run";
import {
  buildObjectActionTitle,
  resolveActionLabel,
} from "@synap-core/types/vocabulary";
import { proposalPageT } from "./copy";
import { reviewToolRun } from "./tool-run-model";
import {
  proposalSubjectKind,
  proposalSubjectName,
} from "./proposal-subject-kind";
import { statusMoveView } from "./status-move-model";

export interface ProposalHeading {
  /** What approving does, as a sentence: the verb, the kind and the name. */
  heading: string;
  /** The header's words beside the object's glyph: no kind when it is named. */
  title: string;
  /** Present only for a readable app/connect request — its lines replace the raw payload. */
  appConnect: AppConnectSummary | null;
}

export function proposalHeading(
  p: {
    targetType?: string | null;
    targetId?: string | null;
    targetName?: string | null;
    /** The pod's resolved refs (`objectRefs`): a name the row did not store. */
    objectRefs?: unknown;
    proposalType?: string | null;
    /** The agent that filed it, as the pod resolved its name. */
    agentActorName?: string | null;
    /** The pod's review; a tool run carries the call (`toolRun`). */
    review?: unknown;
    /** A lifecycle move, as the pod resolved it (`statusMove`). */
    statusMove?: unknown;
  },
  payload: unknown
): ProposalHeading {
  const appConnect = describeAppConnectProposal({
    targetType: p.targetType,
    proposalType: p.proposalType,
    data: payload,
  });
  const heldWrites = describeHeldWritesProposal({
    targetType: p.targetType,
    proposalType: p.proposalType,
    targetName: p.targetName,
    agentName: p.agentActorName,
    data: payload,
  });
  const toolRun = reviewToolRun(p.review);
  const toolRunTitle = toolRun
    ? toolRun.tool
      ? proposalPageT()("toolRun.heading", {
          action: toolRun.action,
          tool: toolRun.tool,
        })
      : toolRun.action
    : null;
  const action = String(p.proposalType ?? "change");
  const name = proposalSubjectName(p, payload);
  const kind = p.targetType
    ? proposalSubjectKind({ targetType: String(p.targetType) }, payload)
    : "";
  const special =
    appConnect?.title ??
    heldWrites?.title ??
    // A ship verb names its act ("Merge app-bases#12 into main at
    // a524c103"), before the generic "<action> · <tool>" of a tool run.
    describeVerbRunProposal({ proposalType: p.proposalType, data: payload })
      ?.title ??
    toolRunTitle ??
    describeDevDeployProposal({ proposalType: p.proposalType, data: payload })
      ?.title ??
    null;
  // A lifecycle move names where it goes, in the kind's own word: `Move
  // "lab/dev-flow-lab#7" to Merged`, never a bare "Move" over raw keys.
  const move = statusMoveView(p.statusMove);
  const moveTitle =
    !special && move && name
      ? proposalPageT()("move.heading", {
          verb: resolveActionLabel("move", "imperative"),
          name,
          status: move.to.label,
        })
      : null;
  const heading =
    special ??
    moveTitle ??
    buildObjectActionTitle({
      action,
      objectKind: kind,
      objectName: name ?? undefined,
    });
  return {
    appConnect,
    heading,
    title:
      special ??
      moveTitle ??
      (name ? buildObjectActionTitle({ action, objectName: name }) : heading),
  };
}
