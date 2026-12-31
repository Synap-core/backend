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
 * What it does NOT check: that the words of `ASKS` are true. The doors that
 * write a row themselves are run for real in
 * `request-decided-by-people-of-its-space.pglite.test.ts`.
 */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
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
const WITH_ITS_SPACE = "asked with the space it finds it in (the helper)";

/** It asks itself, or the door it replays does. */
const ASKS: Record<string, string> = {
  "project/create": SEAT,
  "project/update": IN_PROJECT,
  "project/instantiate_from_playbook": IN_PROJECT,
  "project/archive": IN_PROJECT,
  "project/delete": IN_PROJECT,
  "project/spawn_from_session": "asks for a seat in the session's space",
  "project/file_entities": BY_FILER,
  "link/delete": BY_FILER,
  "tool/delete": ROW,
  "tool/provisionWebhook": ROW,
  "tool/setAuthBinding": ROW,
  "tool/update": ROW,
  "workspace/create": "makes its own space",
  "workspace/adopt": "whoever may install a template on the pod",
  "workspace/update": IN_THAT_SPACE,
  "workspace/delete": IN_THAT_SPACE,
  "workspace/archive": IN_THAT_SPACE,
  "workspace/restore": IN_THAT_SPACE,
  "workspaceMember/add": IN_THAT_SPACE,
  "workspaceMember/remove": IN_THAT_SPACE,
  "workspaceMember/updateRole": IN_THAT_SPACE,
  "role/create": GATE,
  "role/update": ROW,
  "role/delete": SEAT,
  "apiKey/create": SEAT,
  "apiKey/update": SEAT,
  "apiKey/delete": SEAT,
  "property_def/create": "a space's own procedure, for its members",
  "property_def/update": SCHEMA,
  "property_def/retire": SCHEMA,
  "property_def/change_lifecycle_options": SCHEMA,
  "profile/create": NAMED_SPACE,
  "profile/grant_access": NAMED_SPACE,
  "profile/change_scope": NAMED_SPACE,
  "profile/retire": SCHEMA,
  "profile/merge": SCHEMA,
  "profile/declare_lifecycle": SCHEMA,
  "pod_hygiene/cleanup_pack": "each item through its own door",
  "entity/create": SEAT,
  "entity/update": OWNER_TOO,
  "entity/update_pack": SEAT,
  "entity/delete": OWNER_TOO,
  "entity/delete_pack": "each record by what the approver may write",
  "entity/restore": SEAT,
  "entity/merge": SEAT,
  "entity/purge": "a pod admin",
  "entity/transition":
    "whoever asked must still be able to move it, where the record is",
  "entity/renderer.set": WITH_ITS_SPACE,
  "facet/attach": OWNER_TOO,
  "facet/update": OWNER_TOO,
  "facet/detach": OWNER_TOO,
  "relation/update": ROW,
  "relation/delete": ROW,
  "document/release": "a manager of the document's space",
  "document/delete": "whoever may delete that document",
  "document/update": DOCUMENT,
  "document/section_update": DOCUMENT,
  "document/session_narrative_update": DOCUMENT,
  "document/refresher_section_update": DOCUMENT,
  "document/user_edit": DOCUMENT,
  "track/create": IN_PROJECT,
  "track/update": IN_PROJECT,
  "track/assign_agent": IN_PROJECT,
  "rule/create": GATE,
  "rule/update": GATE,
  "skill/create": GATE,
  "skill/update": ROW,
  "skill/delete": ROW,
  "capability.run": "asks for a seat before the run",
  "provider.action": "asks for a seat before the call",
  "messaging.external.send": "asks for a seat before the send",
  "capability.install": "whoever may install that package where it lands",
  "capability.enable": "whoever may turn each tool on, where it is kept",
  "capability/attach": GATE,
  "view/create": SEAT,
  "view/updateContent": "asks for a seat in the view's space",
  "a2ai/join": SEAT,
  "channel/create_branch": SEAT,
  "channel/merge_branch": SEAT,
  "channel/create_external": SEAT,
  "channel/bind": SEAT,
  "channel/unbind": SEAT,
  "knowledgeKey/update": WITH_ITS_SPACE,
  "knowledgeKey/archive": WITH_ITS_SPACE,
  "automation/execute": ROW,
  "automation/activate": ROW,
  "automation/update": ROW,
  "automation/delete": ROW,
  "automation/archive": ROW,
  "cell/define": "an owner or admin of the space (the cell rung)",
  "widget/register": "an owner or admin of the space (the cell rung)",
  "cell/install": "whoever may install a cell in that space",
  "cell/retire": "whoever may retire a cell in that space",
  "playbook/create": SEAT,
  "playbook/update": SEAT,
  "playbook/archive": SEAT,
  "playbook/run": SEAT,
  "playbook/promote": ROW,
  "playbook/set_run_choice": "the person's own choice, theirs to approve",
  "playbook_run/update": WITH_ITS_SPACE,
  "observation/observation.accept": WITH_ITS_SPACE,
  "whiteboard/place": BOARD,
  "whiteboard/update_shapes": BOARD,
  "whiteboard/delete_shapes": BOARD,
  "surface/create": "a member of the space it is kept in",
  "surface/attach": BY_FILER,
  "surface/detach": BY_FILER,
  "webhook/inbound_source.connect": "a pod admin",
  "personality/create": "whoever may write that personality",
  "personality/update": "whoever may write that personality",
  "personality/archive": "whoever may write that personality",
};

const OWN_ACCOUNT = "the person's own account";
const OWN_SECRET = "the person's own secret";
const OWN_AGENT = "the person's own agent, in no space";
const POD_SETTING = "a setting of the pod, in no space";
const CREDENTIAL = "a tool's credential, in no space; the tool's door asks";
const ITS_SESSION =
  "the session it is about: the review ladder asks who may read it";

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
  "focus_session/update": ITS_SESSION,
  "focus_session/orchestrate": ITS_SESSION,
  "focus_session/assign_agent": ITS_SESSION,
  "focus_session/remove_agent": ITS_SESSION,
  "focus_session/dev.plan_approval": ITS_SESSION,
  "focus_session/dev.deploy_approval": ITS_SESSION,
  "focus_session/playbook.stage_gate": ITS_SESSION,
  "track/playbook.stage_gate":
    "the goal it targets, in the space the review ladder judges",
  "share/create": "approved as it was filed, by its own rule",
  "relation/expose": "a sharing, approved as it was filed",
  "*/*":
    "no executor of its own: the worker writes it in the space it is filed " +
    "in, which the review ladder judges",
};

/** Asked for at the approval door, then written by the worker. */
const WRITTEN_BY_THE_WORKER = new Set(["cell/create"]);

registerApproveExecutors();
const registered: string[] = proposalExecRegistry.getAll().map((e) => e.key);

describe("every executor asks for the space it writes in, or says why not", () => {
  it("each one is in exactly one place", () => {
    expect(registered.length).toBeGreaterThan(100);
    const places = (key: string) =>
      [SEAT_ASKED_HERE, ASKS, ASKS_NOBODY].filter((t) => Object.hasOwn(t, key))
        .length;
    expect(
      registered.filter((key) => places(key) !== 1),
      "an executor that writes in a space asks for the approver's seat there: " +
        "add its door to SEAT_ASKED_HERE, or say here how it asks or why it need not"
    ).toEqual([]);
  });

  it("no entry outlives its executor", () => {
    const known = new Set(registered);
    expect(
      Object.keys({ ...SEAT_ASKED_HERE, ...ASKS, ...ASKS_NOBODY }).filter(
        (key) => !known.has(key) && !WRITTEN_BY_THE_WORKER.has(key)
      )
    ).toEqual([]);
  });

  it("each one said to ask with the space it finds calls the helper", () => {
    const dir = join(__dirname, "..", "routers", "proposals", "executors");
    const calls = readdirSync(dir)
      .filter((f) => f.endsWith(".ts") && !f.includes(".test."))
      .map((f) => readFileSync(join(dir, f), "utf8"))
      .reduce(
        (n, src) => n + src.split("await assertMayWriteInSpace(").length - 1,
        0
      );
    // A record's look, a run, a key (two doors, one body), a fact, and a list
    // of facts.
    expect(calls).toBe(5);
    expect(
      Object.values(ASKS).filter((how) => how === WITH_ITS_SPACE)
    ).toHaveLength(5);
  });
});
