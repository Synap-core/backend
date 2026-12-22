import { describe, expect, it } from "vitest";
import { intelligenceHref } from "../../../../lib/console-nav";
import {
  INTELLIGENCE_TABS,
  INTELLIGENCE_TAB_PARAM,
  READ_LINES_CAP,
  answeringService,
  byOrder,
  howChosen,
  modelsToAdd,
  pickerOptions,
  providerRowView,
  runsOnLine,
  serviceHealthPill,
  serviceStatePill,
  transcriptionPatch,
  whatItMayRead,
  withModels,
  yourAiView,
  type ProviderLike,
} from "./intelligence-model";

describe("the Your AI tab's address", () => {
  // The pod's "Synap AI is not connected" refusal links this exact path
  // (@synap/api `SYNAP_AI_CONSOLE_PATH`, pinned in synap-ai-ceiling.pglite.test.ts).
  it("is /intelligence?section=your-ai, and the tab the param names exists", () => {
    expect(intelligenceHref("your-ai")).toBe("/intelligence?section=your-ai");
    expect(INTELLIGENCE_TAB_PARAM).toBe("section");
    expect(INTELLIGENCE_TABS.map((t) => t.key)).toContain("your-ai");
  });

  it("Your AI is the default tab: the bare page lands on it", () => {
    expect(INTELLIGENCE_TABS[0].key).toBe("your-ai");
    expect(intelligenceHref()).toBe("/intelligence");
  });
});

describe("yourAiView: where the person's Synap AI stands", () => {
  it("paused wins over connected: it keeps its grants but does nothing, and the one action is Resume", () => {
    const v = yourAiView({
      connected: true,
      paused: true,
      grants: [{ permissions: ["entity.read"] }],
    });
    expect(v.status).toEqual({ kind: "stale", label: "Paused" });
    expect(v.primary).toBe("resume");
  });

  it("no live grant: Not connected, a warning (apps are refused), and the action is choosing what it may read", () => {
    const v = yourAiView({ connected: false, paused: false, grants: [] });
    expect(v.status).toEqual({ kind: "stale", label: "Not connected" });
    expect(v.primary).toBe("choose-access");
    expect(v.sentence).toMatch(/cannot chat/);
  });

  it("a live grant: Connected, healthy", () => {
    const v = yourAiView({
      connected: true,
      paused: false,
      grants: [{ permissions: ["entity.read"] }],
    });
    expect(v.status).toEqual({
      kind: "healthy",
      label: "Connected",
      quiet: true,
    });
    expect(v.primary).toBe("choose-access");
  });
});

describe("whatItMayRead", () => {
  const label = (p: string) => `L:${p}`;

  it("nothing granted reads nothing, with no place", () => {
    expect(whatItMayRead([], label)).toEqual({
      lines: [],
      more: 0,
      where: null,
    });
  });

  it("one line per distinct permission across grants, in order, capped, with the rest counted", () => {
    const perms = Array.from(
      { length: READ_LINES_CAP + 2 },
      (_, i) => `p${i}.read`
    );
    const r = whatItMayRead(
      [
        { permissions: perms.slice(0, 3), workspaceIds: ["w1"] },
        { permissions: [perms[0]!, ...perms.slice(3)], workspaceIds: ["w2"] },
      ],
      label
    );
    expect(r.lines).toEqual(perms.slice(0, READ_LINES_CAP).map(label));
    expect(r.more).toBe(2);
    expect(r.where).toBe("In 2 spaces");
  });

  it("a grant with no space list reads every space", () => {
    expect(
      whatItMayRead(
        [
          { permissions: ["a"], workspaceIds: ["w1"] },
          { permissions: ["b"], workspaceIds: null },
        ],
        label
      ).where
    ).toBe("In every space you can open");
  });
});

describe("runsOnLine", () => {
  it("names the provider and whose key it uses", () => {
    expect(
      runsOnLine({ providerId: "anthropic", name: "Anthropic", key: "pod" })
    ).toBe("Anthropic (your key)");
    expect(
      runsOnLine({ providerId: "openrouter", name: "OpenRouter", key: "space" })
    ).toBe("OpenRouter (this space's key)");
  });

  it("Synap credits carry no key words", () => {
    expect(
      runsOnLine({ providerId: null, name: "Synap credits", key: "synap" })
    ).toBe("Synap credits");
  });
});

const P = (over: Partial<ProviderLike> = {}): ProviderLike => ({
  providerId: "openrouter",
  name: "OpenRouter",
  baseUrl: "https://openrouter.ai/api/v1/",
  enabled: true,
  hasApiKey: true,
  priority: 10,
  models: [{ id: "a" }, { id: "b" }],
  ...over,
});

describe("providerRowView: the shared connection rule, never a second table", () => {
  it("a disabled provider is Off, never 'no key'", () => {
    const v = providerRowView(P({ enabled: false, hasApiKey: false }));
    expect(v.status?.label).toBe("Off");
  });

  it("enabled with no key is Not connected", () => {
    expect(providerRowView(P({ hasApiKey: false })).status?.label).toBe(
      "Not connected"
    );
  });

  it("a failed check here reads Failing, red", () => {
    expect(providerRowView(P(), true).status).toEqual({
      kind: "down",
      label: "Failing",
    });
  });

  it("a working provider carries no chip on its row, but its page shows Connected", () => {
    const v = providerRowView(P());
    expect(v.status).toBeNull();
    expect(v.pagePill).toEqual({ kind: "healthy", label: "Connected" });
  });

  it("the line says order, model count and host", () => {
    expect(providerRowView(P()).line).toBe(
      "#10 · 2 models · openrouter.ai/api/v1"
    );
    expect(providerRowView(P({ models: [] })).line).toContain(
      "No models listed"
    );
  });
});

describe("byOrder", () => {
  it("lower priority first, then id: the IS routing order", () => {
    expect(
      byOrder([
        P({ providerId: "b", priority: 5 }),
        P({ providerId: "c", priority: 1 }),
        P({ providerId: "a", priority: 5 }),
      ]).map((p) => p.providerId)
    ).toEqual(["c", "a", "b"]);
  });
});

describe("a check's models: Add to list", () => {
  it("offers only what the provider does not list yet, once each", () => {
    expect(modelsToAdd([{ id: "a" }], ["a", "b", "b", "c"])).toEqual([
      "b",
      "c",
    ]);
  });

  it("adding keeps every declared model and its fields, and appends the new ids", () => {
    const declared = [{ id: "a", tier: "free" as const, contextWindow: 8000 }];
    expect(withModels(declared, ["a", "b"])).toEqual([
      { id: "a", tier: "free", contextWindow: 8000 },
      { id: "b" },
    ]);
  });
});

describe("transcriptionPatch: an edit sends the transcription model only when it changed", () => {
  it("sends nothing when the field is untouched (blank stays blank, a model stays)", () => {
    expect(transcriptionPatch(null, "")).toEqual({});
    expect(transcriptionPatch(undefined, "  ")).toEqual({});
    expect(transcriptionPatch("whisper-1", " whisper-1 ")).toEqual({});
  });

  it("sends the typed model, trimmed", () => {
    expect(transcriptionPatch(null, " whisper-large-v3-turbo ")).toEqual({
      transcriptionModel: "whisper-large-v3-turbo",
    });
    expect(transcriptionPatch("whisper-1", "gpt-4o-transcribe")).toEqual({
      transcriptionModel: "gpt-4o-transcribe",
    });
  });

  it("clearing a stored model sends a blank one: the AI service's default again", () => {
    expect(transcriptionPatch("whisper-1", "")).toEqual({
      transcriptionModel: "",
    });
  });
});

describe("pickerOptions: the image and embedding pickers", () => {
  const models = [
    {
      id: "openrouter/a",
      label: "a",
      providerName: "OpenRouter",
      isDefault: true,
    },
  ];

  it("lists every model apps can choose, by its full id", () => {
    expect(pickerOptions(models, null)).toEqual([
      { key: "openrouter/a", label: "a · OpenRouter" },
    ]);
  });

  it("a stored model no longer offered is kept and said, never shown as none", () => {
    expect(pickerOptions(models, "gone/x").at(-1)).toEqual({
      key: "gone/x",
      label: "gone/x (no longer offered)",
      missing: true,
    });
  });
});

describe("the service that answers", () => {
  const S = (id: string, isDefault: boolean) => ({
    id,
    serviceId: id,
    name: id,
    status: "active",
    enabled: true,
    isDefault,
  });

  it("is the resolver's pick (isDefault), or none", () => {
    expect(answeringService([S("a", false), S("b", true)])?.id).toBe("b");
    expect(answeringService([S("a", false)])).toBeNull();
  });

  it("says how it was chosen from the stored flag", () => {
    expect(howChosen(true)).toMatch(/Marked as the pod's default/);
    expect(howChosen(false)).toMatch(/first working service/);
  });
});

describe("serviceHealthPill", () => {
  it("never checked is not healthy", () => {
    expect(serviceHealthPill(null)).toEqual({
      kind: "unknown",
      label: "Not checked yet",
    });
  });

  it("maps the worker's verdicts", () => {
    expect(serviceHealthPill("healthy").kind).toBe("healthy");
    expect(serviceHealthPill("unhealthy")).toEqual({
      kind: "down",
      label: "Not answering",
    });
    expect(serviceHealthPill("unmonitored").label).toBe("Not monitored");
  });
});

describe("serviceStatePill", () => {
  it("a disabled service is Off whatever its status", () => {
    expect(serviceStatePill({ status: "active", enabled: false })).toEqual({
      kind: "unknown",
      label: "Off",
    });
  });

  it("suspended is the service's word, not a subscription's", () => {
    expect(serviceStatePill({ status: "suspended", enabled: true }).label).toBe(
      "Suspended"
    );
  });
});
