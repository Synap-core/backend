/**
 * The pod's dictation engines (`deriveDictationEngines`), pure: each kind, its
 * state and why, where its audio goes, and which ones a clip can take, first
 * choice first (`route`).
 *
 * Not covered here: the reads (`readDictationSources`); the GET's contract
 * over them is `routers/media-transcribe.test.ts`, what happens when an
 * engine fails is `route.test.ts`.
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

const POD = { state: "ready", model: "small" } as const;
const DOWN = { state: "down" } as const;
const ids = (engines: readonly { id: string }[]) => engines.map((e) => e.id);

const sources = (over: Partial<DictationSources> = {}): DictationSources => ({
  providers: [],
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
      }),
      null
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
      OFF,
      sources({
        providers: [
          provider({ hasApiKey: false, enabled: false }),
          provider({ providerId: "openai", name: "OpenAI", enabled: false }),
        ],
      }),
      null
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
      sources({ providers: [provider()] }),
      null
    ).engines;
    expect(groq).toMatchObject({
      state: "not-ready",
      reason: "service_not_using",
      setupHref: "/intelligence?section=service",
    });
  });

  it("of the ready providers only the service's own is on the route, whatever the order says", () => {
    const { engines, route } = deriveDictationEngines(
      ON,
      sources({
        providers: [
          provider(),
          provider({ providerId: "openai", name: "OpenAI" }),
        ],
        settings: { order: ["provider:openai"], allowCloud: true },
      }),
      null
    );
    expect(ids(engines)).toEqual(["provider:openai", "provider:groq"]);
    expect(engines.every((e) => e.state === "ready")).toBe(true);
    expect(ids(route)).toEqual(["provider:groq"]);
  });

  it("the provider in use is ready even when the pod's row has no key", () => {
    const { engines, route } = deriveDictationEngines(
      ON,
      sources({ providers: [provider({ hasApiKey: false })] }),
      null
    );
    expect(engines[0]).toMatchObject({ id: "provider:groq", state: "ready" });
    expect(ids(route)).toEqual(["provider:groq"]);
  });

  it("the service transcribes with a provider the pod has no row for: listed, ready, in use", () => {
    const out = deriveDictationEngines(ON, sources(), null);
    expect(out.engines).toEqual([
      expect.objectContaining({
        id: "provider:groq",
        label: "Groq",
        state: "ready",
        setupHref: "/intelligence?section=service",
      }),
    ]);
    expect(ids(out.route)).toEqual(["provider:groq"]);
  });

  it("no engine and no route when the service cannot transcribe", () => {
    expect(deriveDictationEngines(OFF, sources(), null)).toEqual({
      engines: [],
      route: [],
    });
  });
});

describe("the pod's own engine", () => {
  it("off: not listed. On: listed first, its audio stays on the pod", () => {
    expect(ids(deriveDictationEngines(ON, sources(), null).engines)).toEqual([
      "provider:groq",
    ]);
    const { engines, route } = deriveDictationEngines(ON, sources(), POD);
    expect(engines[0]).toEqual({
      id: "service:transcription",
      kind: "service",
      label: "Speech engine on this pod",
      where: "pod",
      privacy: {
        leavesPod: false,
        reachesThirdParty: false,
        allowedByPolicy: true,
      },
      state: "ready",
    });
    expect(ids(route)).toEqual(["service:transcription", "provider:groq"]);
  });

  it("a stored order wins; an order that does not name it puts it after the ones it names", () => {
    const route = (order: string[]) =>
      ids(
        deriveDictationEngines(
          ON,
          sources({ settings: { order, allowCloud: true } }),
          POD
        ).route
      );
    expect(route(["service:transcription", "provider:groq"])[0]).toBe(
      "service:transcription"
    );
    expect(route(["provider:groq", "service:transcription"])[0]).toBe(
      "provider:groq"
    );
    expect(route(["provider:groq"])[0]).toBe("provider:groq");
  });

  it("not answering: listed with why, off the route", () => {
    const { engines, route } = deriveDictationEngines(ON, sources(), DOWN);
    expect(engines[0]).toMatchObject({
      state: "not-ready",
      reason: "engine_down",
    });
    expect(ids(route)).toEqual(["provider:groq"]);
  });
});

describe("the cloud switch", () => {
  it("off: cloud engines stay listed, marked not allowed, and are off the route", () => {
    const { engines, route } = deriveDictationEngines(
      ON,
      sources({
        providers: [provider()],
        settings: { order: ["provider:groq"], allowCloud: false },
      }),
      POD
    );
    expect(engines.map((e) => [e.id, e.privacy.allowedByPolicy])).toEqual([
      ["provider:groq", false],
      ["service:transcription", true],
    ]);
    expect(ids(route)).toEqual(["service:transcription"]);
  });
});
