/**
 * Which dictation engines a viewer sees (`deriveDictationEngines`), pure:
 * each kind, its state and why, where its audio goes, and which one
 * dictation uses now.
 *
 * Not covered here: the reads (`readDictationSources`: providers, the
 * catalog's `provides`, the viewer's installations, the stored order); the
 * GET's contract over them is `routers/media-transcribe.test.ts`.
 */
import { describe, expect, it } from "vitest";

import {
  deriveDictationEngines,
  type DictationSources,
  type ProviderSource,
} from "./engines.js";

const provider = (over: Partial<ProviderSource> = {}): ProviderSource => ({
  providerId: "groq",
  name: "Groq",
  enabled: true,
  hasApiKey: true,
  priority: 10,
  transcriptionModel: null,
  ...over,
});

const sources = (over: Partial<DictationSources> = {}): DictationSources => ({
  providers: [],
  transcribingTools: [],
  installs: [],
  settings: { order: [], allowCloud: true },
  ...over,
});

const ON = { available: true, provider: "groq" };
const OFF = { available: false, provider: null };

describe("provider engines", () => {
  it("only providers that write down speech, by priority", () => {
    const { engines } = deriveDictationEngines(
      ON,
      sources({
        providers: [
          provider({ providerId: "openai", name: "OpenAI", priority: 20 }),
          provider({ providerId: "anthropic", name: "Anthropic", priority: 1 }),
          provider({ priority: 5 }),
          provider({
            providerId: "my-whisper",
            name: "Mine",
            priority: 30,
            transcriptionModel: "whisper-x",
          }),
        ],
      })
    );
    expect(engines.map((e) => e.id)).toEqual([
      "provider:groq",
      "provider:openai",
      "provider:my-whisper",
    ]);
    for (const e of engines)
      expect(e).toMatchObject({
        kind: "provider",
        where: "cloud",
        privacy: { leavesPod: true, reachesThirdParty: true },
      });
  });

  it("no key, then off, each with its page as the door", () => {
    const { engines } = deriveDictationEngines(
      ON,
      sources({
        providers: [
          provider({ hasApiKey: false, enabled: false }),
          provider({ providerId: "openai", name: "OpenAI", enabled: false }),
        ],
      })
    );
    expect(engines[0]).toMatchObject({
      state: "not-ready",
      reason: "no_key",
      setupHref: "/intelligence/providers/groq",
    });
    expect(engines[1]).toMatchObject({
      state: "not-ready",
      reason: "turned_off",
      setupHref: "/intelligence/providers/openai",
    });
  });

  it("on with a key while the service transcribes with nothing: not taken up, the service is the door", () => {
    const [groq] = deriveDictationEngines(
      OFF,
      sources({ providers: [provider()] })
    ).engines;
    expect(groq).toMatchObject({
      state: "not-ready",
      reason: "service_not_using",
      setupHref: "/intelligence?section=service",
    });
  });

  it("the service's provider is the one in use, never the order's first", () => {
    const out = deriveDictationEngines(
      ON,
      sources({
        providers: [
          provider(),
          provider({ providerId: "openai", name: "OpenAI" }),
        ],
        settings: { order: ["provider:openai"], allowCloud: true },
      })
    );
    expect(out.engines.map((e) => e.id)).toEqual([
      "provider:openai",
      "provider:groq",
    ]);
    expect(out.defaultEngineId).toBe("provider:groq");
    expect(out.engines.every((e) => e.state === "ready")).toBe(true);
  });

  it("the service transcribes with a provider the pod has no row for: listed, ready, in use", () => {
    const out = deriveDictationEngines(ON, sources());
    expect(out.engines).toEqual([
      expect.objectContaining({
        id: "provider:groq",
        label: "Groq",
        state: "ready",
        setupHref: "/intelligence?section=service",
      }),
    ]);
    expect(out.defaultEngineId).toBe("provider:groq");
  });

  it("nothing in use when the service cannot transcribe", () => {
    expect(deriveDictationEngines(OFF, sources()).defaultEngineId).toBeNull();
    expect(deriveDictationEngines(OFF, sources()).engines).toEqual([]);
  });
});

describe("tool engines", () => {
  const TOOL = {
    slug: "media-transcribe",
    name: "Transcribe on your computer",
  };
  const install = (status: string, computerId = "mac-1") => ({
    computerId,
    computerName: computerId === "mac-1" ? "MacBook" : computerId,
    capabilityKey: "media-transcribe",
    status,
  });

  it("installed: listed after the providers, not used yet, its computer the door", () => {
    const { engines } = deriveDictationEngines(
      OFF,
      sources({
        providers: [provider()],
        transcribingTools: [TOOL],
        installs: [install("installed")],
      })
    );
    expect(engines.at(-1)).toEqual({
      id: "tool:media-transcribe",
      kind: "tool",
      label: "Transcribe on your computer",
      where: "computer",
      privacy: {
        leavesPod: true,
        reachesThirdParty: false,
        allowedByPolicy: true,
      },
      state: "not-used-yet",
      reason: "no_dictation_recipe",
      setupHref: "/my-devices/mac-1",
      computer: { id: "mac-1", name: "MacBook" },
    });
  });

  it("the founder's pod: failed on one computer, installed on another, reads from the one that has it", () => {
    const [tool] = deriveDictationEngines(
      OFF,
      sources({
        transcribingTools: [TOOL],
        installs: [install("failed", "devbox"), install("installed")],
      })
    ).engines;
    expect(tool).toMatchObject({
      state: "not-used-yet",
      computer: { id: "mac-1" },
    });
  });

  it("on its way, or failed alone, is not ready and says which", () => {
    const one = (status: string) =>
      deriveDictationEngines(
        OFF,
        sources({ transcribingTools: [TOOL], installs: [install(status)] })
      ).engines[0];
    expect(one("planned")).toMatchObject({ reason: "installing" });
    expect(one("updating")).toMatchObject({ reason: "installing" });
    expect(one("failed")).toMatchObject({
      state: "not-ready",
      reason: "install_failed",
    });
  });

  it("not installed, being removed, or another tool's install: no engine", () => {
    expect(
      deriveDictationEngines(
        OFF,
        sources({
          transcribingTools: [TOOL],
          installs: [
            install("removing"),
            { ...install("installed"), capabilityKey: "media-ffmpeg" },
          ],
        })
      ).engines
    ).toEqual([]);
  });

  it("a tool that does not declare the intent is not an engine, installed or not", () => {
    expect(
      deriveDictationEngines(OFF, sources({ installs: [install("installed")] }))
        .engines
    ).toEqual([]);
  });
});

describe("the cloud switch", () => {
  it("off: cloud engines stay listed, marked not allowed; the computer tool is allowed", () => {
    const { engines } = deriveDictationEngines(
      ON,
      sources({
        providers: [provider()],
        transcribingTools: [{ slug: "t", name: "T" }],
        installs: [
          {
            computerId: "mac-1",
            computerName: "MacBook",
            capabilityKey: "t",
            status: "installed",
          },
        ],
        settings: { order: [], allowCloud: false },
      })
    );
    expect(engines.map((e) => [e.id, e.privacy.allowedByPolicy])).toEqual([
      ["provider:groq", false],
      ["tool:t", true],
    ]);
  });
});
