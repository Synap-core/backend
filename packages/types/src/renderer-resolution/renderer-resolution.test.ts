/**
 * The one renderer resolution. Every case of `RENDERER_RESOLUTION_CASES`
 * runs through `resolveObjectRenderer` here; each host runs the same cases
 * through its own adapter in its own repo (reachability, not shape).
 */
import { describe, expect, it } from "vitest";
import {
  ATTACHED_LOOKS_KEY,
  ENGINE_OBJECT_KINDS,
  HOME_OWNER_KINDS,
  HOST_SLOTS,
  INSTALLED_UNKNOWN,
  PREFER_LOCAL_FALLBACK_OVER_SYSTEM_DEFAULT,
  RENDERER_RESOLUTION_CASES,
  pickEffectiveRenderer,
  readAttachedLooks,
  readBoundViewCellKey,
  viewBindingRender,
  viewConfigWithCellBinding,
  rendererResolutionCaseArgs,
  resolveEntityRendererOverride,
  resolveObjectRenderer,
  type AttachedLook,
  type RendererResolutionCaseInput,
} from "./index.js";

describe("RENDERER_RESOLUTION_CASES", () => {
  it("covers every slot and every way a renderer is chosen", () => {
    const subjects = new Set(
      RENDERER_RESOLUTION_CASES.map((c) =>
        c.input.subject.kind === "entity"
          ? c.input.subject.slot
          : c.input.subject.kind
      )
    );
    expect([...subjects].sort()).toEqual([
      "document",
      "engine",
      "entity-card",
      "entity-detail",
      "home",
      "host-slot",
      "view",
    ]);
    const vias = new Set(
      RENDERER_RESOLUTION_CASES.map((c) =>
        c.expected.kind === "cell" || c.expected.kind === "surface"
          ? `${c.expected.kind}:${c.expected.via}`
          : c.expected.kind
      )
    );
    expect([...vias].sort()).toEqual(
      [
        "cell:attached-surface",
        "cell:binding",
        "builtin",
        "cell:entity-override",
        "cell:host-fallback",
        "none",
        "cell:system-default",
        "cell:view-binding",
        "surface:attached-surface",
        "surface:binding",
      ].sort()
    );
    // Every engine kind and both home owners have a row of their own.
    const engineKinds = new Set(
      RENDERER_RESOLUTION_CASES.flatMap((c) =>
        c.input.subject.kind === "engine" ? [c.input.subject.objectKind] : []
      )
    );
    expect([...engineKinds].sort()).toEqual([...ENGINE_OBJECT_KINDS].sort());
    const homeOwners = new Set(
      RENDERER_RESOLUTION_CASES.flatMap((c) =>
        c.input.subject.kind === "home" ? [c.input.subject.of] : []
      )
    );
    expect([...homeOwners].sort()).toEqual([...HOME_OWNER_KINDS].sort());
    // Every host slot has a row of its own.
    const hostSlots = new Set(
      RENDERER_RESOLUTION_CASES.flatMap((c) =>
        c.input.subject.kind === "host-slot" ? [c.input.subject.slot] : []
      )
    );
    expect([...hostSlots].sort()).toEqual([...HOST_SLOTS].sort());
    expect(RENDERER_RESOLUTION_CASES.some((c) => c.expected.readFailed)).toBe(
      true
    );
    const names = RENDERER_RESOLUTION_CASES.map((c) => c.name);
    expect(new Set(names).size).toBe(names.length);
  });

  for (const c of RENDERER_RESOLUTION_CASES) {
    it(c.name, () => {
      expect(
        resolveObjectRenderer(rendererResolutionCaseArgs(c.input))
      ).toEqual(c.expected);
    });
  }
});

describe("the parts each host re-exports", () => {
  it("pickEffectiveRenderer: an explicit binding always wins", () => {
    const bound = { kind: "cell", cellKey: "a" };
    const local = { kind: "cell", cellKey: "local" };
    for (const source of ["workspace", "profile"])
      expect(
        pickEffectiveRenderer(
          { "entity-detail": bound, sources: { "entity-detail": source } },
          "entity-detail",
          () => local
        )
      ).toBe(bound);
  });

  it("pickEffectiveRenderer: a system default yields to the local fallback on a source-aware slot only", () => {
    expect(PREFER_LOCAL_FALLBACK_OVER_SYSTEM_DEFAULT).toBe(true);
    const def = { kind: "cell", cellKey: "default" };
    const local = { kind: "cell", cellKey: "local" };
    const answer = (slot: string) => ({
      [slot]: def,
      sources: { [slot]: "default" },
    });
    expect(
      pickEffectiveRenderer(
        answer("entity-detail"),
        "entity-detail",
        () => local
      )
    ).toBe(local);
    expect(
      pickEffectiveRenderer(answer("entity-card"), "entity-card", () => local)
    ).toBe(local);
    expect(
      pickEffectiveRenderer(answer("collection"), "collection", () => local)
    ).toBe(def);
    expect(
      pickEffectiveRenderer(
        answer("entity-detail"),
        "entity-detail",
        () => null
      )
    ).toBe(def);
    expect(pickEffectiveRenderer(undefined, "entity-detail", () => null)).toBe(
      null
    );
    expect(pickEffectiveRenderer({}, "entity-detail", () => local)).toBe(local);
  });

  it("resolveEntityRendererOverride: only a cell ref with a key counts", () => {
    expect(resolveEntityRendererOverride(undefined)).toBe(null);
    expect(resolveEntityRendererOverride({ systemData: null })).toBe(null);
    expect(
      resolveEntityRendererOverride({
        systemData: { renderer: { kind: "view", viewId: "v" } },
      })
    ).toBe(null);
    expect(
      resolveEntityRendererOverride({
        systemData: { renderer: { kind: "cell", cellKey: "" } },
      })
    ).toBe(null);
    expect(
      resolveEntityRendererOverride({
        systemData: {
          renderer: { kind: "cell", cellKey: "k", props: [1], title: "T" },
        },
      })
    ).toEqual({ kind: "cell", cellKey: "k", props: {}, title: "T" });
  });

  it("readBoundViewCellKey: only a cell rendererRef", () => {
    expect(readBoundViewCellKey(undefined)).toBe(undefined);
    expect(
      readBoundViewCellKey({ rendererRef: { kind: "cell", cellKey: "b" } })
    ).toBe("b");
    expect(
      readBoundViewCellKey({
        rendererRef: { kind: "view-adapter", adapterKey: "b" },
      })
    ).toBe(undefined);
    expect(
      readBoundViewCellKey({ rendererRef: { kind: "cell", cellKey: 3 } })
    ).toBe(undefined);
  });
});

// ── The object's own look: the branches only this module pins ─────────────

const ENTITY = "11111111-1111-4111-8111-111111111111";
const VIEW_ID = "44444444-4444-4444-8444-444444444444";
const DOC_ID = "55555555-5555-4555-8555-555555555555";
const pageCell = {
  key: "cell:acme:deal-page",
  runtime: "frame" as const,
  contentKind: "entity-detail",
  viewTypes: [],
};
const cardCell = { ...pageCell, key: "cell:acme:deal-card" };
const hostPage = { kind: "cell", cellKey: "entity-detail-deal", props: {} };
const subject = (slot: "entity-card" | "entity-detail", systemData?: unknown) =>
  ({
    kind: "entity",
    slot,
    entityId: ENTITY,
    profileSlug: "deal",
    ...(systemData !== undefined ? { systemData } : {}),
  }) as const;
const binding = (slot: string, cellKey: string) => ({
  [slot]: { kind: "cell", cellKey, props: {} },
  sources: { [slot]: "workspace" },
});
const answered = (
  looks: Record<string, AttachedLook | null>,
  bound: Record<string, unknown> = {}
) =>
  ({
    state: "ok",
    result: {
      ...bound,
      [ATTACHED_LOOKS_KEY]: {
        "entity-detail": null,
        "entity-card": null,
        ...looks,
      },
    },
  }) as const;
const resolve = (input: RendererResolutionCaseInput) =>
  resolveObjectRenderer(rendererResolutionCaseArgs(input));

describe("the object's own look (attached surfaces, decision D2)", () => {
  it("page: an answer that carries the looks retires the legacy mirror", () => {
    const input: RendererResolutionCaseInput = {
      subject: subject("entity-detail", {
        renderer: { kind: "cell", cellKey: cardCell.key },
      }),
      effective: answered({}, binding("entity-detail", pageCell.key)),
      installed: [pageCell, cardCell],
      localFallback: hostPage,
    };
    expect(resolve(input)).toEqual({
      kind: "cell",
      ref: { kind: "cell", cellKey: pageCell.key, props: {} },
      via: "binding",
      readFailed: false,
    });
    // The same entity with an answer that does not carry the looks (a host
    // that did not name the object): the mirror still wins, as before.
    expect(
      resolve({
        ...input,
        effective: {
          state: "ok",
          result: binding("entity-detail", pageCell.key),
        },
      })
    ).toMatchObject({ kind: "cell", via: "entity-override" });
  });

  it("page: an attached view opens the object on that surface, over the binding", () => {
    const look: AttachedLook = {
      surface: { type: "view", id: VIEW_ID },
      body: "bento",
      title: "Deal room",
    };
    expect(
      resolve({
        subject: subject("entity-detail"),
        effective: answered(
          { "entity-detail": look },
          binding("entity-detail", pageCell.key)
        ),
        installed: [pageCell],
        localFallback: hostPage,
      })
    ).toEqual({
      kind: "surface",
      surface: { type: "view", id: VIEW_ID },
      body: "bento",
      title: "Deal room",
      via: "attached-surface",
      readFailed: false,
    });
  });

  it("page: an attached HTML page opens the object on that document", () => {
    expect(
      resolve({
        subject: subject("entity-detail"),
        effective: answered({
          "entity-detail": {
            surface: { type: "document", id: DOC_ID },
            body: "html",
          },
        }),
        installed: [],
        localFallback: null,
      })
    ).toEqual({
      kind: "surface",
      surface: { type: "document", id: DOC_ID },
      body: "html",
      via: "attached-surface",
      readFailed: false,
    });
  });

  it("card: a view attached in the card slot is not a card: the kind decides", () => {
    expect(
      resolve({
        subject: subject("entity-card"),
        effective: answered(
          {
            "entity-card": {
              surface: { type: "view", id: VIEW_ID },
              body: "view",
            },
          },
          binding("entity-card", cardCell.key)
        ),
        installed: [{ ...cardCell, contentKind: "entity-card" }],
        selfKeys: ["__entity-block"],
        localFallback: "builtin",
      })
    ).toMatchObject({ kind: "cell", via: "binding" });
  });

  it("a legacy look the pod folded in (no surface: an entity with no space) is the override", () => {
    expect(
      resolve({
        subject: subject("entity-detail"),
        effective: answered({
          "entity-detail": {
            surface: null,
            body: "cell",
            cellKey: pageCell.key,
            props: { tone: "warm" },
          },
        }),
        installed: [pageCell],
        localFallback: hostPage,
      })
    ).toEqual({
      kind: "cell",
      ref: { kind: "cell", cellKey: pageCell.key, props: { tone: "warm" } },
      via: "entity-override",
      readFailed: false,
    });
  });

  it("a failed read is not an answer: the legacy mirror still draws", () => {
    expect(
      resolve({
        subject: subject("entity-detail", {
          renderer: { kind: "cell", cellKey: pageCell.key },
        }),
        effective: { state: "failed" },
        installed: [pageCell],
        localFallback: hostPage,
      })
    ).toMatchObject({ kind: "cell", via: "entity-override" });
  });

  it("readAttachedLooks: only a well-formed answer counts", () => {
    expect(readAttachedLooks(undefined)).toBe(null);
    expect(readAttachedLooks({})).toBe(null);
    expect(readAttachedLooks({ [ATTACHED_LOOKS_KEY]: null })).toBe(null);
    expect(readAttachedLooks({ [ATTACHED_LOOKS_KEY]: {} })).toEqual({
      "entity-detail": null,
      "entity-card": null,
    });
    const looks = readAttachedLooks({
      [ATTACHED_LOOKS_KEY]: {
        // A cell with no key, and a view with no surface, are no look.
        "entity-detail": { body: "cell", surface: null },
        "entity-card": { body: "view", surface: { type: "view", id: "" } },
      },
    });
    expect(looks).toEqual({ "entity-detail": null, "entity-card": null });
  });
});

describe("a view's binding: where it is kept, read as both hosts write it", () => {
  const KEY = "cell:mine:sprint-board";
  it("the flat field the desktop writes wins; else the nested one", () => {
    const flat = { rendererRef: { kind: "cell", cellKey: KEY } };
    expect(viewBindingRender(flat)).toBe(flat);
    const nested = { render: { rendererRef: { kind: "cell", cellKey: "x" } } };
    expect(viewBindingRender(nested)).toBe(nested.render);
    expect(viewBindingRender(undefined)).toBeUndefined();
    expect(viewBindingRender(["not", "a", "config"])).toBeUndefined();
  });
  it("a written cell binding is read back as that cell, the rest kept", () => {
    const written = viewConfigWithCellBinding({ groupBy: "stage" }, KEY);
    expect(written.groupBy).toBe("stage");
    expect(readBoundViewCellKey(viewBindingRender(written))).toBe(KEY);
  });
});

describe("the command bar slot (contract 22): a bundle cell, otherwise the fallback", () => {
  const BAR = "cell:synap-renderers:command-bar";
  const installed = [
    {
      key: BAR,
      runtime: "frame" as const,
      contentKind: "command-bar",
      viewTypes: [],
    },
  ];
  const resolve = (
    effective: RendererResolutionCaseInput["effective"],
    localFallback: RendererResolutionCaseInput["localFallback"]
  ) =>
    resolveObjectRenderer(
      rendererResolutionCaseArgs({
        subject: { kind: "host-slot", slot: "command-bar" },
        effective,
        installed,
        localFallback,
      })
    );

  it("an unbound pod draws the bundle's bar cell when it has one", () => {
    expect(
      resolve(
        { state: "ok", result: { sources: {} } },
        { kind: "cell", cellKey: BAR, props: {} }
      )
    ).toEqual({
      kind: "cell",
      ref: { kind: "cell", cellKey: BAR, props: {} },
      via: "host-fallback",
      readFailed: false,
    });
  });

  it("with no bundle bar, the host's own built-in, never nothing", () => {
    expect(resolve({ state: "ok", result: {} }, "builtin")).toEqual({
      kind: "builtin",
      readFailed: false,
    });
    expect(resolve({ state: "failed" }, null)).toEqual({
      kind: "builtin",
      readFailed: true,
    });
  });
});

describe("an uninstalled or unknown look: installed is an input of the rule", () => {
  const KEY = "cell:acme:gone";
  const SUBJECT_CARD = {
    kind: "entity" as const,
    slot: "entity-card" as const,
    entityId: "e1",
    profileSlug: "deal",
  };
  const bound = (slot: string, source: string) => ({
    state: "ok" as const,
    result: {
      [slot]: { kind: "cell", cellKey: KEY, props: {} },
      sources: { [slot]: source },
    },
  });
  const run = (
    subject: Parameters<typeof resolveObjectRenderer>[0]["subject"],
    effective: Parameters<typeof resolveObjectRenderer>[0]["effective"],
    installed: Parameters<typeof resolveObjectRenderer>[0]["installed"],
    localFallback:
      "builtin" | { kind: "cell"; cellKey: string; props: object } | null
  ) =>
    resolveObjectRenderer({
      subject,
      effective,
      installed,
      host: { localFallback: () => localFallback as never },
    });
  const nothing = () => undefined;
  const unknown = () => INSTALLED_UNKNOWN;
  const CARD_PACK = {
    kind: "cell" as const,
    cellKey: "cell:pack:card",
    props: {},
  };

  // Fails when the `installed(bound.ref.cellKey) !== undefined` line of the
  // card branch is removed.
  it("card: a bound look that is not installed falls to the host's card", () => {
    expect(
      run(SUBJECT_CARD, bound("entity-card", "workspace"), nothing, "builtin")
    ).toEqual({
      kind: "builtin",
      readFailed: false,
    });
  });

  // Same line: the system default is a binding too (pod admin has no such cell).
  it("card: a system default that is not installed falls to the pack's card", () => {
    expect(
      run(SUBJECT_CARD, bound("entity-card", "default"), nothing, CARD_PACK)
    ).toEqual({
      kind: "cell",
      ref: CARD_PACK,
      via: "host-fallback",
      readFailed: false,
    });
  });

  // Fails when the new `installed(picked.ref.cellKey) === undefined` block of
  // the entity-detail branch is removed.
  it("page: a bound look that is not installed falls to the host's fallback", () => {
    const page = { ...SUBJECT_CARD, slot: "entity-detail" as const };
    expect(
      run(page, bound("entity-detail", "profile"), nothing, "builtin")
    ).toEqual({
      kind: "builtin",
      readFailed: false,
    });
    expect(run(page, bound("entity-detail", "profile"), nothing, null)).toEqual(
      {
        kind: "none",
        readFailed: false,
      }
    );
  });

  // Fails when the `installed(bound.cellKey) !== undefined` line in
  // `resolveObjectPage` is removed.
  it("engine page: a bound look that is not installed falls to the host's fallback", () => {
    const engine = {
      kind: "engine" as const,
      objectKind: "playbook" as const,
      slot: "detail" as const,
      objectId: "p1",
    };
    expect(
      run(engine, bound("entity-detail", "workspace"), nothing, null)
    ).toEqual({ kind: "none", readFailed: false });
  });

  // Fails when "unknown" is read as "nothing installed" (e.g. a check that
  // only accepts an object answer), on all three paths.
  it("an UNKNOWN installed set keeps the pod's look; it is not 'nothing installed'", () => {
    const page = { ...SUBJECT_CARD, slot: "entity-detail" as const };
    const engine = {
      kind: "engine" as const,
      objectKind: "playbook" as const,
      slot: "detail" as const,
      objectId: "p1",
    };
    expect(
      run(SUBJECT_CARD, bound("entity-card", "workspace"), unknown, "builtin")
    ).toMatchObject({
      kind: "cell",
      via: "binding",
    });
    expect(
      run(page, bound("entity-detail", "profile"), unknown, "builtin")
    ).toMatchObject({
      kind: "cell",
      via: "binding",
    });
    expect(
      run(engine, bound("entity-detail", "workspace"), unknown, null)
    ).toMatchObject({
      kind: "cell",
      via: "binding",
    });
  });
});
