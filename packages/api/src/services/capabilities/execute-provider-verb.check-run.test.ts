/**
 * A provider verb run as a criterion's check only reads, each call as it is
 * sent. The REAL `executeProviderVerb`; the dispatcher is stood in and records
 * the calls that reached it.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../connectors/external-dispatch.js", () => ({
  triggerProviderAction: vi.fn(),
}));

import { triggerProviderAction } from "../../connectors/external-dispatch.js";
import { runAsCheck } from "./check-scope.js";
import { executeProviderVerb } from "./execute-provider-verb.js";

const dispatch = vi.mocked(triggerProviderAction);
const sent = () => dispatch.mock.calls.map(([o]) => o.method);

const run = (spec: unknown, parameters: Record<string, unknown> = {}) =>
  executeProviderVerb(spec as never, parameters, { userId: "u-1" });

/** A list, then one call per item. */
const perItem = (method: string) => ({
  tool: "acme",
  method: "GET",
  pathTemplate: "/items",
  responseShape: {
    collectionPath: "items",
    collectionAs: "items",
    item: { id: "id" },
  },
  expand: {
    forEachIdFrom: "items",
    detail: { method, pathTemplate: "/items/{{id}}" },
  },
});

const graphql = (query: string) => ({
  tool: "acme",
  method: "POST",
  pathTemplate: "",
  transport: "graphql",
  graphql: { operation: "query", query },
});

beforeEach(() => {
  dispatch.mockReset();
  dispatch.mockResolvedValue({
    success: true,
    status: 200,
    body: { items: [{ id: "1" }], data: {} },
  } as never);
});

describe("a provider verb run as a check", () => {
  it("reads the list, and no call per item that sends", async () => {
    await expect(runAsCheck(() => run(perItem("DELETE")))).rejects.toThrow(
      "only reads"
    );
    expect(sent()).toEqual(["GET"]);
  });

  it.each([
    { query: "mutation { add { id } }", doc: "" },
    { query: ",mutation { add { id } }", doc: "" },
    { query: 'query { f(x: "#") } mutation { add { id } }', doc: "" },
    {
      query: 'query { f(x: """\\""" { """) { id } } mutation { add { id } }',
      doc: "",
    },
    { query: "{{doc}}", doc: "mutation { add { id } }" },
  ])(
    "sends no document that changes something (%#)",
    async ({ query, doc }) => {
      await expect(
        runAsCheck(() => run(graphql(query), { doc }))
      ).rejects.toThrow("only reads");
      expect(sent()).toEqual([]);
    }
  );

  it("sends no document that cannot be read to its end", async () => {
    await expect(
      runAsCheck(() => run(graphql("query { items { id }")))
    ).rejects.toThrow("only reads");
    expect(sent()).toEqual([]);
  });

  it("sends a query, also one that reads a field named mutation", async () => {
    await runAsCheck(() => run(graphql("query { items { id } }")));
    await runAsCheck(() => run(graphql("{ log { mutation entries } }")));
    await runAsCheck(() =>
      run(graphql('query { s(q: "a mutation of x") { subscription { id } } }'))
    );
    expect(sent()).toEqual(["POST", "POST", "POST"]);
  });

  it("a mutation per item ends the check", async () => {
    const spec = perItem("GET");
    spec.expand.detail = {
      ...graphql("mutation { add { id } }"),
      pathTemplate: "/items/{{id}}",
    } as never;
    await expect(runAsCheck(() => run(spec))).rejects.toThrow("only reads");
    expect(sent()).toEqual(["GET"]);
  });

  it("sends only a GET or a HEAD, whatever the verb declares", async () => {
    const call = (method: string) => ({
      tool: "acme",
      method,
      pathTemplate: "/items",
    });
    for (const method of ["POST", "DELETE"])
      await expect(runAsCheck(() => run(call(method)))).rejects.toThrow(
        "only reads"
      );
    await runAsCheck(() => run(call("GET")));
    expect(sent()).toEqual(["GET"]);
  });

  it("the same verbs run by themselves send", async () => {
    await run(perItem("DELETE"));
    await run(graphql("mutation { add { id } }"));
    expect(sent()).toEqual(["GET", "DELETE", "POST"]);
  });
});
