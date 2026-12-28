import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * The DOOR half of MCP tool profiles (V1 D4): what `tools/list` really
 * advertises for a key, and what `synap_load_skill(<group>)` does on it.
 * The key's stored access is mocked at its one reader (`tool-access.ts`);
 * everything between that and the client — the live server's `tools/list`
 * handler, `tools.execute` — is the real code.
 */

const access = vi.hoisted(() => ({
  loadKeyToolAccess: vi.fn(),
  unlockKeyToolGroups: vi.fn(),
}));
vi.mock("./tool-access.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./tool-access.js")>()),
  ...access,
}));
const skills = vi.hoisted(() => ({
  resolveSkillContent: vi.fn(async (ref: string) => `# body of ${ref}`),
  // The door reads the body with its version; same calls, seen on the above.
  async resolveSkillContentWithVersion(...args: unknown[]) {
    const read = skills.resolveSkillContent as (...a: unknown[]) => unknown;
    return { content: (await read(...args)) as string, served: null };
  },
}));
vi.mock("../../services/capability-briefs/load-skill.js", () => skills);
vi.mock("../../services/capability-briefs/resolve-skill-door.js", () => ({
  resolveSkillDoor: vi.fn(async () => "pod-mcp"),
}));
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, db: {} };
});

import { createMCPServer } from "./index.js";
import { TOOL_GROUP_NAMES } from "./tool-profiles.js";
import { tools } from "./tools/index.js";
import {
  entryToolNames,
  toolGroupMembers,
  unlistedToolNames,
} from "./define-tool.js";

type Handler = (
  req: unknown,
  extra: unknown
) => Promise<{ tools: { name: string }[] }>;

async function listFor(keyId?: string): Promise<string[]> {
  const server = createMCPServer(
    undefined,
    "u1",
    undefined,
    undefined,
    undefined,
    ["mcp.read", "mcp.write"],
    undefined,
    undefined,
    keyId
  ) as unknown as { _requestHandlers: Map<string, Handler> };
  const handler = server._requestHandlers.get("tools/list");
  if (!handler) throw new Error("SDK no longer exposes _requestHandlers");
  const res = await handler({ method: "tools/list", params: {} }, {});
  return res.tools.map((t) => t.name);
}

const text = (r: { content: unknown[] }) =>
  (r.content as Array<{ text?: string }>).map((c) => c.text ?? "").join("\n");

beforeEach(() => {
  access.loadKeyToolAccess.mockReset();
  access.unlockKeyToolGroups.mockReset();
});

describe("tools/list honours the key's profile", () => {
  it("an ENTRY key lists exactly the entry tools", async () => {
    access.loadKeyToolAccess.mockResolvedValue({
      profile: "entry",
      groups: [],
    });
    expect((await listFor("key-1")).sort()).toEqual(entryToolNames().sort());
    expect(access.loadKeyToolAccess).toHaveBeenCalledWith("key-1");
  });

  it("an entry key with an unlocked group lists that group too", async () => {
    access.loadKeyToolAccess.mockResolvedValue({
      profile: "entry",
      groups: ["tracks"],
    });
    const names = await listFor("key-1");
    expect(names).toHaveLength(
      entryToolNames().length + toolGroupMembers().tracks.length
    );
    expect(names).toContain("synap_advance_track");
  });

  it("a LEGACY key (NULL profile — every key before 0280) lists every tool but the old names and hidden doors", async () => {
    access.loadKeyToolAccess.mockResolvedValue({ profile: null, groups: [] });
    const all = (await tools.list({ door: "chat" })).length;
    const unlisted = unlistedToolNames();
    expect(unlisted.has("synap_list_widgets")).toBe(true);
    expect(await listFor("key-legacy")).toHaveLength(all - unlisted.size);
    expect(all).toBeGreaterThan(60);
  });

  it("a failed access read fails the list — never a silent 'every tool' or 'no tools'", async () => {
    access.loadKeyToolAccess.mockRejectedValue(new Error("db down"));
    await expect(listFor("key-1")).rejects.toThrow("db down");
  });

  it("no key (stdio / dev) reads nothing and lists every tool", async () => {
    await listFor(undefined);
    expect(access.loadKeyToolAccess).not.toHaveBeenCalled();
  });
});

describe("synap_load_skill(<group>) unlocks on an entry key", () => {
  const exec = (
    ref: string,
    toolAccess?: { keyId: string; notifyToolsChanged?: () => Promise<void> }
  ) =>
    tools.execute(
      "synap_load_skill",
      { ref },
      "u1",
      ["mcp.read", "mcp.write"],
      "u1",
      undefined,
      undefined,
      undefined,
      toolAccess
    ) as Promise<{ content: unknown[] }>;

  it("persists the group, pings list_changed, and inlines the new tools' schemas", async () => {
    access.loadKeyToolAccess.mockResolvedValue({
      profile: "entry",
      groups: [],
    });
    access.unlockKeyToolGroups.mockResolvedValue(["schema"]);
    const notify = vi.fn().mockResolvedValue(undefined);
    const out = text(
      await exec("tools:schema", { keyId: "key-1", notifyToolsChanged: notify })
    );
    expect(access.unlockKeyToolGroups).toHaveBeenCalledWith("key-1", [
      "schema",
    ]);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(out).toContain("Unlocked tool group: schema");
    // The HTTP door drops list_changed: the reply says how to run them NOW,
    // and never asks for a reconnect.
    // The working form comes before any tool is listed: a real call, filled in.
    const example = out.match(
      /run each as synap_call_tool\((\{.*?\}\})\)\./
    )?.[1];
    const call = JSON.parse(example!) as {
      tool: string;
      arguments: Record<string, unknown>;
    };
    const def = (await tools.list()).find((t) => t.name === call.tool)!;
    expect(Object.keys(call.arguments)).toEqual(def.inputSchema.required ?? []);
    expect(out.indexOf(example!)).toBeLessThan(out.indexOf("```json"));
    expect(out).not.toMatch(/reconnect|next conversation/i);
    expect(out).toContain('"tool":"synap_define_kind"');
    // Never a bare name to call.
    expect(out).not.toContain('"name":"synap_');
    expect(out).toContain('"inputSchema"');
  });

  it("builder unlocks every group: one line per tool instead of ~70 schemas, and how to get one", async () => {
    access.loadKeyToolAccess.mockResolvedValue({
      profile: "entry",
      groups: [],
    });
    access.unlockKeyToolGroups.mockImplementation(
      async (_k: string, g: string[]) => g
    );
    const out = text(await exec("tools:builder", { keyId: "key-1" }));
    expect(out).toContain("synap_create_view");
    expect(out).not.toContain('"inputSchema"');
    // The connector strips the pod's note by its first words.
    expect(out).toMatch(/^Unlocked tool groups: /);
    expect(out).toContain(
      "call synap_call_tool with the tool name and no arguments"
    );
    // One line per unlocked tool, each saying how it runs, then a sentence of
    // at most 135 chars.
    const lines = out.split("\n").filter((l) => l.startsWith("- synap_"));
    const unlocked = Object.values(toolGroupMembers()).flat();
    expect(lines).toHaveLength(unlocked.length);
    for (const l of lines) {
      expect(l).toMatch(/^- synap_\w+ \(call_tool\): /);
      expect(l.slice(l.indexOf(": ") + 2).length).toBeLessThanOrEqual(135);
    }
    expect(out).not.toMatch(/reconnect|next conversation/i);
    // The entry tools' grouped inputs, named once on one line.
    expect(out).toMatch(
      /Tools you already have take more inputs from now on: [^\n]*synap_capture \([^)]*sessions[^)]*kinds/
    );
  });

  it.each([...TOOL_GROUP_NAMES])(
    "tools:%s costs at most 300 characters more than the names alone did",
    async (group) => {
      access.loadKeyToolAccess.mockResolvedValue({
        profile: "entry",
        groups: [],
      });
      access.unlockKeyToolGroups.mockImplementation(
        async (_k: string, g: string[]) => g
      );
      const out = text(await exec(`tools:${group}`, { keyId: "key-1" }));
      const names = new Set<string>(toolGroupMembers()[group]);
      const defs = (await tools.list()).filter((t) => names.has(t.name));
      // The opening and the rows as they were before 25 Dec 2026.
      const line = (t: { description?: string }) =>
        (t.description ?? "").split("\n")[0]!;
      const note =
        "Run an unlocked tool at once with synap_call_tool({tool, arguments}).";
      const before =
        defs.length > 15
          ? `Unlocked tool group: ${group}. ${note} For a tool's input schema, call synap_call_tool with the tool name and no arguments.\n\n` +
            defs
              .map((t) => {
                const s = line(t).split(/(?<=\.)\s/)[0] ?? "";
                return `- ${t.name}: ${s.length > 140 ? `${s.slice(0, 139)}…` : s}`;
              })
              .join("\n")
          : `Unlocked tool group: ${group} (${defs.map((t) => t.name).join(", ")}). ${note} Their schemas:\n\n\`\`\`json\n${JSON.stringify(defs.map((t) => ({ name: t.name, description: line(t), inputSchema: t.inputSchema })))}\n\`\`\``;
      const now = out
        .split("\n\nThese tools you already have")[0]!
        .split("\n\nTools you already have")[0]!;
      expect(defs.length).toBeGreaterThan(0);
      // Copied as shown, the example changes nothing: a read, or a call
      // refused until its required input is filled in.
      const example = JSON.parse(
        out.match(/run each as synap_call_tool\((\{.*?\}\})\)\./)![1]!
      ) as { tool: string };
      const shown = defs.find((t) => t.name === example.tool)!;
      expect(
        shown.annotations?.readOnlyHint === true ||
          (shown.inputSchema.required ?? []).length > 0,
        example.tool
      ).toBe(true);
      // One failed call costs far more than this.
      expect(now.length).toBeLessThanOrEqual(before.length + 300);
    }
  );

  it("a group's unlock carries the grouped inputs of the entry tools, with their schemas", async () => {
    access.loadKeyToolAccess.mockResolvedValue({
      profile: "entry",
      groups: [],
    });
    access.unlockKeyToolGroups.mockImplementation(
      async (_k: string, g: string[]) => g
    );
    const out = text(await exec("tools:tracks", { keyId: "key-1" }));
    const block = out.split("take more inputs from now on:")[1];
    expect(block, out).toBeDefined();
    const json = JSON.parse(
      block!.split("```json\n")[1]!.split("\n```")[0]!
    ) as Array<{
      name: string;
      inputs: Record<string, { type?: string }>;
    }>;
    const capture = json.find((t) => t.name === "synap_capture");
    expect(Object.keys(capture!.inputs)).toEqual(
      expect.arrayContaining(["projects", "sessions", "links"])
    );
    expect(capture!.inputs.sessions!.type).toBe("array");
    // Only this group's: the build lanes wait for tools:build.
    expect(capture!.inputs).not.toHaveProperty("kinds");
  });

  it("an already-unlocked group changes nothing and does not ping", async () => {
    access.loadKeyToolAccess.mockResolvedValue({
      profile: "entry",
      groups: ["schema"],
    });
    access.unlockKeyToolGroups.mockResolvedValue([]);
    const notify = vi.fn();
    expect(
      text(
        await exec("tools:schema", {
          keyId: "key-1",
          notifyToolsChanged: notify,
        })
      )
    ).toContain("Already unlocked: schema");
    expect(notify).not.toHaveBeenCalled();
  });

  it("a legacy / builder key already lists everything — nothing is written", async () => {
    access.loadKeyToolAccess.mockResolvedValue({ profile: null, groups: [] });
    expect(text(await exec("tools:schema", { keyId: "key-legacy" }))).toContain(
      "already lists every Synap tool"
    );
    expect(access.unlockKeyToolGroups).not.toHaveBeenCalled();
  });

  it("a bare ref that is ALSO a group name loads the SKILL (skills resolve first)", async () => {
    access.loadKeyToolAccess.mockResolvedValue({
      profile: "entry",
      groups: [],
    });
    access.unlockKeyToolGroups.mockResolvedValue(["governance"]);
    const out = text(await exec("governance", { keyId: "key-1" }));
    expect(skills.resolveSkillContent).toHaveBeenCalledWith(
      "governance",
      "u1",
      undefined
    );
    expect(out).toContain("# body of governance");
    // …and the skill's teaching still unlocks the group it uses.
    expect(out).toContain("Unlocked tool group: governance");
  });

  it("a missing, empty or mistyped ref is a clear error, never a crash", async () => {
    const run = async (args: Record<string, unknown>) =>
      (await tools.execute(
        "synap_load_skill",
        args,
        "u1",
        ["mcp.read"],
        "u1"
      )) as { isError?: boolean; content: unknown[] };
    for (const args of [{}, { ref: "" }]) {
      const res = await run(args);
      expect(res.isError).toBe(true);
      expect(text(res)).toContain("`ref` is required");
    }
    // A number is refused by the door's input check, which names the input.
    const typed = await run({ ref: 42 });
    expect(typed.isError).toBe(true);
    expect(text(typed)).toMatch(/invalid input[\s\S]*ref/);
  });

  it("an unknown tools: group names the real ones and unlocks nothing", async () => {
    const res = (await exec("tools:everything", { keyId: "key-1" })) as {
      isError?: boolean;
      content: unknown[];
    };
    expect(res.isError).toBe(true);
    expect(text(res)).toContain("tools:tracks");
    expect(access.unlockKeyToolGroups).not.toHaveBeenCalled();
  });
});
