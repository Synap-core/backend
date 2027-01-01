/**
 * A request's title — what APPROVING WILL DO, in words. The ONE title
 * reader: pod admin's review page, Review, History, the session page and the
 * presence prompt read it (moved from pod admin's `proposal-heading.ts` on
 * 30 Nov 2026, plan 3.1); the server's display door (`proposalDisplaySummary`,
 * every proposal read and MCP reply) and the needs-you row read it too (wave
 * 2, 30 Nov 2026), so a request has one title everywhere it has a reading.
 *
 * An Application asking for reach (`app/connect`) reads "<app> asks for
 * access" with one line per space, through the ONE wording every door shares
 * (`describeAppConnectProposal`); an agent's held-writes pack
 * (`agent/held_writes`) names the agent whose writes wait
 * (`describeHeldWritesProposal`) — it read "Held writes Agent"; a tool run
 * (`capability.run`) is the call it makes, its action and its tool ("Create
 * server · Hetzner cloud", the pod's `review.toolRun`) — it read "Run Tool";
 * a deploy approval names the step, commit and repo it lets ship
 * (`describeDevDeployProposal`) — it read "Approve deploy Session …"; a
 * workspace template's install names the space it makes ("Install the
 * Finance space", `./market-install.ts`) — it read "Install Tool"; a
 * capture says what it saves ("Save 3 decisions", `./capture.ts`) — it read
 * "Import"; an import says how many files it brings in ("Import 239 files",
 * `./import.ts`) — it read "Capture"; every other proposal is its imperative verb + noun
 * (`buildObjectActionTitle`), never the raw `proposalType` token.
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
} from "../intent.js";
import { describeHeldWritesProposal } from "../deferred-writes.js";
import { describeDevDeployProposal } from "../dev-deploy.js";
import { describeVerbRunProposal, reviewToolRun } from "../capability-run.js";
import { describeMarketInstallProposal } from "./market-install.js";
import { describeAutomationSendProposal } from "./outbound.js";
import { proposalsT } from "../copy.js";
import {
  buildObjectActionTitle,
  humanizeToken,
  resolveActionLabel,
} from "../../vocabulary/index.js";
import { captureTitle, captureView } from "./capture.js";
import { deletePackTitle } from "./delete-pack.js";
import { importTitle, isImportGraph } from "./import.js";
import { readingKindOf } from "./registry.js";
import {
  isPackageInstall,
  proposalSubjectKind,
  proposalSubjectName,
} from "./subject.js";
import { statusMoveView } from "./status-move.js";
import { credentialUpdateView } from "./credential-update.js";

export interface ProposalHeading {
  /** What approving does, as a sentence: the verb, the kind and the name. */
  heading: string;
  /** The header's words beside the object's glyph: no kind when it is named. */
  title: string;
  /** Present only for a readable app/connect request — its lines replace the raw payload. */
  appConnect: AppConnectSummary | null;
  /**
   * The heading is only the generic verb + noun (`buildObjectActionTitle`):
   * no reading of this type said more. The pod's display door
   * (`proposalDisplaySummary`) and the needs-you row take the reader's
   * heading whenever this is false, and keep their own fallback (the agent's
   * stored summary when it names the object) only when it is true.
   */
  generic: boolean;
  /**
   * The heading names what ONE request's update sets (`Set session on "X"`:
   * an entity's properties, a process's or space's fields). A card grouping several requests must not say it: it would name the
   * first request's keys for all of them.
   */
  setsProperties: boolean;
}

/**
 * The property names an entity update sets, when that is ALL it does (a
 * payload of `{entityId, properties}`): at most three, each NAMED BY THE POD'S
 * OWN LABEL for the property (`propertyLabels`, the property def's label, in
 * the pod's language). A key with no label is not named (humanizing a raw key
 * would be English-only): the whole reading is then null and the title is the
 * generic update.
 */
function propertySetKeys(
  p: { targetType?: string | null; proposalType?: string | null },
  payload: unknown,
  labels: Readonly<Record<string, string>> | null | undefined
): string[] | null {
  if (p.targetType !== "entity") return null;
  const type = String(p.proposalType ?? "");
  if (type.slice(type.lastIndexOf(".") + 1) !== "update") return null;
  if (!payload || typeof payload !== "object") return null;
  const { properties, ...rest } = payload as Record<string, unknown>;
  if (!properties || typeof properties !== "object") return null;
  if (Object.keys(rest).some((k) => k !== "entityId" && k !== "id"))
    return null;
  const keys = Object.keys(properties);
  if (keys.length === 0 || keys.length > 3) return null;
  const named = keys.map((k) => labels?.[k]?.trim());
  return named.every((l): l is string => !!l)
    ? named.map((l) => l.toLowerCase())
    : null;
}

/** Payload keys that address the target or pick the write, never a change. */
const ADDRESS_KEYS = new Set(["id", "playbookId", "workspaceId", "operation"]);
/** Space operations whose other keys ARE the fields they set. */
const SPACE_FIELD_OPERATIONS = new Set([
  "set_primary_surface",
  "set_identity_icon",
  "set_intelligence_service",
  "set_pod_visibility",
]);

/**
 * The fields a process or space update sets, at most three, spelled by the
 * vocabulary door. Null (the generic update) for a rename (it shows the name it
 * asks for), an attach/enrol, and any operation that is not a field write.
 */
function changedFieldNames(
  p: { targetType?: string | null; proposalType?: string | null },
  payload: unknown
): string[] | null {
  if (p.targetType !== "playbook" && p.targetType !== "workspace") return null;
  const type = String(p.proposalType ?? "");
  if (type.slice(type.lastIndexOf(".") + 1) !== "update") return null;
  if (!payload || typeof payload !== "object") return null;
  const { operation } = payload as { operation?: unknown };
  if (operation !== undefined && !SPACE_FIELD_OPERATIONS.has(String(operation)))
    return null;
  const keys = Object.keys(payload).filter(
    (k) => !ADDRESS_KEYS.has(k) && !k.startsWith("__")
  );
  if (keys.length === 0 || keys.length > 3) return null;
  if (keys.some((k) => /^(name$|(add|remove|enroll|unenroll)[A-Z])/.test(k)))
    return null;
  return keys.map((k) => humanizeToken(k.replace(/Id$/, "")).toLowerCase());
}

/**
 * `subProject` / `movesTo`: what the pod wrote for the reader (`goal-*-words`),
 * the summary with it. A revise cannot plant them: `keepGoalRequest` drops both.
 */
function saysMoreThanTheGoal(payload: unknown): boolean {
  if (!payload || typeof payload !== "object") return false;
  const { movesTo, subProject } = payload as Record<string, unknown>;
  return typeof movesTo === "string" || typeof subProject === "string";
}

function viewCopyTitle(
  p: { targetType?: string | null },
  payload: unknown
): string | null {
  if (p.targetType !== "share" || !payload || typeof payload !== "object") {
    return null;
  }
  const { op, viewName, inviteEmail } = payload as Record<string, unknown>;
  return op === "share_view" &&
    typeof viewName === "string" &&
    typeof inviteEmail === "string"
    ? proposalsT()("proposals.reading.viewCopy.heading", {
        name: viewName,
        email: inviteEmail,
      })
    : null;
}

export function proposalHeading(
  p: {
    targetType?: string | null;
    targetId?: string | null;
    targetName?: string | null;
    /** The pod's resolved refs (`objectRefs`): a name the row did not store. */
    objectRefs?: unknown;
    /** The target's own kind as the pod read it (an entity's profile slug, a skill's `skillObjectKind`). */
    targetProfileSlug?: string | null;
    /** The pod's label per property key a property-only update sets (property defs). */
    propertyLabels?: Record<string, string> | null;
    proposalType?: string | null;
    /** The agent that filed it, as the pod resolved its name. */
    agentActorName?: string | null;
    /** The pod's review; a tool run carries the call (`toolRun`). */
    review?: unknown;
    /** A lifecycle move, as the pod resolved it (`statusMove`). */
    statusMove?: unknown;
    /** The stored envelope (`proposals.data`): a capture says so (`graphSource`). */
    data?: unknown;
    /**
     * The request as the pod rebuilt it: its payload and the agent's own
     * summary (the same shape `ProposalReadingRow.request` takes, so every
     * reader of a row — the page, History — passes it as it has it).
     */
    request?: { data?: unknown; summary?: string | null } | null;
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
      ? proposalsT()("proposals.reading.toolRun.heading", {
          action: toolRun.action,
          tool: toolRun.tool,
        })
      : toolRun.action
    : null;
  const action = String(p.proposalType ?? "change");
  const name = proposalSubjectName(p, payload);
  const kind = p.targetType
    ? proposalSubjectKind(
        {
          targetType: String(p.targetType),
          targetProfileSlug: p.targetProfileSlug,
          proposalType: p.proposalType,
        },
        payload
      )
    : "";
  const special =
    appConnect?.title ??
    heldWrites?.title ??
    // A ship verb names its act ("Merge app-bases#12 into main at
    // a524c103"), before the generic "<action> · <tool>" of a tool run.
    describeVerbRunProposal({ proposalType: p.proposalType, data: payload })
      ?.title ??
    // A workspace template's install names the space it makes ("Install the
    // Finance space"), never "Install Tool" (report 7aed31fc).
    describeMarketInstallProposal({
      proposalType: p.proposalType,
      data: payload,
    })?.title ??
    toolRunTitle ??
    // Many records removed at once: what goes, counted by kind.
    deletePackTitle(p.data, payload) ??
    describeDevDeployProposal({ proposalType: p.proposalType, data: payload })
      ?.title ??
    // A send an automation planned says what leaves and where.
    describeAutomationSendProposal({
      proposalType: p.proposalType,
      data: payload,
    })?.title ??
    null;
  // A capture says what it saves ("Save 3 decisions"), from the pod's graph;
  // the import of a process's app (`playbook_app`) keeps the generic title.
  const capture =
    !special && readingKindOf(p) === "capture" ? captureView(p, payload) : null;
  const saves = capture ? captureTitle(capture) : null;
  // An import says how many files it brings in ("Import 239 files"), never
  // the capture's word it shares a type with (`./import.ts`).
  const imported =
    !special &&
    !saves &&
    isImportGraph({ proposalType: p.proposalType, data: p.data, payload })
      ? importTitle(p.data, payload)
      : null;
  // A lifecycle move names where it goes, in the kind's own word: `Move
  // "lab/dev-flow-lab#7" to Merged`, never a bare "Move" over raw keys.
  const move = statusMoveView(p.statusMove);
  const moveTitle =
    !special && move && name
      ? proposalsT()("proposals.reading.move.heading", {
          verb: resolveActionLabel("move", "imperative"),
          name,
          status: move.to.label,
        })
      : null;
  // A release names the document it releases ("Release a version of
  // "Plan""): the generic verb would humanize the bare token, in English only.
  const releaseTitle =
    !special && name && readingKindOf(p) === "release"
      ? proposalsT()("proposals.reading.release.heading", { name })
      : null;
  // A copy of a view for one person says what goes and to whom ("Send a copy
  // of "Open deals" to zoe@example.com"), never "Create Share".
  const viewCopy = !special ? viewCopyTitle(p, payload) : null;
  // A credential request says which one, and whether it adds or replaces.
  const credential =
    !special && readingKindOf(p) === "credentialUpdate"
      ? credentialUpdateView(payload)
      : null;
  const credentialTitle = credential?.name
    ? proposalsT()(
        credential.adds
          ? "proposals.reading.credential.add"
          : credential.needsKey
            ? "proposals.reading.credential.replaceKey"
            : "proposals.reading.credential.change",
        { name: credential.name }
      )
    : null;
  // A goal's request that opens a sub-project or moves the goal is titled by
  // the pod, for this reader ("Move "X" from A to B"): the payload then holds
  // that in words, not the ids behind it.
  const goalAsk =
    !special && p.targetType === "track" && saysMoreThanTheGoal(payload)
      ? p.request?.summary?.trim() || null
      : null;
  // A credential attached to a tool, or detached, is titled by the pod: the
  // payload holds ids, and the sentence names the secret and the tool.
  const toolCredential =
    !special &&
    p.targetType === "tool" &&
    (action === "bindCredential" || action === "unbindCredential")
      ? p.request?.summary?.trim() || null
      : null;
  // An update that only sets properties or fields says which, on what: `Set
  // session on "<PR title>"`, never a bare "Update" that says nothing.
  const setProps =
    !special && name
      ? (propertySetKeys(p, payload, p.propertyLabels) ??
        changedFieldNames(p, payload))
      : null;
  const setTitle =
    setProps && name
      ? proposalsT()("proposals.reading.setProperty.heading", {
          verb: resolveActionLabel("set", "imperative"),
          properties: setProps.join(", "),
          name,
        })
      : null;
  const read =
    special ??
    saves?.heading ??
    imported ??
    moveTitle ??
    releaseTitle ??
    viewCopy ??
    credentialTitle ??
    goalAsk ??
    toolCredential ??
    setTitle;
  const heading =
    read ??
    buildObjectActionTitle({
      action,
      objectKind: kind,
      ofRecord: p.targetType === "entity",
      objectName: name ?? undefined,
    });
  return {
    appConnect,
    // A package install is a reading of its own: its kind and name come from
    // the package (`proposalSubjectKind`), which the display door's fallback
    // (a payload `profileSlug`, else the `capability` target) cannot see; it
    // read "Install Tool" there (finding bc420849).
    generic: read === null && !isPackageInstall(p),
    setsProperties: setTitle !== null && read === setTitle,
    heading,
    title:
      special ??
      saves?.title ??
      imported ??
      moveTitle ??
      releaseTitle ??
      viewCopy ??
      credentialTitle ??
      goalAsk ??
      toolCredential ??
      setTitle ??
      (name ? buildObjectActionTitle({ action, objectName: name }) : heading),
  };
}
