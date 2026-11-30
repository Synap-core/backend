import { describe, expect, it } from "vitest";
import {
  CAPABILITY_RUN_PROPOSAL_TYPE,
  declaredToolParameters,
  describeToolRun,
  describeVerbRun,
  describeVerbRunProposal,
  findPodRegistrationCode,
  hasVerbRunHeading,
  maskPodRegistrationCodes,
  POD_REGISTRATION_CODE_MASK,
  reviewToolRun,
  toolRunActionLabel,
  toolRunEdits,
} from "./capability-run.js";

const isSecretName = (key: string) => /key|token|secret|password/i.test(key);

/** Proposal 4b5e040e (2026-10-30), the payload the review drew as key names. */
const hcloudParameters = {
  name: "sillage",
  image: "ubuntu-24.04",
  location: "nbg1",
  userData: "#cloud-config\npackage_update: true\n",
  serverType: "cx23",
};

describe("reviewToolRun", () => {
  it("reads the call from the review, or nothing", () => {
    const run = { action: "Create server", parameters: [] };
    expect(reviewToolRun({ toolRun: run })).toBe(run);
    expect(reviewToolRun({})).toBeNull();
    expect(reviewToolRun({ toolRun: { action: 1 } })).toBeNull();
    expect(reviewToolRun(undefined)).toBeNull();
  });
});

describe("toolRunActionLabel", () => {
  it("reads a vendor-prefixed verb as its action", () => {
    expect(toolRunActionLabel("hcloud_create_server")).toBe("Create server");
  });

  it("reads a dotted verb as its action", () => {
    expect(toolRunActionLabel("hcloud.create_server")).toBe("Create server");
  });

  it("reads a name with no known tail whole, in words, never the raw id", () => {
    const label = toolRunActionLabel("zz_frobnicate_widget");
    expect(label).not.toMatch(/_/);
    expect(label.toLowerCase()).toContain("frobnicate");
  });
});

describe("declaredToolParameters", () => {
  it("reads JSON Schema properties in order, with title, description and secret marks", () => {
    expect(
      declaredToolParameters({
        type: "object",
        properties: {
          serverType: { type: "string", description: "Hetzner server type" },
          name: { type: "string", title: "Server name" },
          apiPass: { type: "string", format: "password" },
        },
      })
    ).toEqual([
      {
        key: "serverType",
        title: undefined,
        description: "Hetzner server type",
        secret: false,
      },
      {
        key: "name",
        title: "Server name",
        description: undefined,
        secret: false,
      },
      {
        key: "apiPass",
        title: undefined,
        description: undefined,
        secret: true,
      },
    ]);
  });

  it("reads the shorthand type map, including a field named `type`", () => {
    expect(
      declaredToolParameters({ query: "string", type: "string?" }).map(
        (d) => d.key
      )
    ).toEqual(["query", "type"]);
  });

  it("reads nothing from a missing or malformed schema", () => {
    expect(declaredToolParameters(null)).toEqual([]);
    expect(declaredToolParameters(["a"])).toEqual([]);
  });
});

describe("describeToolRun", () => {
  it("names the action and the tool, and carries every value the agent passed", () => {
    const run = describeToolRun({
      verbId: "hcloud_create_server",
      skillName: "hcloud_create_server",
      toolNames: ["Hetzner cloud"],
      parameters: hcloudParameters,
      isSecretName,
    });
    expect(run?.action).toBe("Create server");
    expect(run?.tool).toBe("Hetzner cloud");
    expect(
      Object.fromEntries(run!.parameters.map((p) => [p.key, p.value]))
    ).toEqual(hcloudParameters);
    expect(run!.parameters.find((p) => p.key === "serverType")?.label).toBe(
      "Server type"
    );
  });

  it("orders by the declared schema, then the undeclared rest", () => {
    const run = describeToolRun({
      verbId: "hcloud_create_server",
      schema: {
        type: "object",
        properties: {
          serverType: { type: "string", description: "cx23, cpx31…" },
          location: { type: "string" },
          notPassed: { type: "string" },
        },
      },
      parameters: hcloudParameters,
      isSecretName,
    });
    expect(run!.parameters.map((p) => p.key)).toEqual([
      "serverType",
      "location",
      "name",
      "image",
      "userData",
    ]);
    expect(run!.parameters[0]!.description).toBe("cx23, cpx31…");
  });

  it("never carries a secret's value, by name or by schema", () => {
    const run = describeToolRun({
      verbId: "x_create",
      schema: {
        type: "object",
        properties: { pin: { type: "string", writeOnly: true } },
      },
      parameters: { apiToken: "tok_live_123", pin: "1234", city: "Paris" },
      isSecretName,
    });
    const byKey = new Map(run!.parameters.map((p) => [p.key, p]));
    expect(byKey.get("apiToken")).toEqual(
      expect.objectContaining({ secret: true })
    );
    expect(byKey.get("apiToken")).not.toHaveProperty("value");
    expect(byKey.get("pin")).not.toHaveProperty("value");
    expect(byKey.get("city")?.value).toBe("Paris");
    expect(JSON.stringify(run)).not.toContain("tok_live_123");
  });

  it("never shows a pod registration code, wherever the agent put it (plan a640c5bb B1)", () => {
    const code = "spr_" + "a2".repeat(20);
    const run = describeToolRun({
      verbId: "hetzner_create_server",
      parameters: {
        name: "alpha",
        options: {
          user_data: `#cloud-config\nSYNAP_REGISTER_TOKEN='${code}'\n`,
          labels: [
            `fetch https://api.synap.live/installer/user-data?token=${code}`,
          ],
        },
      },
      isSecretName,
    });
    expect(JSON.stringify(run)).not.toContain(code);
    expect(JSON.stringify(run)).toContain(POD_REGISTRATION_CODE_MASK);
    const byKey = new Map(run!.parameters.map((p) => [p.key, p]));
    expect(byKey.get("name")?.value).toBe("alpha");
  });

  it("leaves the agent's reasoning to the review's own line", () => {
    const run = describeToolRun({
      verbId: "x_create",
      parameters: { reasoning: "because", city: "Paris" },
      isSecretName,
    });
    expect(run!.parameters.map((p) => p.key)).toEqual(["city"]);
  });

  it("is null with no verb to name", () => {
    expect(
      describeToolRun({ verbId: null, parameters: {}, isSecretName })
    ).toBeNull();
  });
});

/**
 * Decision 4d6d7922 (D2 A): an approval to merge names the act from the
 * verb's own arguments, the heading every surface reads.
 */
describe("describeVerbRun: a ship verb's heading", () => {
  const merge = {
    repo: "Synap-core/app-bases",
    pr: 12,
    expectedHeadSha: "A524C103D1E2F3A4B5C6D7E8F9A0B1C2D3E4F5A6",
    base: "main",
    method: "squash",
  };

  it("names the repo, the PR, the base and the head it is pinned to", () => {
    expect(describeVerbRun("github_merge_pr", merge)).toEqual({
      verbId: "github_merge_pr",
      title: "Merge app-bases#12 into main at a524c103",
      recordTitle: "Merge of app-bases#12 into main at a524c103",
    });
    // A PR number passed as a string reads the same; no base, no "into".
    expect(
      describeVerbRun("github_merge_pr", { ...merge, pr: "12", base: "" })
        ?.title
    ).toBe("Merge app-bases#12 at a524c103");
  });

  it("arguments that do not name the act give no heading, never a half-filled one", () => {
    for (const bad of [
      { ...merge, expectedHeadSha: undefined },
      { ...merge, expectedHeadSha: "main" },
      { ...merge, pr: 0 },
      { ...merge, pr: "12a" },
      { ...merge, repo: "a/b/c" },
      { ...merge, repo: "" },
    ]) {
      expect(describeVerbRun("github_merge_pr", bad)).toBeNull();
    }
  });

  it("a verb with no heading of its own keeps the generic run title", () => {
    expect(hasVerbRunHeading("github_merge_pr")).toBe(true);
    expect(hasVerbRunHeading("github_pr_get")).toBe(false);
    expect(hasVerbRunHeading("constructor")).toBe(false);
    expect(describeVerbRun("github_pr_get", merge)).toBeNull();
    expect(describeVerbRun(null, merge)).toBeNull();
  });

  it("reads a stored capability run, and only a capability run", () => {
    const data = { verbId: "github_merge_pr", parameters: merge };
    expect(
      describeVerbRunProposal({
        proposalType: CAPABILITY_RUN_PROPOSAL_TYPE,
        data,
      })?.title
    ).toBe("Merge app-bases#12 into main at a524c103");
    expect(
      describeVerbRunProposal({ proposalType: "dev.deploy_approval", data })
    ).toBeNull();
    expect(
      describeVerbRunProposal({
        proposalType: CAPABILITY_RUN_PROPOSAL_TYPE,
        data: { verbId: "github_merge_pr" },
      })
    ).toBeNull();
  });
});

describe("toolRunEdits: what a person changed before approving", () => {
  const entry = (
    before: Record<string, unknown>,
    after: Record<string, unknown>,
    at = "2026-11-17T10:00:00.000Z"
  ) => ({
    at,
    by: "user-1",
    before: { parameters: before },
    patch: { parameters: after },
  });
  const proposed = { text: "Hello world", accountId: "acc-1", apiKey: "k-1" };

  it("reads the proposed and the approved text, per argument", () => {
    const edits = toolRunEdits(
      [entry(proposed, { ...proposed, text: "Hello, LinkedIn" })],
      { isSecretName }
    );
    expect(edits).toEqual([
      {
        key: "text",
        before: "Hello world",
        after: "Hello, LinkedIn",
        at: "2026-11-17T10:00:00.000Z",
        by: "user-1",
      },
    ]);
  });

  it("keeps the first proposal as `before` across several changes", () => {
    const second = { ...proposed, text: "Second" };
    const edits = toolRunEdits(
      [
        entry(proposed, second),
        entry(
          second,
          { ...proposed, text: "Third" },
          "2026-11-17T11:00:00.000Z"
        ),
      ],
      { isSecretName }
    );
    expect(edits).toHaveLength(1);
    expect(edits[0]).toMatchObject({ before: "Hello world", after: "Third" });
  });

  it("is not an edit when the text went back to what was proposed", () => {
    const second = { ...proposed, text: "Second" };
    expect(
      toolRunEdits([entry(proposed, second), entry(second, proposed)], {
        isSecretName,
      })
    ).toEqual([]);
  });

  it("never reads a credential argument, by name or by the run's flag", () => {
    const edits = toolRunEdits(
      [entry(proposed, { text: "x", accountId: "acc-2", apiKey: "k-2" })],
      { isSecretName, secretKeys: new Set(["accountId"]) }
    );
    expect(edits.map((e) => e.key)).toEqual(["text"]);
    expect(JSON.stringify(edits)).not.toMatch(/k-1|k-2|acc-2/);
  });

  it("ignores revisions that are not about parameters, and non-text values", () => {
    expect(
      toolRunEdits(
        [
          {
            at: "t",
            by: "u",
            before: { _summary: "a" },
            patch: { _summary: "b" },
          },
          entry({ n: 1 }, { n: 2 }),
        ],
        { isSecretName }
      )
    ).toEqual([]);
    expect(toolRunEdits(null, { isSecretName })).toEqual([]);
  });
});

describe("pod registration codes (plan a640c5bb B1)", () => {
  const code = "spr_" + "q7".repeat(20);

  it("finds a code anywhere in the arguments, and nothing else", () => {
    expect(
      findPodRegistrationCode({ a: 1, b: { c: [`x token=${code}&y`] } })
    ).toBe(code);
    expect(findPodRegistrationCode({ text: "spr_short", n: 3 })).toBeNull();
    expect(findPodRegistrationCode(`xspr_${"a2".repeat(20)}`)).toBeNull();
  });

  it("masks every code and leaves the rest as it was", () => {
    expect(
      maskPodRegistrationCodes({ s: `A='${code}' B='${code}'`, n: 2 })
    ).toEqual({
      s: `A='${POD_REGISTRATION_CODE_MASK}' B='${POD_REGISTRATION_CODE_MASK}'`,
      n: 2,
    });
  });

  it("an edit to an argument carrying a code is read without the code", () => {
    const edits = toolRunEdits(
      [
        {
          at: "2026-11-18T10:00:00.000Z",
          by: "user-1",
          before: { parameters: { script: `T=${code}` } },
          patch: { parameters: { script: `T=${code} # edited` } },
        },
      ],
      { isSecretName }
    );
    expect(JSON.stringify(edits)).not.toContain(code);
  });
});
