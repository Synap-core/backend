/**
 * EVERY EXECUTOR ASKS FOR THE SPACE IT WRITES IN, OR SAYS WHY IT DOES NOT.
 *
 * A request is decided by people of its space, and what an approval writes
 * lands only where the approver holds a seat (`written-space.ts`). The set is
 * read from the registry the approval door dispatches on, so a new executor
 * joins it by existing and is red until it is in one of three places:
 *
 *  - `SEAT_ASKED_HERE`: the approval door asks for it;
 *  - `ASKS`: it asks itself, or the door it replays does, and how;
 *  - `ASKS_NOBODY`: it is right not to, and why.
 *
 * An entry of `ASKS` names what asks, and that name must be in the executor's
 * own code: one that stops calling it goes red.
 *
 * What it does NOT check: what the function it calls then does. The doors that
 * write a row themselves are run for real in
 * `request-decided-by-people-of-its-space.pglite.test.ts`.
 */
import { describe, expect, it } from "vitest";
import { proposalExecRegistry } from "../routers/proposals/execution-registry.js";
import { registerApproveExecutors } from "../routers/proposals/approve-executors.js";
import { SEAT_ASKED_HERE } from "../routers/proposals/written-space.js";

const SEAT = "asks for the approver's seat in the space, then replays the door";
const ROW = "replays the thing's own door, which asks where the thing is kept";
const GATE = "replays its door through the shared gate, which asks for a seat";
const IN_PROJECT = "asks for a seat in the project's space";
const IN_THAT_SPACE = "asks for a seat in the space it changes";
const OWNER_TOO = "the approver's seat, or the record's owner";
const DOCUMENT = "the approver's edit right on the document";
const SCHEMA = "the schema owner of the kind or field";
const NAMED_SPACE = "asks for a seat when it names a space";
const BOARD = "whoever may write on that board";
const BY_FILER = "judged on what the person it was asked for may see and write";
const THE_SESSION =
  "the session's own person, or whoever decides in the session's own space";
const WITH_ITS_SPACE = "asked with the space it finds it in (the helper)";

/** What asks (a name its code calls), and for what. */
const ASKS: Record<string, [asks: string, how: string]> = {
  "project/create": ["getWorkspaceMembership", SEAT],
  "project/update": ["getWorkspaceMembership", IN_PROJECT],
  "project/instantiate_from_playbook": ["getWorkspaceMembership", IN_PROJECT],
  "project/archive": ["getWorkspaceMembership", IN_PROJECT],
  "project/delete": ["getWorkspaceMembership", IN_PROJECT],
  "project/spawn_from_session": [
    "getWorkspaceMembership",
    "asks for a seat in the session's space",
  ],
  "project/file_entities": ["approveProjectFiling", BY_FILER],
  "link/delete": ["unlinkProjectFromWorkspace", BY_FILER],
  "tool/delete": ["createCaller", ROW],
  "tool/provisionWebhook": ["createCaller", ROW],
  "tool/setAuthBinding": ["createCaller", ROW],
  "tool/update": ["createCaller", ROW],
  "workspace/create": ["executeTemplateApplyApproval", "makes its own space"],
  "workspace/adopt": [
    "assertMayInstallTemplate",
    "whoever may install a template on the pod",
  ],
  "workspace/update": ["getWorkspaceMembership", IN_THAT_SPACE],
  "workspace/delete": ["getWorkspaceMembership", IN_THAT_SPACE],
  "workspace/archive": ["getWorkspaceMembership", IN_THAT_SPACE],
  "workspace/restore": ["getWorkspaceMembership", IN_THAT_SPACE],
  "workspaceMember/add": ["prepareMembershipReplay", IN_THAT_SPACE],
  "workspaceMember/remove": ["prepareMembershipReplay", IN_THAT_SPACE],
  "workspaceMember/updateRole": ["prepareMembershipReplay", IN_THAT_SPACE],
  "role/create": ["createCaller", GATE],
  "role/update": ["createCaller", ROW],
  "role/delete": ["getWorkspaceMembership", SEAT],
  "apiKey/create": ["getWorkspaceMembership", SEAT],
  "apiKey/update": ["getWorkspaceMembership", SEAT],
  "apiKey/delete": ["getWorkspaceMembership", SEAT],
  "property_def/create": [
    "createAndLinkPropertyDef",
    "a space's own procedure, for its members",
  ],
  "property_def/update": ["updatePropertyDef", SCHEMA],
  "property_def/retire": ["applyPropertyDefRetire", SCHEMA],
  "property_def/change_lifecycle_options": [
    "applyLifecycleOptionsChange",
    SCHEMA,
  ],
  "profile/create": ["materializeKindCreate", NAMED_SPACE],
  "profile/grant_access": ["getWorkspaceMembership", NAMED_SPACE],
  "profile/change_scope": ["getWorkspaceMembership", NAMED_SPACE],
  "profile/retire": ["applyProfileRetire", SCHEMA],
  "profile/merge": ["applyProfileMerge", SCHEMA],
  "profile/declare_lifecycle": ["applyKindLifecycle", SCHEMA],
  "pod_hygiene/cleanup_pack": [
    "applyCleanupPack",
    "each item through its own door",
  ],
  "entity/create": ["getWorkspaceMembership", SEAT],
  "entity/update": ["approverSeat", OWNER_TOO],
  "entity/update_pack": ["entityApproverCaller", SEAT],
  "entity/delete": ["approverSeat", OWNER_TOO],
  "entity/delete_pack": [
    "applyDeletePack",
    "each record by what the approver may write",
  ],
  "entity/restore": ["getWorkspaceMembership", SEAT],
  "entity/merge": ["getWorkspaceMembership", SEAT],
  "entity/purge": ["isPodAdmin", "a pod admin"],
  "entity/transition": [
    "statusWriteFrom",
    "whoever asked must still be able to move it, where the record is",
  ],
  "entity/renderer.set": ["assertMayWriteInSpace", WITH_ITS_SPACE],
  "facet/attach": ["approverSeat", OWNER_TOO],
  "facet/update": ["approverSeat", OWNER_TOO],
  "facet/detach": ["approverSeat", OWNER_TOO],
  "relation/update": ["assertWorkspaceWrite", ROW],
  "relation/delete": ["assertWorkspaceWrite", ROW],
  "document/release": [
    "promoteDocumentVersion",
    "a manager of the document's space",
  ],
  "document/delete": [
    "documentDeleteApprovalRefusal",
    "whoever may delete that document",
  ],
  "document/update": ["applyApprovedDocumentPatch", DOCUMENT],
  "document/section_update": ["applyApprovedDocumentPatch", DOCUMENT],
  "document/session_narrative_update": ["applyApprovedDocumentPatch", DOCUMENT],
  "document/refresher_section_update": ["applyApprovedDocumentPatch", DOCUMENT],
  "document/user_edit": ["applyApprovedDocumentPatch", DOCUMENT],
  "track/create": ["startTrack", IN_PROJECT],
  "track/update": ["assertWorkspaceWrite", IN_PROJECT],
  "track/assign_agent": ["assertWorkspaceWrite", IN_PROJECT],
  "rule/create": ["createRuleGoverned", GATE],
  "rule/update": ["updateRuleGoverned", GATE],
  "skill/create": ["insertSkillGoverned", GATE],
  "skill/update": ["createCaller", ROW],
  "skill/delete": ["assertWorkspaceWrite", ROW],
  "capability.run": [
    "assertApprovalTargetResolves",
    "asks for a seat before the run",
  ],
  "provider.action": [
    "assertApprovalTargetResolves",
    "asks for a seat before the call",
  ],
  "messaging.external.send": [
    "assertApprovalTargetResolves",
    "asks for a seat before the send",
  ],
  "capability.install": [
    "assertApproverMayInstall",
    "whoever may install that package where it lands",
  ],
  "capability.enable": [
    "createCaller",
    "whoever may turn each tool on, where it is kept",
  ],
  "capability/attach": ["createCaller", GATE],
  "capability/delete": [
    "createCaller",
    "its owner's right where it is kept; in no space, a pod admin",
  ],
  "view/create": ["getWorkspaceMembership", SEAT],
  "view/updateContent": [
    "getWorkspaceMembership",
    "asks for a seat in the view's space",
  ],
  "a2ai/join": ["getWorkspaceMembership", SEAT],
  "channel/create_branch": ["getWorkspaceMembership", SEAT],
  "channel/merge_branch": ["getWorkspaceMembership", SEAT],
  "channel/create_external": ["getWorkspaceMembership", SEAT],
  "channel/bind": ["getWorkspaceMembership", SEAT],
  "channel/unbind": ["getWorkspaceMembership", SEAT],
  "knowledgeKey/update": ["assertMayWriteInSpace", WITH_ITS_SPACE],
  "knowledgeKey/archive": ["assertMayWriteInSpace", WITH_ITS_SPACE],
  "automation.send": [
    "assertWorkspaceWrite",
    "the automation's owner only; a post into a space, with a writing seat there",
  ],
  "automation/execute": ["createCaller", ROW],
  "automation/activate": ["createCaller", ROW],
  "automation/update": ["createCaller", ROW],
  "automation/delete": ["createCaller", ROW],
  "automation/archive": ["createCaller", ROW],
  "cell/define": [
    "applyCellDefineProposal",
    "an owner or admin of the space (the cell rung)",
  ],
  "cell/allow_sites": [
    "setCellSites",
    "an owner or admin of the space (the cell rung)",
  ],
  "widget/register": [
    "applyCellDefineProposal",
    "an owner or admin of the space (the cell rung)",
  ],
  "cell/install": [
    "cellInstallRefusal",
    "whoever may install a cell in that space",
  ],
  "cell/retire": [
    "cellRetireRefusal",
    "whoever may retire a cell in that space",
  ],
  "playbook/create": ["getWorkspaceMembership", SEAT],
  "playbook/update": ["getWorkspaceMembership", SEAT],
  "playbook/archive": ["getWorkspaceMembership", SEAT],
  "playbook/run": ["getWorkspaceMembership", SEAT],
  "playbook/promote": ["createCaller", ROW],
  "playbook/set_run_choice": [
    "createCaller",
    "the person's own choice, theirs to approve",
  ],
  "focus_session/update": ["assertMayChangeSession", THE_SESSION],
  "focus_session/assign_agent": ["assertMayChangeSession", THE_SESSION],
  "focus_session/remove_agent": ["approveAgentRemoval", THE_SESSION],
  "focus_session/dev.plan_approval": ["applyDevApproval", THE_SESSION],
  "focus_session/dev.deploy_approval": ["applyDevApproval", THE_SESSION],
  "focus_session/playbook.stage_gate": ["assertMayChangeSession", THE_SESSION],
  "focus_session/orchestrate": [
    "personOfApprovedRequest",
    "the request's own person only, over sessions of their own",
  ],
  "track/playbook.stage_gate": [
    "assertMayWriteInSpace",
    "whoever decides in the space of the goal's project, or its own person",
  ],
  "playbook_run/update": ["assertMayWriteInSpace", WITH_ITS_SPACE],
  "observation/observation.accept": ["assertMayWriteInSpace", WITH_ITS_SPACE],
  "whiteboard/place": ["resolveBoardForApprover", BOARD],
  "whiteboard/update_shapes": ["approveBoardChange", BOARD],
  "whiteboard/delete_shapes": ["approveBoardChange", BOARD],
  "surface/create": [
    "applyCreateSurface",
    "a member of the space it is kept in",
  ],
  "surface/attach": ["applyApprovedSurfaceLink", BY_FILER],
  "surface/detach": ["applyApprovedSurfaceLink", BY_FILER],
  "webhook/inbound_source.connect": ["assertPodAdmin", "a pod admin"],
  "personality/create": ["approve(", "whoever may write that personality"],
  "personality/update": ["approve(", "whoever may write that personality"],
  "personality/archive": ["approve(", "whoever may write that personality"],
};

const OWN_ACCOUNT = "the person's own account";
const OWN_SECRET = "the person's own secret";
const OWN_AGENT = "the person's own agent, in no space";
const POD_SETTING = "a setting of the pod, in no space";
const CREDENTIAL = "a tool's credential, in no space; the tool's door asks";

/** It writes in no space, or something the review ladder judged whole. */
const ASKS_NOBODY: Record<string, string> = {
  "messaging/delete_account": OWN_ACCOUNT,
  "messaging/import_history": OWN_ACCOUNT,
  "channel/delete_external": "a conversation of the person's own account",
  "connection/delete_account": OWN_ACCOUNT,
  "library/organize": "the person's own Library",
  "secret/delete": OWN_SECRET,
  "vault/vault.request": OWN_SECRET,
  "vault/grant": OWN_SECRET,
  "capability/add_credential": CREDENTIAL,
  "capability/update_credential": CREDENTIAL,
  "capability/delete_credential": CREDENTIAL,
  "app/connect": "what an app may do for its person, in no space",
  "agent/connect": OWN_AGENT,
  "agent/updateCapabilities": OWN_AGENT,
  "agent/wear_role": OWN_AGENT,
  "agent/held_writes": "each write is made again through its own door",
  "agentDuty/create": POD_SETTING,
  "trusted_issuer/trusted_issuer.widen_scopes": POD_SETTING,
  "aiProvider/create": POD_SETTING,
  "aiProvider/update": POD_SETTING,
  "aiProvider/delete": POD_SETTING,
  "capability/capability.update": POD_SETTING,
  "agentTemplate/update": POD_SETTING,
  "installation/request": "the person's own computer",
  "share/create": "approved as it was filed, by its own rule",
  "relation/expose": "a sharing, approved as it was filed",
  "*/*":
    "no executor of its own: the worker writes it in the space it is filed " +
    "in, which the review ladder judges",
};

/** Asked for at the approval door, then written by the worker. */
const WRITTEN_BY_THE_WORKER = new Set(["cell/create"]);

registerApproveExecutors();
const executors = () => proposalExecRegistry.getAll();
/** The registered executors that are not in exactly one place. */
const unplaced = () =>
  executors()
    .map((e) => e.key as string)
    .filter(
      (key) =>
        [SEAT_ASKED_HERE, ASKS, ASKS_NOBODY].filter((t) =>
          Object.hasOwn(t, key)
        ).length !== 1
    );

describe("every executor asks for the space it writes in, or says why not", () => {
  it("each one is in exactly one place", () => {
    expect(executors().length).toBeGreaterThan(100);
    expect(
      unplaced(),
      "an executor that writes in a space asks for the approver's seat there: " +
        "add its door to SEAT_ASKED_HERE, or say here what asks, or why it need not"
    ).toEqual([]);
  });

  it("no entry outlives its executor", () => {
    const known = new Set<string>(executors().map((e) => e.key));
    expect(
      Object.keys({ ...SEAT_ASKED_HERE, ...ASKS, ...ASKS_NOBODY }).filter(
        (key) => !known.has(key) && !WRITTEN_BY_THE_WORKER.has(key)
      )
    ).toEqual([]);
  });

  it("what is said to ask is in the executor's own code", () => {
    const silent = executors().flatMap((e) => {
      const asks = Object.hasOwn(ASKS, e.key) ? ASKS[e.key]![0] : null;
      return asks && !e.execute.toString().includes(asks) ? [e.key] : [];
    });
    expect(silent).toEqual([]);
  });

  it("every one has its reason, in words", () => {
    for (const why of [
      ...Object.values(ASKS).map(([, how]) => how),
      ...Object.values(ASKS_NOBODY),
    ])
      expect(why.length).toBeGreaterThan(8);
  });

  // Last: it stays registered.
  it("a new executor is red until it is placed", () => {
    proposalExecRegistry.register({
      key: "made_up/create",
      execute: async () => ({ success: true }),
    } as never);
    expect(unplaced()).toEqual(["made_up/create"]);
  });
});
