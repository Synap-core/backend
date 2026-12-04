import { describe, expect, it } from "vitest";
import { parseOpenParams } from "./open-params";
import {
  bounceAddressParams,
  bounceReceipt,
  bounceCard,
  entityPageMedia,
  entitySummary,
  mapOpenTarget,
  openPathForResolved,
  opensOnMap,
  packageUpdateOpenPath,
  redactSecretProperties,
  runFlowTypeOf,
  type ResolvedOpen,
} from "./open-model";

const ID = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const WS = "11111111-2222-4333-8444-555555555555";
const UPDATED = new Date("2026-10-17T09:00:00Z");

const resolved = (over: Partial<ResolvedOpen>): ResolvedOpen => ({
  type: "document",
  id: ID,
  displayName: "Q3 plan",
  workspaceId: WS,
  updatedAt: UPDATED,
  openable: true,
  ...over,
});

describe("bounceReceipt — diagnose.resolveOpen names the bounced object", () => {
  it("names it when the resolver agrees on the kind", () => {
    expect(bounceReceipt("document", resolved({}))).toEqual({
      title: "Q3 plan",
      workspaceId: WS,
      updatedAt: UPDATED,
    });
  });

  it("says nothing of when for a kind that does not record it", () => {
    expect(
      bounceReceipt("document", resolved({ updatedAt: null }))?.updatedAt
    ).toBeNull();
  });

  it("refuses a name for a DIFFERENT kind (a wrong name is worse than none)", () => {
    expect(bounceReceipt("document", resolved({ type: "entity" }))).toBeNull();
    expect(
      bounceReceipt("document", resolved({ type: "unknown", openable: false }))
    ).toBeNull();
  });

  it("never falls back to the id; a space has no space", () => {
    expect(
      bounceReceipt("channel", resolved({ type: "channel", displayName: " " }))
    ).toBeNull();
    expect(
      bounceReceipt(
        "workspace",
        resolved({ type: "workspace", workspaceId: ID })
      )?.workspaceId
    ).toBeNull();
    expect(bounceReceipt("document", undefined)).toBeNull();
  });
});

describe("bounceCard: what a card for an object with no web page says", () => {
  it("an object with a console page leads with it; the Synap app is the second door", () => {
    expect(bounceCard({ consolePage: true })).toEqual({
      summary: null,
      status: null,
      app: "secondary",
    });
  });

  it("an object with none says so, and the Synap app is the door", () => {
    expect(bounceCard({ consolePage: false })).toEqual({
      summary: "It has no page on the web yet. Open it in the Synap app.",
      status: "No web page",
      app: "primary",
    });
  });

  it("never lists our object kinds", () => {
    for (const consolePage of [true, false]) {
      const { summary } = bounceCard({ consolePage });
      expect(summary ?? "").not.toMatch(
        /entities|sessions|runs|capabilities|channels|The web shows/
      );
    }
  });
});

describe("openPathForResolved — the bare /open/<id> resolver", () => {
  it.each([
    ["entity", `/open/entity/${ID}`],
    ["automation", `/open/automation/${ID}`],
    ["session", `/open/session/${ID}`],
    ["document", `/open/document/${ID}`],
    ["skill", `/open/skill/${ID}`],
    ["proposal", `/proposal/${ID}`],
  ])("%s → %s", (type, path) => {
    expect(openPathForResolved(resolved({ type }))).toBe(path);
  });

  it("nothing visible, nothing openable, or an unknown label → stays put", () => {
    expect(
      openPathForResolved(resolved({ type: "unknown", openable: false }))
    ).toBeNull();
    expect(
      openPathForResolved(resolved({ type: "external_send", openable: false }))
    ).toBeNull();
    expect(openPathForResolved(resolved({ type: "spaceship" }))).toBeNull();
  });

  it("a playbook run keeps its flowType, or the app opens the automation reader", () => {
    expect(
      openPathForResolved(
        resolved({ type: "run", params: { flowType: "playbook" } })
      )
    ).toBe(`/open/run/${ID}?flowType=playbook`);
  });

  it("forwards only allowlisted address params, never a typo or a stray key", () => {
    expect(
      openPathForResolved(
        resolved({
          type: "run",
          params: { flowType: "playbok", x: "1", constructor: "y" },
        })
      )
    ).toBe(`/open/run/${ID}`);
    expect(
      openPathForResolved(
        resolved({ type: "entity", params: { flowType: "playbook" } })
      )
    ).toBe(`/open/entity/${ID}`);
  });
});

describe("bounceAddressParams — what the app link must carry", () => {
  it("takes the run's flowType from the resolver when it agrees on the kind", () => {
    expect(
      bounceAddressParams(
        "run",
        resolved({ type: "run", params: { flowType: "playbook" } })
      )
    ).toEqual({ flowType: "playbook" });
  });

  it("carries nothing on a kind mismatch, a failed lookup or an unknown value", () => {
    expect(
      bounceAddressParams(
        "run",
        resolved({ type: "entity", params: { flowType: "playbook" } })
      )
    ).toBeUndefined();
    expect(bounceAddressParams("run", undefined)).toBeUndefined();
    expect(
      bounceAddressParams(
        "run",
        resolved({ type: "run", params: { flowType: "nope" } })
      )
    ).toBeUndefined();
  });
});

describe("entitySummary", () => {
  it("prefers the preview column and names no property", () => {
    expect(
      entitySummary({ preview: "Short", properties: { description: "Long" } })
    ).toEqual({ text: "Short", propertySlug: null });
  });

  it("falls back to a prose property and says which", () => {
    expect(entitySummary({ properties: { content: "Body" } })).toEqual({
      text: "Body",
      propertySlug: "content",
    });
    expect(entitySummary({})).toEqual({ text: null, propertySlug: null });
  });
});

describe("redactSecretProperties", () => {
  it("masks secret-typed values only", () => {
    expect(
      redactSecretProperties({ apiKey: "sk-live", name: "Ada", empty: null }, [
        { slug: "apiKey", valueType: "secret" },
        { slug: "name", valueType: "string" },
        { slug: "empty", valueType: "secret" },
      ])
    ).toEqual({ apiKey: "••••••", name: "Ada", empty: null });
  });
});

describe("runFlowTypeOf — which run a /open/run page reads", () => {
  it("the link's own flow type wins when it is one runs.get accepts", () => {
    expect(runFlowTypeOf("agent_write", undefined)).toBe("agent_write");
    expect(
      runFlowTypeOf(
        "chat",
        resolved({ type: "run", params: { flowType: "playbook" } })
      )
    ).toBe("chat");
  });

  it("falls back to the resolver when the link has none, or a bad one", () => {
    const run = resolved({ type: "run", params: { flowType: "playbook" } });
    expect(runFlowTypeOf(undefined, run)).toBe("playbook");
    expect(runFlowTypeOf("playbook&x=1", run)).toBe("playbook");
  });

  it("is null when neither can tell — never a guessed automation", () => {
    expect(runFlowTypeOf(undefined, undefined)).toBeNull();
    expect(runFlowTypeOf(undefined, resolved({ type: "unknown" }))).toBeNull();
    expect(
      runFlowTypeOf(
        undefined,
        resolved({ type: "entity", params: { flowType: "playbook" } })
      )
    ).toBeNull();
    expect(
      runFlowTypeOf(
        "nope",
        resolved({ type: "run", params: { flowType: "nope" } })
      )
    ).toBeNull();
  });
});

describe("entityPageMedia — what an entity's page leads with", () => {
  const ENT = "55555555-5555-4555-8555-555555555555";
  const DOC = "66666666-6666-4666-8666-666666666666";
  const OTHER = "77777777-7777-4777-8777-777777777777";

  it("an uploaded image is the page's media, and its body is not read as text", () => {
    expect(
      entityPageMedia(
        { id: ENT, documentId: DOC, properties: { mimeType: "image/png" } },
        null
      )
    ).toEqual({
      media: { via: "stored", documentId: DOC, mime: "image/png" },
      bodyIsMedia: true,
    });
  });

  // The `file` kind's own declaration (the live profile, 5 Nov 2026).
  const FILE_KIND = {
    presentation: {
      family: "media",
      media: { kind: "auto", source: { documentId: true } },
    },
  };

  it("an HTML page kept as a file is never media: its body is read and runs", () => {
    expect(
      entityPageMedia(
        { id: ENT, documentId: DOC, properties: { mimeType: "text/html" } },
        FILE_KIND
      )
    ).toEqual({ media: null, bodyIsMedia: false });
  });

  it("any other file the kind declares stays its media (a PDF, an image)", () => {
    for (const mimeType of ["application/pdf", "image/png"]) {
      expect(
        entityPageMedia(
          { id: ENT, documentId: DOC, properties: { mimeType } },
          FILE_KIND
        ).bodyIsMedia,
        mimeType
      ).toBe(true);
    }
  });

  it("a declared media property is the media; the body stays a body", () => {
    const uiHints = {
      presentation: {
        family: "media",
        media: { source: { property: "asset-document-id" } },
      },
    };
    expect(
      entityPageMedia(
        {
          id: ENT,
          documentId: DOC,
          properties: { "asset-document-id": OTHER },
        },
        uiHints
      )
    ).toEqual({
      media: { via: "stored", documentId: OTHER },
      bodyIsMedia: false,
    });
  });

  it("a pod-held copy is drawn; a page with no media leads with none", () => {
    const copy = {
      documentId: OTHER,
      mime: "image/webp",
      bytes: 10,
      sourceUrl: "https://cdn.example/cover.webp",
      copiedAt: "2026-10-26T00:00:00Z",
    };
    expect(
      entityPageMedia({ id: ENT, systemData: { media: [copy] } }, null).media
    ).toMatchObject({ via: "stored", documentId: OTHER, mime: "image/webp" });
    expect(
      entityPageMedia(
        { id: ENT, documentId: DOC, properties: { mimeType: "text/markdown" } },
        null
      )
    ).toEqual({ media: null, bodyIsMedia: false });
  });
});

describe("packageUpdateOpenPath — the links the CLI and agents print", () => {
  it("sends /open/update/<slug> to its Review page", () => {
    expect(packageUpdateOpenPath(["update", "facecam-edit"])).toBe(
      "/marketplace/updates/facecam-edit"
    );
  });

  it("sends /open/updates to Marketplace › Updates", () => {
    expect(packageUpdateOpenPath(["updates"])).toBe("/marketplace?tab=updates");
  });

  it("leaves every other address to the object routes", () => {
    expect(packageUpdateOpenPath(["entity", ID])).toBeNull();
    expect(packageUpdateOpenPath([ID])).toBeNull();
    expect(packageUpdateOpenPath(["update"])).toBeNull();
    expect(packageUpdateOpenPath(["updates", "x"])).toBeNull();
    expect(packageUpdateOpenPath(["update", "a/b"])).toBeNull();
    expect(packageUpdateOpenPath(["update", "<script>"])).toBeNull();
  });
});

describe("opensOnMap — a member's space or project link draws its map (decision 2fc8b713)", () => {
  it("a space's and a project's link try the map", () => {
    expect(opensOnMap(parseOpenParams("workspace", WS))).toBe(true);
    expect(opensOnMap(parseOpenParams("project", ID))).toBe(true);
  });

  it("every other bounce kind keeps its card", () => {
    expect(opensOnMap(parseOpenParams("proposal", ID))).toBe(false);
    expect(opensOnMap(parseOpenParams("settings", "ai"))).toBe(false);
  });

  it("an id that is not a uuid is never looked up: it keeps the card", () => {
    // A bounce id need only be a safe token; the resolver takes a uuid.
    expect(parseOpenParams("workspace", "ws_1").status).toBe("bounce");
    expect(opensOnMap(parseOpenParams("workspace", "ws_1"))).toBe(false);
    expect(opensOnMap(parseOpenParams("workspace", "not a/safe id"))).toBe(
      false
    );
  });

  it("a hosted kind is drawn by its own page, never the map", () => {
    expect(opensOnMap(parseOpenParams("entity", ID))).toBe(false);
    expect(opensOnMap(parseOpenParams("view", ID))).toBe(false);
  });
});

describe("mapOpenTarget — what a member's map link draws, or the card", () => {
  it("a space the reader sees: its map, the space itself as the lens", () => {
    expect(
      mapOpenTarget(
        "workspace",
        WS,
        resolved({ type: "workspace", id: WS, displayName: "Builder" })
      )
    ).toEqual({
      anchor: { kind: "workspace", id: WS },
      // The resolver's space for a space is itself; the bounce receipt
      // drops it (a space has no space to name), the map needs it.
      workspaceId: WS,
      name: "Builder",
    });
  });

  it("a project the reader sees: its map, its own space as the lens", () => {
    expect(
      mapOpenTarget(
        "project",
        ID,
        resolved({ type: "project", displayName: "Launch", workspaceId: WS })
      )
    ).toEqual({
      anchor: { kind: "project", id: ID },
      workspaceId: WS,
      name: "Launch",
    });
  });

  it("a pod-personal project has no space to lens: null, never another id", () => {
    expect(
      mapOpenTarget(
        "project",
        ID,
        resolved({ type: "project", displayName: "Launch", workspaceId: null })
      )?.workspaceId
    ).toBeNull();
  });

  it("nothing the reader can see, or a stale id: the bounce card", () => {
    expect(
      mapOpenTarget(
        "workspace",
        WS,
        resolved({ type: "unknown", displayName: null, openable: false })
      )
    ).toBeNull();
    expect(mapOpenTarget("project", ID, undefined)).toBeNull();
  });

  it("an id the resolver reads as another kind: the bounce card", () => {
    expect(
      mapOpenTarget("workspace", ID, resolved({ type: "project" }))
    ).toBeNull();
    expect(
      mapOpenTarget("project", ID, resolved({ type: "workspace" }))
    ).toBeNull();
  });

  it("no name: the bounce card, never a map titled by a uuid", () => {
    expect(
      mapOpenTarget(
        "workspace",
        WS,
        resolved({ type: "workspace", id: WS, displayName: "  " })
      )
    ).toBeNull();
  });
});
