/**
 * TRIPWIRE: a screen never asks an AI by itself (founder, 30 Dec 2026: a flow
 * is a playbook with its own page, never a page of the product).
 *
 * Why: a page `/make` was built here that sent the person's words to the
 * pod's cell writer (`widgetDefinitions.generateSource`), beside the playbook
 * "Make a surface" that already did the work. Nothing refused it.
 *
 * What it refuses, in every source of `app` and `lib`:
 *   1. a call to a procedure that runs a model. The procedures are DERIVED:
 *      every one `coreRouter` serves whose code, or a function it calls (three
 *      calls away at most), uses a method of the pod's AI service client;
 *   2. an AI company's library, a model's address, or words written for a
 *      model (a prompt).
 * Opening, `playbooks.run`, `capabilities.execute`, sessions and a message in
 * a room stay free.
 *
 * NOT covered:
 *   - a procedure name put together at run time (`trpc[a][b]`, asserted at the
 *     end), and a plain word (`structure`) passed through a helper under
 *     another name;
 *   - a model asked further than three calls away, through a callback, a
 *     class, or another procedure (`intelligence.runCommand` posts the
 *     person's own saved command in a conversation), or by a job or an event;
 *   - a prompt that uses none of the known phrases and no `…prompt` name, and
 *     a flow written into a message sent to a room;
 *   - pages drawn by renderer bundles, and the desktop app: other repositories.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { callsIn, modelMethods, procedures, promptsIn } from "./model-calls";
import { productSources } from "./product-sources";

const APP_ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const PACKAGES = join(APP_ROOT, "..", "..", "packages");

const INSTEAD =
  "A flow is a playbook with its own page. Find or make the playbook " +
  "(rules/surfaces), attach its page, and only open it here.";

/** Procedures that ask a model and are still a door a screen may use. */
const ALLOWED: Record<string, string> = {
  "chat.sendMessage": "a person's message in a room: the conversation itself",
};

/** The callers there are, each with why. One that is gone must go from here. */
const CALLERS: Record<string, string> = {
  "app/_lib/object/content/bridge-writes.ts: library.add":
    "keeps the link a frame hands over; it never asks for `readNow`, the only branch that runs a model",
};

let served: ReturnType<typeof procedures>;
let refused: string[];
let methods: Set<string>;

beforeAll(() => {
  methods = modelMethods(
    join(PACKAGES, "intelligence-client", "src", "intelligence-hub-client.ts")
  );
  served = procedures(join(PACKAGES, "api", "src", "root.ts"), methods);
  refused = served.model.filter((p) => !(p in ALLOWED));
}, 120_000);

const calls = (code: string) =>
  callsIn("sample.tsx", code, refused, served.all);

describe("TRIPWIRE: a screen never asks an AI by itself", () => {
  it("the refused calls are read from the pod's own code (non-vacuity)", () => {
    expect([...methods]).toEqual(
      expect.arrayContaining(["sendMessage", "sendMessageStream", "structure"])
    );
    expect(served.unread).toEqual([]);
    expect(served.all.length).toBeGreaterThan(1000);
    // Asked in the procedure itself, and through functions it calls.
    expect(refused).toEqual(
      expect.arrayContaining([
        "widgetDefinitions.generateSource",
        "capture.structure",
        "library.readNow",
      ])
    );
    // What a screen is there to do is not refused.
    for (const free of ["playbooks.run", "capabilities.execute"]) {
      expect(served.all).toContain(free);
      expect(refused).not.toContain(free);
    }
    // An allowed door that asks no model any more is a stale line.
    expect(served.model).toEqual(expect.arrayContaining(Object.keys(ALLOWED)));
  });

  it("no source of pod admin calls one, or carries a prompt", () => {
    const sources = productSources(APP_ROOT).filter((f) =>
      /\.tsx?$/.test(f.key)
    );
    expect(sources.length).toBeGreaterThan(1000);
    const found = sources.flatMap(({ key }) => {
      const code = readFileSync(join(APP_ROOT, key), "utf8");
      return [
        ...callsIn(key, code, refused, served.all),
        ...promptsIn(key, code),
      ].map((what) => `${key}: ${what}`);
    });
    expect(
      found.filter((f) => !(f in CALLERS)),
      INSTEAD
    ).toEqual([]);
    expect(
      Object.keys(CALLERS).filter((c) => !found.includes(c)),
      "This caller is gone: take its line out of CALLERS."
    ).toEqual([]);
  }, 120_000);

  it.each([
    ["the hook", "trpc.widgetDefinitions.generateSource.useMutation()"],
    [
      "the plain client",
      "await utils.client.widgetDefinitions.generateSource.mutate(x)",
    ],
    [
      "brackets",
      'utils.client["widgetDefinitions"]["generateSource"].mutate(x)',
    ],
    ["a renamed router", "const w = trpc.widgetDefinitions; w.generateSource"],
    [
      "taken apart and renamed",
      "const { generateSource: go } = trpc.widgetDefinitions; go.useMutation()",
    ],
    [
      "taken apart in one go",
      "const { widgetDefinitions: { generateSource: go } } = trpc;",
    ],
    ["a helper of another file", "helper().generateSource.mutate(x)"],
    ["its address", "fetch(`${pod}/trpc/widgetDefinitions.generateSource`)"],
  ])("sees it called by %s", (_how, code) => {
    expect(calls(code)).toEqual(["widgetDefinitions.generateSource"]);
  });

  it("sees a plain word by its router, and leaves the same word alone elsewhere", () => {
    for (const code of [
      "utils.client.capture.structure.mutate(x)",
      "const c = utils.client.capture; c.structure.mutate(x)",
      "const { structure: s } = trpc.capture;",
      "cap.structure.mutate(x)",
    ])
      expect(calls(code), code).toEqual(["capture.structure"]);
    for (const code of [
      "page.structure",
      "const readNow = async () => {}; void readNow();",
      "trpc.marketplace.sources.add.useMutation()",
      "// widgetDefinitions.generateSource is what this once called\nx();",
    ])
      expect(calls(code), code).toEqual([]);
  });

  it("sees a prompt, a model's address and an AI library", () => {
    const long = "Look at what the person asked for, write it well. ".repeat(3);
    for (const code of [
      "const a = `You are a senior designer. Make ${wish}.`;",
      'const a = "Return only valid JSON.";',
      `const CELL_PROMPT = ${JSON.stringify(long)};`,
      `ask({ systemPrompt: [${JSON.stringify(long)}, wish].join(" ") });`,
      'fetch("https://api.example.com/v1/chat/completions")',
      'import Anthropic from "@anthropic-ai/sdk";',
      'const ai = await import("openai");',
    ])
      expect(promptsIn("sample.ts", code), code).toHaveLength(1);
    for (const code of [
      'const t = "You are an owner of this space.";',
      `const t = { "knows.prompt": ${JSON.stringify(long)} };`,
      "const prompt = props.prompt;",
    ])
      expect(promptsIn("sample.ts", code), code).toEqual([]);
  });

  it("cannot see a name put together at run time (known limit)", () => {
    expect(calls('trpc[area][["generate", "Source"].join("")]')).toEqual([]);
  });
});
