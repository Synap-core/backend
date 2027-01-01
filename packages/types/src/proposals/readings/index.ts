/**
 * `@synap-core/types/proposals/readings`: ONE reading per type of request,
 * written once and drawn by every surface (plan 3.1, founder 29 Nov 2026).
 *
 * `readProposal(row)` answers what a request IS for a reader: its declared
 * key, its title (what approving does, in words) and its body, a closed union
 * every surface switches on. Only the drawing stays per surface (React for pod
 * admin and the desktop app, React Native for relay).
 *
 * INPUTS. The row and what the pod already projects on it (`statusMove`,
 * `before`, `sessionStage`, `sessionOutputs`, `review.graph`,
 * `review.toolRun`, `objectRefs`). A reader never re-parses a raw payload into
 * labels: when a projection is absent (a request arriving by socket), the body
 * is `generic`, said honestly, never a guess.
 *
 * Pure and React-Native-safe: no `window`, storage or node import; only this
 * package's own leaves.
 */

import { proposalHeading, type ProposalHeading } from "./title.js";
import { statusMoveView, type StatusMoveView } from "./status-move.js";
import {
  sessionUpdateView,
  type SessionName,
  type SessionUpdateView,
} from "./session-update.js";
import { captureView, type CaptureView } from "./capture.js";
import { dutyRequestView, type DutyRequestView } from "./duty.js";
import { outboundFlowView, type OutboundFlow } from "./outbound.js";
import { readDeletePack, type DeletePackKindCount } from "../item-pack.js";
import { releaseRequestView, type ReleaseRequestView } from "./release.js";
import {
  personalityRequestView,
  type PersonalityRequestView,
} from "./personality.js";
import {
  credentialUpdateView,
  type CredentialUpdateView,
} from "./credential-update.js";
import {
  knowledgeKeyRequestView,
  type KnowledgeKeyRequestView,
} from "./knowledge-key.js";
import { fieldsView, type FieldsView } from "./fields.js";
import { PROPOSAL_READINGS, readingKeyOf } from "./registry.js";

export {
  PROPOSAL_READINGS,
  READING_KINDS,
  readingKeyOf,
  readingKindOf,
  type ReadingKind,
} from "./registry.js";
export { proposalHeading, type ProposalHeading } from "./title.js";
export {
  changeSentence,
  sameChange,
  type ChangeSentenceRow,
} from "./change-sentence.js";
export {
  fieldLine,
  fieldsView,
  groupLines,
  isOtherChange,
  type FieldGroup,
  type FieldRecord,
  type FieldRow,
  type FieldsRow,
  type FieldState,
  type FieldsView,
} from "./fields.js";
export { deletePackTitle } from "./delete-pack.js";
export {
  IMPORT_GRAPH_PROPOSAL_TYPES,
  importFileCount,
  importTitle,
  isImportGraph,
} from "./import.js";
export {
  proposalProfileSlug,
  proposalSubjectKind,
  proposalSubjectName,
} from "./subject.js";
export {
  MOVE_SAYS_REASON,
  statusMoveView,
  type StatusMoveView,
  type StatusSide,
} from "./status-move.js";
export {
  SESSION_UPDATE_KEYS,
  sessionUpdateView,
  type SessionCriterionRow,
  type SessionName,
  type SessionNames,
  type SessionOutputRow,
  type SessionRosterChange,
  type SessionUpdateView,
} from "./session-update.js";
export { dutyRequestView, type DutyRequestView } from "./duty.js";
export {
  credentialUpdateView,
  type CredentialUpdateView,
} from "./credential-update.js";
export {
  KNOWLEDGE_KEY_EXCERPT_CHARS,
  knowledgeKeyRequestView,
  type KnowledgeKeyExcerpt,
  type KnowledgeKeyRequestView,
} from "./knowledge-key.js";
export { releaseRequestView, type ReleaseRequestView } from "./release.js";
export {
  personalityRequestView,
  type PersonalityFields,
  type PersonalityRequestView,
} from "./personality.js";
export {
  MARKET_INSTALL_PROPOSAL_TYPE,
  describeMarketInstallProposal,
  type MarketInstallReading,
} from "./market-install.js";
export {
  OUTBOUND_TYPES,
  outboundFlowView,
  outboundTypeOf,
  reviewOutbound,
  type OutboundFlow,
  type OutboundRef,
  type OutboundRow,
  type OutboundType,
  type ProposalOutbound,
} from "./outbound.js";
export {
  FAILURE_HANDLING_ACTIONS,
  failureHandlingAction,
  failureHandlingView,
  type FailureHandlingAction,
  type FailureHandlingRow,
  type FailureHandlingView,
} from "./failure.js";
export {
  CAPTURE_GRAPH_SOURCE,
  captureTitle,
  captureView,
  isCaptureGraph,
  type CaptureGroup,
  type CaptureView,
} from "./capture.js";

export {
  RECORD_FIELDS_SHOWN,
  UNCHANGED_FIELDS_SHOWN,
  decidedLine,
  documentLayerTitle,
  frameStateOf,
  isApplied,
  landedDocumentOf,
  leaveOutRefs,
  leftOutRefs,
  readObjectLayer,
  targetReadOf,
  undoNeedsConfirm,
  type DecidedBy,
  type DecidedLine,
  type FrameState,
  type LayerOp,
  type LayerRow,
  type ObjectLayerInput,
  type ObjectLayerOp,
  type ObjectLayerValues,
  type ObjectLayerView,
  type ObjectRecord,
  type ObjectRecordField,
  type RowMark,
  type TargetRead,
} from "./object.js";
export {
  changeRuns,
  changeRunSpans,
  type ChangeRunSpan,
  fenceFrontMatter,
  objectTextPath,
  recordTextLayer,
  textIsObject,
} from "./object-text.js";
export {
  foldUnchangedRows,
  isUnchanged,
  sessionLayer,
  sessionUpdateChanges,
  updatedSessionId,
  type RowFold,
  type SessionCriterionLayerRow,
  type SessionLayerView,
  type SessionLike,
  type SessionOutputLayerRow,
  type SessionRowMark,
} from "./object-session.js";
export {
  readStages,
  stageLayer,
  type StageFieldChange,
  type StageFieldKey,
  type StageLayerRow,
  type StageLayerView,
} from "./object-stages.js";
export {
  notAppliedReport,
  stoppedGraphReport,
  type FailedItem,
  type NotAppliedItem,
  type KindMissingView,
  type StoppedGraphReport,
  type StoppedItem,
} from "./stopped-graph.js";
export {
  memberFixAct,
  memberRepairInput,
  readMemberFixAnswer,
  readMemberFixes,
  type MemberFixAct,
  type MemberFixView,
} from "./member-fixes.js";
export {
  alwaysContextOf,
  alwaysOffered,
  alwaysOptionsOf,
  alwaysRefused,
  filingFor,
  saveAlways,
  waitingFor,
  type AlwaysDoors,
  type AlwaysForAnswer,
  type AlwaysRuleFacts,
  type AlwaysRuleRequest,
  type AlwaysSaved,
} from "./always-sheet.js";

/** What a reader draws in the request's middle block. Closed. */
export type ProposalReadingBody =
  | { kind: "statusMove"; move: StatusMoveView }
  | { kind: "sessionUpdate"; update: SessionUpdateView }
  | { kind: "capture"; capture: CaptureView }
  | { kind: "duty"; duty: DutyRequestView }
  | { kind: "outbound"; flow: OutboundFlow }
  | { kind: "release"; release: ReleaseRequestView }
  /** What goes: how many, and by kind, most first. */
  | { kind: "removal"; total: number; kinds: DeletePackKindCount[] }
  | { kind: "personality"; personality: PersonalityRequestView }
  | { kind: "credentialUpdate"; credential: CredentialUpdateView }
  | { kind: "knowledgeKey"; knowledgeKey: KnowledgeKeyRequestView }
  /** Its fields, before and after, or the records it holds. */
  | { kind: "fields"; fields: FieldsView }
  | { kind: "generic" };

export interface ProposalReading {
  /** The declared key the row is read under (`readingKeyOf`). */
  key: string;
  /** What approving does, in words (`proposalHeading`). */
  heading: ProposalHeading;
  body: ProposalReadingBody;
}

/** A request row as `proposals.get` returns it; every field optional. */
export interface ProposalReadingRow {
  targetType?: string | null;
  targetId?: string | null;
  targetName?: string | null;
  proposalType?: string | null;
  agentActorName?: string | null;
  objectRefs?: unknown;
  /** The stored envelope (`proposals.data`). */
  data?: unknown;
  /** The request as the pod rebuilt it: its payload and the agent's summary. */
  request?: { data?: unknown; summary?: string | null } | null;
  /** The pod's review projection (`graph`, `toolRun`, …). */
  review?: unknown;
  /** A lifecycle move, as the pod resolved it. */
  statusMove?: unknown;
  /** A session update: the session as it was when the row was filed. */
  before?: unknown;
  /** A session update: the step's name, as the session declares it. */
  sessionStage?: unknown;
  /** A session update: the named outputs' labels, as the session declares them. */
  sessionOutputs?: unknown;
}

const str = (v: unknown): string | null =>
  typeof v === "string" && v.trim() ? v.trim() : null;

function sessionNameOf(raw: unknown): SessionName | null {
  if (!raw || typeof raw !== "object") return null;
  const { key, label } = raw as { key?: unknown; label?: unknown };
  const k = str(key);
  const l = str(label);
  return k && l ? { key: k, label: l } : null;
}

/** The removals of ONE thing, and its kind. */
const ONE_REMOVED: Readonly<Record<string, string>> = {
  "secret/delete": "secret",
  "connection/delete_account": "connection",
};

function bodyOf(
  row: ProposalReadingRow,
  payload: unknown
): ProposalReadingBody {
  switch (PROPOSAL_READINGS[readingKeyOf(row)]) {
    case "statusMove": {
      const move = statusMoveView(row.statusMove);
      return move ? { kind: "statusMove", move } : { kind: "generic" };
    }
    case "sessionUpdate": {
      const update = sessionUpdateView(payload, row.before ?? null, {
        stage: sessionNameOf(row.sessionStage),
        outputs: Array.isArray(row.sessionOutputs)
          ? row.sessionOutputs.flatMap((o) => sessionNameOf(o) ?? [])
          : null,
      });
      return update ? { kind: "sessionUpdate", update } : { kind: "generic" };
    }
    case "capture": {
      const capture = captureView(row, payload);
      return capture ? { kind: "capture", capture } : { kind: "generic" };
    }
    case "duty": {
      const duty = dutyRequestView(payload);
      return duty ? { kind: "duty", duty } : { kind: "generic" };
    }
    case "outbound": {
      const flow = outboundFlowView(row, payload);
      return flow ? { kind: "outbound", flow } : { kind: "generic" };
    }
    case "removal": {
      // One thing: the request names it (its title), nothing to count.
      const one = ONE_REMOVED[readingKeyOf(row)];
      if (one)
        return {
          kind: "removal",
          total: 1,
          kinds: [{ kind: one, count: 1 }],
        };
      const pack = readDeletePack(payload) ?? readDeletePack(row.data);
      return pack
        ? { kind: "removal", total: pack.total, kinds: pack.kinds }
        : { kind: "generic" };
    }
    case "release": {
      const release = releaseRequestView(payload);
      return release ? { kind: "release", release } : { kind: "generic" };
    }
    case "personality": {
      const personality = personalityRequestView(payload, row.proposalType);
      return personality
        ? { kind: "personality", personality }
        : { kind: "generic" };
    }
    case "credentialUpdate": {
      const credential = credentialUpdateView(payload);
      return credential
        ? { kind: "credentialUpdate", credential }
        : { kind: "generic" };
    }
    case "knowledgeKey": {
      const knowledgeKey = knowledgeKeyRequestView(payload, row.proposalType);
      return knowledgeKey
        ? { kind: "knowledgeKey", knowledgeKey }
        : { kind: "generic" };
    }
    case "fields": {
      const fields = fieldsView(row, payload);
      return fields ? { kind: "fields", fields } : { kind: "generic" };
    }
    default:
      return { kind: "generic" };
  }
}

/** The request's reading: its key, its title and its body. */
export function readProposal(row: ProposalReadingRow): ProposalReading {
  const payload = row.request?.data ?? row.data;
  return {
    key: readingKeyOf(row),
    heading: proposalHeading(row, payload),
    body: bodyOf(row, payload),
  };
}
