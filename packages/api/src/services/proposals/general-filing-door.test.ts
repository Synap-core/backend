/**
 * The general filing door takes a closed list (`general-filing-door.ts`): every
 * kind an executor runs is refused there but those, and each refusal sends to a
 * route the pod serves. The shapes and the door itself are proven in
 * `what-is-judged-runs.pglite.test.ts`.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { registerApproveExecutors } from "../../routers/proposals/approve-executors.js";
import { proposalExecRegistry } from "../../routers/proposals/execution-registry.js";
import {
  ASKED_AT,
  ASKED_AT_BY_TYPE,
  FILED_HERE,
  refusesToFileHere,
} from "./general-filing-door.js";
import { TARGETS_OF_TYPE } from "./request-door.js";

registerApproveExecutors();

/** Every kind an approval can run, as a row names it. */
const KINDS = proposalExecRegistry
  .getAll()
  .map((e) => e.key as string)
  .filter((key) => !key.includes("*"))
  .flatMap((key) =>
    key.includes("/")
      ? [key]
      : (TARGETS_OF_TYPE[key] ?? ["mail"]).map((target) => `${target}/${key}`)
  );
const asked = (kind: string, data: Record<string, unknown> = {}) => {
  const at = kind.indexOf("/");
  return refusesToFileHere({
    targetType: kind.slice(0, at),
    proposalType: kind.slice(at + 1),
    targetId: "t",
    data,
  });
};

describe("the general filing door", () => {
  it("files the kinds of its list, and an executor runs each", () => {
    expect(Object.keys(FILED_HERE)).toEqual([
      "messaging_conversation/messaging.external.send",
    ]);
    for (const kind of Object.keys(FILED_HERE)) expect(KINDS).toContain(kind);
    expect(
      asked("messaging_conversation/messaging.external.send", {
        threadId: "t",
        body: "Hello",
      })
    ).toBeNull();
  });

  it("refuses every other, with a sentence", () => {
    const others = KINDS.filter((kind) => !Object.hasOwn(FILED_HERE, kind));
    expect(others.length).toBeGreaterThan(100);
    for (const kind of [...others, "made_up/create", "constructor/toString"])
      expect(asked(kind), kind).toMatchObject({
        status: 403,
        code: "PROPOSAL_NOT_FILED_HERE",
        error: expect.stringMatching(/nothing was asked\. .+\.$/),
      });
  });

  const PAGE = "A person does it from its own page on the pod.";
  it.each([
    ["messaging/delete_account", "DELETE /messaging/accounts/{accountId}"],
    [
      "messaging/import_history",
      "POST /messaging/accounts/{accountId}/import-history",
    ],
    ["capability/create", PAGE],
    ["capability/attach", PAGE],
    ["capability/renderer.set", PAGE],
    ["capability/delete", "DELETE /capabilities/containers/{id}"],
    ["capability/capability.enable", PAGE],
    [
      "capability/update_credential",
      "PATCH /capabilities/{capabilityId}/credentials/{id}",
    ],
    [
      "capability/delete_credential",
      "DELETE /capabilities/{capabilityId}/credentials/{id}",
    ],
    ["automation/activate", "POST /automations/{automationId}/activate"],
    ["automation/execute", "POST /automations/{automationId}/trigger"],
    ["automation/delete", PAGE],
    ["webhook/automation.send", "POST /automations/{automationId}/trigger"],
    [
      "channel_message/automation.send",
      "POST /automations/{automationId}/trigger",
    ],
    ["personality/archive", "POST /personalities/{slug}/archive"],
    ["knowledgeKey/archive", "DELETE /knowledge/{key}"],
    ["profile/retire", PAGE],
    ["profile/declare_lifecycle", PAGE],
    ["profile/renderer.set", "POST /profiles/renderer"],
    ["link/delete", PAGE],
    ["channel/merge_branch", PAGE],
    ["channel/unbind", PAGE],
    ["entity/merge", PAGE],
    ["entity/entity.update", "PATCH /entities/{entityId}"],
    ["view/view.update", "PATCH /views/{viewId}"],
  ])("%s is sent to its own route, or its page", (kind, where) => {
    const { error } = asked(kind)!;
    expect(error).toContain(where === PAGE ? PAGE : `Use ${where}: `);
  });

  it("sends to routes the pod serves", () => {
    const rest = join(import.meta.dirname, "../../routers/hub-protocol/rest");
    const shape = (route: string) =>
      route.replace(/\{[^}]+\}/g, "{}").replace(/:\w+/g, "{}");
    const served = new Set<string>();
    for (const file of readdirSync(rest)) {
      if (!file.endsWith(".ts") || file.endsWith(".test.ts")) continue;
      const text = readFileSync(join(rest, file), "utf8");
      for (const [, method, path] of [
        ...text.matchAll(/\bapp\.(post|patch|put|delete)\(\s*"([^"]+)"/g),
        ...text.matchAll(
          /method: "(post|patch|put|delete)",\s*path: "([^"]+)"/g
        ),
      ])
        served.add(shape(`${method!.toUpperCase()} ${path}`));
    }
    const named = [
      ...Object.values(ASKED_AT),
      ...Object.values(ASKED_AT_BY_TYPE),
    ];
    expect(named.length).toBeGreaterThan(80);
    expect(named.filter((route) => !served.has(shape(route)))).toEqual([]);
  });
});
