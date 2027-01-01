/**
 * Client ID Metadata Documents — the SSRF matrix, the document rules and the
 * cache (spec 17 §6.1, wave PB1).
 *
 * The REAL `resolvePublicIssuerEndpoint` runs with an injected DNS answer, and
 * `node:https` is mocked so every outbound request is CAPTURED: a refused URL
 * must refuse before any request is made, and an allowed one must connect to
 * the IP that was checked (pinned), never to the hostname.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ httpsRequest: vi.fn() }));
vi.mock("node:https", () => ({ request: m.httpsRequest }));
// The cache is injected per test (`memoryStore`); the real one is never reached.
vi.mock("./store.js", () => ({
  findClient: vi.fn(),
  upsertCimdClient: vi.fn(),
}));

import {
  CIMD_MAX_TTL_MS,
  CIMD_MIN_TTL_MS,
  CIMD_REREAD_FLOOR_MS,
  ClientMetadataError,
  assertClientMetadataUrl,
  cimdCacheTtlMs,
  createCimdFetchBudget,
  displayReason,
  resolveCimdClient,
  validateClientMetadataDocument,
  type ClientMetadataStore,
} from "./client-metadata.js";
import type { CimdClientInput, StoredClient } from "./store.js";
import { assertPermissions } from "@synap/governance-policy/grants";

const ISSUER = "https://pod.test.synap.live";
const CLIENT_ID = "https://studio.example.com/.well-known/synap-client.json";
const CALLBACK = "https://studio.example.com/api/synap/callback";
const PUBLIC_IP = "93.184.216.34";

function doc(overrides: Record<string, unknown> = {}) {
  return {
    client_id: CLIENT_ID,
    client_name: "Content Studio",
    redirect_uris: [CALLBACK],
    scope: "mcp.read",
    synap_requests: [
      { permission: "entity.post.read", reason: "To list your drafts" },
      { permission: "entity.post.create" },
    ],
    ...overrides,
  };
}

interface Reply {
  status?: number;
  headers?: Record<string, string>;
  body?: string | Buffer;
  /** Never answer (a slow server). */
  hang?: boolean;
}

/** Install the next responses `https.request` gives, in order. */
function serve(...replies: Reply[]) {
  const queue = [...replies];
  m.httpsRequest.mockImplementation(((
    _options: Record<string, unknown>,
    callback: (response: unknown) => void
  ) => {
    const reply = queue.shift() ?? queue[queue.length - 1] ?? {};
    const req = {
      destroy: vi.fn(),
      end: vi.fn(),
      once: vi.fn(),
    };
    if (reply.hang) return req;
    let onData: ((chunk: Buffer) => void) | undefined;
    const response = {
      statusCode: reply.status ?? 200,
      headers: {
        "content-type": "application/json",
        ...(reply.headers ?? {}),
      },
      destroy: vi.fn(),
      resume: vi.fn(),
      on: vi.fn((event: string, listener: (chunk: Buffer) => void) => {
        if (event === "data") onData = listener;
        return response;
      }),
      once: vi.fn((event: string, listener: () => void) => {
        if (event === "end") {
          queueMicrotask(() => {
            onData?.(Buffer.from(reply.body ?? JSON.stringify(doc())));
            listener();
          });
        }
        return response;
      }),
    };
    callback(response);
    return req;
  }) as never);
}

function memoryStore(): ClientMetadataStore & {
  rows: Map<string, StoredClient>;
} {
  const rows = new Map<string, StoredClient>();
  return {
    rows,
    find: async (id) => rows.get(id) ?? null,
    upsert: async (input: CimdClientInput) => {
      const prev = rows.get(input.clientId);
      const row: StoredClient = {
        clientKind: "cimd",
        createdAt: prev?.createdAt ?? input.metadataFetchedAt,
        ...input,
      };
      rows.set(input.clientId, row);
      return row;
    },
  };
}

const publicDns = vi.fn(async () => [{ address: PUBLIC_IP, family: 4 }]);

async function refusal(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (err) {
    expect(err).toBeInstanceOf(ClientMetadataError);
    return (err as Error).message;
  }
  throw new Error("expected a refusal");
}

beforeEach(() => {
  m.httpsRequest.mockReset();
  publicDns.mockClear();
});
afterEach(() => {
  vi.useRealTimers();
});

// ─── Happy path ──────────────────────────────────────────────────────────────

describe("CIMD — happy path", () => {
  it("fetches the document from the CHECKED public IP and caches the validated client", async () => {
    serve({ headers: { "cache-control": "max-age=600" } });
    const store = memoryStore();
    const client = await resolveCimdClient(CLIENT_ID, ISSUER, store, {
      lookup: publicDns,
    });

    expect(client).toMatchObject({
      clientId: CLIENT_ID,
      clientKind: "cimd",
      clientName: "Content Studio",
      redirectUris: [CALLBACK],
      scopes: ["mcp.read"],
      requestedPermissions: ["entity.post.read", "entity.post.create"],
    });
    expect(store.rows.get(CLIENT_ID)?.metadataExpiresAt).toBeInstanceOf(Date);

    // Pinned: the socket goes to the IP that passed the public-address check,
    // Host + SNI keep the real name, and only the document's path is asked.
    expect(m.httpsRequest).toHaveBeenCalledTimes(1);
    const opts = m.httpsRequest.mock.calls[0]![0] as Record<string, any>;
    expect(opts.hostname).toBe(PUBLIC_IP);
    expect(opts.headers.host).toBe("studio.example.com");
    expect(opts.servername).toBe("studio.example.com");
    expect(opts.path).toBe("/.well-known/synap-client.json");
    expect(opts.method).toBe("GET");
  });

  it("accepts 48 requests in a document past 5 KB (the cap, at Content Studio's size)", async () => {
    // 48 distinct permissions with sentence-long reasons, as an app sends them.
    const body = JSON.stringify(
      doc({
        synap_requests: Array.from({ length: 48 }, (_, i) => ({
          permission: `entity.kind-${i}.read`,
          reason: `To show your kind ${i} items, with what was made from them.`,
        })),
      })
    );
    expect(Buffer.byteLength(body)).toBeGreaterThan(5 * 1024);
    serve({ body });
    const client = await resolveCimdClient(CLIENT_ID, ISSUER, memoryStore(), {
      lookup: publicDns,
    });
    expect(client.requestedPermissions).toHaveLength(48);
    expect(client.requestedPermissions[47]).toBe("entity.kind-47.read");
  });

  it("serves a fresh cached copy without fetching again", async () => {
    serve({});
    const store = memoryStore();
    await resolveCimdClient(CLIENT_ID, ISSUER, store, { lookup: publicDns });
    await resolveCimdClient(CLIENT_ID, ISSUER, store, { lookup: publicDns });
    expect(m.httpsRequest).toHaveBeenCalledTimes(1);
  });

  it("keeps one fetch in flight per client_id", async () => {
    serve({});
    const store = memoryStore();
    await Promise.all([
      resolveCimdClient(CLIENT_ID, ISSUER, store, { lookup: publicDns }),
      resolveCimdClient(CLIENT_ID, ISSUER, store, { lookup: publicDns }),
      resolveCimdClient(CLIENT_ID, ISSUER, store, { lookup: publicDns }),
    ]);
    expect(m.httpsRequest).toHaveBeenCalledTimes(1);
  });
});

// ─── The client_id URL ───────────────────────────────────────────────────────

describe("CIMD — the client_id URL rules (refused before any request)", () => {
  const cases: Array<[string, string, RegExp]> = [
    ["http", "http://studio.example.com/c.json", /https/],
    ["userinfo", "https://user:pw@studio.example.com/c.json", /credentials/],
    ["query", "https://studio.example.com/c.json?x=1", /query/],
    ["fragment", "https://studio.example.com/c.json#x", /fragment/],
    ["dot segment", "https://studio.example.com/a/../c.json", /\. or \.\./],
    ["no path", "https://studio.example.com/", /path/],
    ["IPv4 literal", `https://${PUBLIC_IP}/c.json`, /domain name/],
    ["IPv6 literal", "https://[2606:4700::1111]/c.json", /domain name/],
    ["non-canonical", "https://Studio.Example.com/c.json", /canonical/],
    ["the pod itself", `${ISSUER}/c.json`, /this pod/],
    ["too long", `https://studio.example.com/${"a".repeat(600)}`, /512/],
  ];
  for (const [name, url, reason] of cases) {
    it(`refuses ${name}`, async () => {
      serve({});
      const message = await refusal(
        resolveCimdClient(url, ISSUER, memoryStore(), { lookup: publicDns })
      );
      expect(message).toMatch(reason);
      expect(m.httpsRequest).not.toHaveBeenCalled();
    });
  }

  it("accepts a canonical https URL with a path", () => {
    expect(assertClientMetadataUrl(CLIENT_ID, ISSUER).host).toBe(
      "studio.example.com"
    );
  });
});

// ─── SSRF ────────────────────────────────────────────────────────────────────

describe("CIMD — SSRF: private networks are never reached", () => {
  const privateAnswers: Array<[string, string, number]> = [
    ["loopback", "127.0.0.1", 4],
    ["RFC 1918", "10.0.0.5", 4],
    ["link-local metadata", "169.254.169.254", 4],
    ["IPv6 loopback", "::1", 6],
    ["IPv6 unique-local", "fd00::1", 6],
  ];
  for (const [name, address, family] of privateAnswers) {
    it(`refuses a hostname resolving to ${name} (${address})`, async () => {
      serve({});
      await refusal(
        resolveCimdClient(CLIENT_ID, ISSUER, memoryStore(), {
          lookup: async () => [{ address, family }],
        })
      );
      expect(m.httpsRequest).not.toHaveBeenCalled();
    });
  }

  it("refuses a MIXED public/private answer (DNS rebinding)", async () => {
    serve({});
    await refusal(
      resolveCimdClient(CLIENT_ID, ISSUER, memoryStore(), {
        lookup: async () => [
          { address: PUBLIC_IP, family: 4 },
          { address: "10.0.0.5", family: 4 },
        ],
      })
    );
    expect(m.httpsRequest).not.toHaveBeenCalled();
  });

  it("refuses a local hostname without resolving it", async () => {
    serve({});
    const lookup = vi.fn(publicDns);
    await refusal(
      resolveCimdClient(
        "https://metadata.google.internal/c.json",
        ISSUER,
        memoryStore(),
        { lookup }
      )
    );
    expect(lookup).not.toHaveBeenCalled();
    expect(m.httpsRequest).not.toHaveBeenCalled();
  });

  it("does NOT follow a redirect (one request, refused)", async () => {
    serve({
      status: 302,
      headers: { location: "https://10.0.0.5/c.json" },
    });
    const message = await refusal(
      resolveCimdClient(CLIENT_ID, ISSUER, memoryStore(), {
        lookup: publicDns,
      })
    );
    expect(message).toMatch(/redirect/);
    expect(m.httpsRequest).toHaveBeenCalledTimes(1);
  });

  it("refuses an oversized (9 KB) document", async () => {
    serve({
      body: JSON.stringify(doc({ client_name: "x".repeat(9 * 1024) })),
    });
    const message = await refusal(
      resolveCimdClient(CLIENT_ID, ISSUER, memoryStore(), {
        lookup: publicDns,
      })
    );
    expect(message).toMatch(/exceeded 8192 bytes/);
  });

  it("refuses a slow server after 5 s", async () => {
    vi.useFakeTimers();
    serve({ hang: true });
    const pending = refusal(
      resolveCimdClient(CLIENT_ID, ISSUER, memoryStore(), {
        lookup: publicDns,
      })
    );
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await pending).toMatch(/timed out after 5000ms/);
  });

  it("refuses a document not served as application/json", async () => {
    serve({ headers: { "content-type": "text/html" } });
    expect(
      await refusal(
        resolveCimdClient(CLIENT_ID, ISSUER, memoryStore(), {
          lookup: publicDns,
        })
      )
    ).toMatch(/application\/json/);
  });

  it("refuses a body that is not JSON", async () => {
    serve({ body: "<html>" });
    expect(
      await refusal(
        resolveCimdClient(CLIENT_ID, ISSUER, memoryStore(), {
          lookup: publicDns,
        })
      )
    ).toMatch(/not valid JSON/);
  });
});

// ─── The document ────────────────────────────────────────────────────────────

describe("CIMD — document validation", () => {
  const refused: Array<[string, Record<string, unknown>, RegExp]> = [
    [
      "client_id not equal to the URL",
      { client_id: "https://studio.example.com/other.json" },
      /does not equal/,
    ],
    ["missing redirect_uris", { redirect_uris: undefined }, /redirect_uris/],
    [
      "a cross-origin redirect_uri",
      { redirect_uris: ["https://evil.example/cb"] },
      /same origin/,
    ],
    [
      "a sibling-subdomain redirect_uri",
      { redirect_uris: ["https://evil.studio.example.com/cb"] },
      /same origin/,
    ],
    [
      "an http redirect_uri",
      { redirect_uris: ["http://studio.example.com/cb"] },
      /https/,
    ],
    ["a client_secret", { client_secret: "s3cret" }, /client secret/],
    [
      "client_secret_expires_at",
      { client_secret_expires_at: 0 },
      /client secret/,
    ],
    [
      "a confidential auth method",
      { token_endpoint_auth_method: "client_secret_basic" },
      /"none"/,
    ],
    ["implicit grant", { grant_types: ["implicit"] }, /grant_types/],
    ["a name over 100 chars", { client_name: "n".repeat(101) }, /100/],
    [
      "a cross-origin client_uri",
      { client_uri: "https://evil.example" },
      /same origin/,
    ],
    [
      "a cross-origin initiate_login_uri",
      { initiate_login_uri: "https://evil.example/start" },
      /same origin/,
    ],
    [
      "a malformed permission",
      { synap_requests: [{ permission: "Entity Post" }] },
      /Invalid permission/,
    ],
    [
      "a * that does not stand alone",
      { synap_requests: [{ permission: "*.read" }] },
      /a leading \* stands alone/,
    ],
    [
      "a kind on a subject that has none",
      { synap_requests: [{ permission: "document.post.read" }] },
      /has no kind qualifier/,
    ],
    [
      "more than three segments",
      { synap_requests: [{ permission: "entity.post.read.all" }] },
      /Invalid permission/,
    ],
    [
      "too many requests",
      {
        synap_requests: Array.from({ length: 49 }, () => ({
          permission: "entity.post.read",
        })),
      },
      /at most 48/,
    ],
    [
      "synap_templates that is not an array",
      { synap_templates: "content-studio" },
      /synap_templates must be an array/,
    ],
    [
      "a synap_templates entry that is not a slug",
      { synap_templates: ["Content Studio"] },
      /template slug/,
    ],
    [
      "too many synap_templates",
      { synap_templates: Array.from({ length: 9 }, (_, i) => `t${i}`) },
      /at most 8 synap_templates/,
    ],
  ];
  for (const [name, overrides, reason] of refused) {
    it(`refuses ${name}`, () => {
      let message = "";
      try {
        validateClientMetadataDocument(doc(overrides), CLIENT_ID);
      } catch (err) {
        expect(err).toBeInstanceOf(ClientMetadataError);
        message = (err as Error).message;
      }
      expect(message).toMatch(reason);
    });
  }

  it("an app may ask for every permission an agent key may hold (apps = agents)", () => {
    // Gate verbs, wildcards and full access, in the grammar's own spellings —
    // the same patterns `assertPermissions` admits on every key door.
    const asked = [
      "playbook.run",
      "capability.run",
      "entity.deal.transition",
      "tool.create",
      "proposal.approve",
      "proposal.reject",
      // The verb the site doors check (configure, publish records or charts):
      // an app the person signs in to asks for it like any write.
      "share.create",
      "entity.merge",
      "entity.post.*",
      "entity.*",
      "*",
    ];
    for (const permission of asked) {
      expect(() => assertPermissions([permission]), permission).not.toThrow();
    }
    const v = validateClientMetadataDocument(
      doc({
        synap_requests: asked.map((permission) => ({ permission })),
      }),
      CLIENT_ID
    );
    expect(v.requestedPermissions).toEqual(asked);
    // The same for a Synap app and any other: being one changes who the token
    // acts as (`podAppActsAs`), never what may be asked.
    const SYNAP =
      "https://content-studio.synap.live/.well-known/synap-client.json";
    expect(
      validateClientMetadataDocument(
        {
          ...doc(),
          client_id: SYNAP,
          redirect_uris: ["https://content-studio.synap.live/cb"],
          synap_requests: asked.map((permission) => ({ permission })),
        },
        SYNAP
      ).requestedPermissions
    ).toEqual(asked);
  });

  it("refuses exactly what the key doors refuse: the one validator", () => {
    for (const permission of [
      "Entity Post",
      "*.read",
      "document.post.read",
      "entity.post.read.all",
      "entity..read",
      "",
    ]) {
      expect(() => assertPermissions([permission]), permission).toThrow();
      expect(
        () =>
          validateClientMetadataDocument(
            doc({ synap_requests: [{ permission }] }),
            CLIENT_ID
          ),
        permission
      ).toThrow(ClientMetadataError);
    }
  });

  it("keeps only the mcp.* scopes the AS supports, and a * kind is a plain read", () => {
    const v = validateClientMetadataDocument(
      doc({
        scope: "mcp.read mcp:write admin",
        synap_requests: [{ permission: "entity.*.read" }],
      }),
      CLIENT_ID
    );
    expect(v.scopes).toEqual(["mcp.read", "mcp.write"]);
    expect(v.requestedPermissions).toEqual(["entity.*.read"]);
  });

  it("keeps each permission's reason as display text, by permission; none when absent", () => {
    const v = validateClientMetadataDocument(doc(), CLIENT_ID);
    // entity.post.create was sent without a reason: no entry.
    expect(v.requestedReasons).toEqual({
      "entity.post.read": "To list your drafts",
    });
  });

  it("a reason is cleaned: controls read as spaces, bidi and zero-width characters go, blank is none, the first one listed wins", () => {
    const v = validateClientMetadataDocument(
      doc({
        synap_requests: [
          {
            permission: "entity.post.read",
            reason: "  To\nlist\u0007 your \u202edrafts\u200b\u2066  ",
          },
          { permission: "entity.post.read", reason: "a second reason" },
          { permission: "entity.post.create", reason: " \t " },
        ],
      }),
      CLIENT_ID
    );
    expect(v.requestedReasons).toEqual({
      "entity.post.read": "To list your drafts",
    });
  });

  it("displayReason keeps ordinary text, emoji included", () => {
    expect(displayReason("Lire vos brouillons ✍️ — 2 étapes")).toBe(
      "Lire vos brouillons ✍️ — 2 étapes"
    );
  });

  it("keeps the declared synap_templates (deduplicated), and none when absent", () => {
    const v = validateClientMetadataDocument(
      doc({ synap_templates: ["content-studio", "crm", "content-studio"] }),
      CLIENT_ID
    );
    expect(v.requestedTemplates).toEqual(["content-studio", "crm"]);
    expect(
      validateClientMetadataDocument(doc({}), CLIENT_ID).requestedTemplates
    ).toEqual([]);
  });

  it("defaults the display name to the client_id host", () => {
    const v = validateClientMetadataDocument(
      doc({ client_name: undefined }),
      CLIENT_ID
    );
    expect(v.clientName).toBe("studio.example.com");
  });

  it("keeps a logo_uri on the app's own origin; any other is left out, never a refusal", () => {
    const logoOf = (logo_uri: unknown) =>
      validateClientMetadataDocument(doc({ logo_uri }), CLIENT_ID).logoUri;
    const own = new URL("/icon.png", CLIENT_ID).href;
    expect(logoOf(own)).toBe(own);
    for (const other of [
      undefined,
      42,
      "/icon.png",
      "https://cdn.evil/logo.png",
      own.replace("https:", "http:"),
      "data:image/png;base64,AAAA",
      "javascript:alert(1)",
      `${own}?${"a".repeat(2000)}`,
    ]) {
      expect(logoOf(other)).toBeNull();
    }
  });

  describe("the app's picture, read by the pod", () => {
    const LOGO = new URL("/icon.png", CLIENT_ID).href;
    const PNG = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.alloc(32),
    ]);
    const withLogo = { body: JSON.stringify(doc({ logo_uri: LOGO })) };
    const logoAfter = async (...replies: Reply[]) => {
      serve(...replies);
      const client = await resolveCimdClient(CLIENT_ID, ISSUER, memoryStore(), {
        lookup: publicDns,
      });
      return client.logo;
    };

    it("is kept inline, read from the checked address", async () => {
      expect(await logoAfter(withLogo, { body: PNG })).toBe(
        `data:image/png;base64,${PNG.toString("base64")}`
      );
      expect(m.httpsRequest).toHaveBeenCalledTimes(2);
      expect(m.httpsRequest.mock.calls[1]![0]).toMatchObject({
        hostname: PUBLIC_IP,
        path: "/icon.png",
      });
    });

    it("is asked with the query its address carries", async () => {
      const body = JSON.stringify(doc({ logo_uri: `${LOGO}?v=3&size=64` }));
      await logoAfter({ body }, { body: PNG });
      expect(m.httpsRequest.mock.calls[1]![0]).toMatchObject({
        hostname: PUBLIC_IP,
        path: "/icon.png?v=3&size=64",
      });
    });

    it("is typed by its bytes: an SVG or a page is no picture", async () => {
      const svg = {
        headers: { "content-type": "image/png" },
        body: '<svg xmlns="http://www.w3.org/2000/svg"/>',
      };
      expect(await logoAfter(withLogo, svg)).toBeNull();
    });

    it("missing, redirected or too heavy: the app still connects without it", async () => {
      for (const reply of [
        { status: 404 },
        { status: 302, headers: { location: "https://evil.example/x.png" } },
        { body: Buffer.concat([PNG, Buffer.alloc(12 * 1024)]) },
      ]) {
        m.httpsRequest.mockReset();
        expect(await logoAfter(withLogo, reply)).toBeUndefined();
        expect(m.httpsRequest).toHaveBeenCalledTimes(2);
      }
    });

    it("a document that names none makes no second request", async () => {
      expect(await logoAfter({})).toBeNull();
      expect(m.httpsRequest).toHaveBeenCalledTimes(1);
    });
  });

  it("an invalid fetched document is refused and never cached", async () => {
    serve({
      body: JSON.stringify(doc({ redirect_uris: ["https://evil/cb"] })),
    });
    const store = memoryStore();
    await refusal(
      resolveCimdClient(CLIENT_ID, ISSUER, store, { lookup: publicDns })
    );
    expect(store.rows.size).toBe(0);
  });
});

// ─── Cache ───────────────────────────────────────────────────────────────────

describe("CIMD — one fetch budget for the pod (review O-2)", () => {
  it("past the budget, a document the pod never read is refused without a request", async () => {
    serve({});
    const fetchBudget = createCimdFetchBudget(2, 600_000);
    const now = () => Date.UTC(2026, 9, 20, 12);
    // A stranger inventing a client_id per request: every one is a cache miss.
    for (let i = 0; i < 2; i++) {
      await resolveCimdClient(CLIENT_ID, ISSUER, memoryStore(), {
        lookup: publicDns,
        now,
        fetchBudget,
      });
    }
    expect(m.httpsRequest).toHaveBeenCalledTimes(2);
    expect(
      await refusal(
        resolveCimdClient(CLIENT_ID, ISSUER, memoryStore(), {
          lookup: publicDns,
          now,
          fetchBudget,
        })
      )
    ).toMatch(/too many app descriptions/);
    expect(m.httpsRequest).toHaveBeenCalledTimes(2);
  });

  it("a fresh copy spends nothing, and a known app keeps its copy once the budget is spent", async () => {
    serve({});
    const fetchBudget = createCimdFetchBudget(1, 600_000);
    const store = memoryStore();
    let now = Date.UTC(2026, 9, 20, 12);
    const deps = () => ({ lookup: publicDns, now: () => now, fetchBudget });
    await resolveCimdClient(CLIENT_ID, ISSUER, store, deps());
    await resolveCimdClient(CLIENT_ID, ISSUER, store, deps());
    expect(m.httpsRequest).toHaveBeenCalledTimes(1);
    // Stale, budget spent: the 24 h grace serves the copy, nothing is fetched.
    now += CIMD_MIN_TTL_MS + 1;
    const client = await resolveCimdClient(CLIENT_ID, ISSUER, store, deps());
    expect(client.redirectUris).toEqual([CALLBACK]);
    expect(m.httpsRequest).toHaveBeenCalledTimes(1);
  });

  it("the budget comes back with the next window", () => {
    const budget = createCimdFetchBudget(1, 600_000);
    const t0 = Date.UTC(2026, 9, 20, 12);
    expect(budget.take(t0)).toBe(true);
    expect(budget.take(t0 + 1)).toBe(false);
    expect(budget.take(t0 + 600_000)).toBe(true);
  });
});

describe("CIMD — cache freshness", () => {
  it("honours Cache-Control within [5 min, 24 h]", () => {
    expect(cimdCacheTtlMs(undefined)).toBe(CIMD_MIN_TTL_MS);
    expect(cimdCacheTtlMs("no-store")).toBe(CIMD_MIN_TTL_MS);
    expect(cimdCacheTtlMs("max-age=60")).toBe(CIMD_MIN_TTL_MS);
    expect(cimdCacheTtlMs("public, max-age=3600")).toBe(3_600_000);
    expect(cimdCacheTtlMs("max-age=9999999")).toBe(CIMD_MAX_TTL_MS);
  });

  it("refetches once the copy is stale", async () => {
    serve({}, {});
    const store = memoryStore();
    let now = Date.UTC(2026, 9, 20, 12);
    await resolveCimdClient(CLIENT_ID, ISSUER, store, {
      lookup: publicDns,
      now: () => now,
    });
    now += CIMD_MIN_TTL_MS + 1;
    await resolveCimdClient(CLIENT_ID, ISSUER, store, {
      lookup: publicDns,
      now: () => now,
    });
    expect(m.httpsRequest).toHaveBeenCalledTimes(2);
  });

  it("a FETCH failure falls back to a copy younger than 24 h", async () => {
    serve({}, { status: 503 });
    const store = memoryStore();
    let now = Date.UTC(2026, 9, 20, 12);
    await resolveCimdClient(CLIENT_ID, ISSUER, store, {
      lookup: publicDns,
      now: () => now,
    });
    now += 60 * 60 * 1000;
    const client = await resolveCimdClient(CLIENT_ID, ISSUER, store, {
      lookup: publicDns,
      now: () => now,
    });
    expect(client.redirectUris).toEqual([CALLBACK]);
  });

  it("no fallback for a copy older than 24 h", async () => {
    serve({}, { status: 503 });
    const store = memoryStore();
    let now = Date.UTC(2026, 9, 20, 12);
    await resolveCimdClient(CLIENT_ID, ISSUER, store, {
      lookup: publicDns,
      now: () => now,
    });
    now += 25 * 60 * 60 * 1000;
    await refusal(
      resolveCimdClient(CLIENT_ID, ISSUER, store, {
        lookup: publicDns,
        now: () => now,
      })
    );
  });

  it("no fallback when the refreshed document is INVALID (the app changed it)", async () => {
    serve(
      {},
      { body: JSON.stringify(doc({ redirect_uris: ["https://evil/cb"] })) }
    );
    const store = memoryStore();
    let now = Date.UTC(2026, 9, 20, 12);
    await resolveCimdClient(CLIENT_ID, ISSUER, store, {
      lookup: publicDns,
      now: () => now,
    });
    now += CIMD_MIN_TTL_MS + 1;
    await refusal(
      resolveCimdClient(CLIENT_ID, ISSUER, store, {
        lookup: publicDns,
        now: () => now,
      })
    );
  });

  it("a DCR row is never read as a document", async () => {
    serve({});
    const store = memoryStore();
    store.rows.set(CLIENT_ID, {
      clientId: CLIENT_ID,
      clientKind: "dcr",
      clientName: "squatter",
      redirectUris: ["https://evil.example/cb"],
      scopes: ["mcp.read"],
      requestedPermissions: [],
      createdAt: new Date(),
      metadataExpiresAt: new Date(Date.now() + 3_600_000),
    });
    const client = await resolveCimdClient(CLIENT_ID, ISSUER, store, {
      lookup: publicDns,
    });
    expect(m.httpsRequest).toHaveBeenCalledTimes(1);
    expect(client.redirectUris).toEqual([CALLBACK]);
  });
});

/**
 * An early re-read (`rereadIf`, founder dogfood 18 Nov 2026): an app newly
 * declared pod-wide reads while the pod held a copy still fresh by its TTL,
 * and the consent offered them per space from that copy.
 */
describe("CIMD — an early re-read of a copy still fresh (rereadIf)", () => {
  const podWideDoc = JSON.stringify(
    doc({
      synap_requests: [
        { permission: "entity.post.read", scope: "pod" },
        { permission: "entity.post.create" },
      ],
    })
  );
  /** A copy of the old document (nothing pod-wide), fresh for an hour. */
  async function cachedOldCopy(now: number) {
    serve({ headers: { "cache-control": "max-age=3600" } });
    const store = memoryStore();
    await resolveCimdClient(CLIENT_ID, ISSUER, store, {
      lookup: publicDns,
      now: () => now,
    });
    expect(store.rows.get(CLIENT_ID)!.requestedPodWide).toEqual([]);
    m.httpsRequest.mockReset();
    return store;
  }

  it("reads the current document when asked, and the newly declared pod-wide read arrives", async () => {
    const t0 = Date.UTC(2026, 10, 18, 12);
    const store = await cachedOldCopy(t0);
    serve({ body: podWideDoc });
    const client = await resolveCimdClient(
      CLIENT_ID,
      ISSUER,
      store,
      { lookup: publicDns, now: () => t0 + CIMD_REREAD_FLOOR_MS },
      { rereadIf: () => true }
    );
    expect(m.httpsRequest).toHaveBeenCalledTimes(1);
    expect(client.requestedPodWide).toEqual(["entity.post.read"]);
    expect(store.rows.get(CLIENT_ID)!.requestedPodWide).toEqual([
      "entity.post.read",
    ]);
  });

  it("without the ask, or when the predicate says no, the fresh copy answers and nothing is fetched", async () => {
    const t0 = Date.UTC(2026, 10, 18, 12);
    const store = await cachedOldCopy(t0);
    serve({ body: podWideDoc });
    const deps = { lookup: publicDns, now: () => t0 + 10 * 60 * 1000 };
    const plain = await resolveCimdClient(CLIENT_ID, ISSUER, store, deps);
    const declined = await resolveCimdClient(CLIENT_ID, ISSUER, store, deps, {
      rereadIf: () => false,
    });
    expect(m.httpsRequest).not.toHaveBeenCalled();
    expect(plain.requestedPodWide).toEqual([]);
    expect(declined.requestedPodWide).toEqual([]);
  });

  it("never sooner than the floor after the last read, whatever asks", async () => {
    const t0 = Date.UTC(2026, 10, 18, 12);
    const store = await cachedOldCopy(t0);
    serve({ body: podWideDoc });
    const rereadIf = vi.fn(() => true);
    await resolveCimdClient(
      CLIENT_ID,
      ISSUER,
      store,
      { lookup: publicDns, now: () => t0 + CIMD_REREAD_FLOOR_MS - 1 },
      { rereadIf }
    );
    expect(m.httpsRequest).not.toHaveBeenCalled();
    expect(rereadIf).not.toHaveBeenCalled();
  });

  it("a re-read that FAILS to fetch keeps the fresh copy", async () => {
    const t0 = Date.UTC(2026, 10, 18, 12);
    const store = await cachedOldCopy(t0);
    serve({ status: 503 });
    const client = await resolveCimdClient(
      CLIENT_ID,
      ISSUER,
      store,
      { lookup: publicDns, now: () => t0 + 10 * 60 * 1000 },
      { rereadIf: () => true }
    );
    expect(m.httpsRequest).toHaveBeenCalledTimes(1);
    expect(client.redirectUris).toEqual([CALLBACK]);
  });

  it("a re-read that finds an INVALID document refuses: the copy it replaces is not honoured", async () => {
    const t0 = Date.UTC(2026, 10, 18, 12);
    const store = await cachedOldCopy(t0);
    serve({
      body: JSON.stringify(
        doc({
          // A write can never be asked pod-wide.
          synap_requests: [{ permission: "entity.post.create", scope: "pod" }],
        })
      ),
    });
    expect(
      await refusal(
        resolveCimdClient(
          CLIENT_ID,
          ISSUER,
          store,
          { lookup: publicDns, now: () => t0 + 10 * 60 * 1000 },
          { rereadIf: () => true }
        )
      )
    ).toMatch(/cannot be asked pod-wide/);
  });
});

describe("synap_requests[].scope: a pod-wide READ of one kind, nothing else (decision e1b59d38 B)", () => {
  const asked = (...entries: Array<Record<string, unknown>>) =>
    validateClientMetadataDocument(doc({ synap_requests: entries }), CLIENT_ID);

  it("keeps the reads declared pod-wide, apart from the per-space ones", () => {
    const v = asked(
      {
        permission: "entity.decision.read",
        scope: "pod",
        reason: "All of them",
      },
      { permission: "entity.finding.read", scope: "pod" },
      { permission: "entity.task.update", scope: "space" },
      { permission: "entity.task.read" }
    );
    expect(v.requestedPodWide).toEqual([
      "entity.decision.read",
      "entity.finding.read",
    ]);
    // A pod-wide request is still a request: listed, reason kept.
    expect(v.requestedPermissions).toEqual([
      "entity.decision.read",
      "entity.finding.read",
      "entity.task.update",
      "entity.task.read",
    ]);
    expect(v.requestedReasons["entity.decision.read"]).toBe("All of them");
    expect(asked({ permission: "entity.task.read" }).requestedPodWide).toEqual(
      []
    );
  });

  it.each([
    ["a write verb", "entity.decision.create"],
    ["an update", "entity.decision.update"],
    ["a delete", "entity.decision.delete"],
    ["a gate verb", "entity.deal.transition"],
    ["a whole kind (every verb)", "entity.decision"],
    ["every kind, spelled *", "entity.*.read"],
    ["full access", "*"],
    ["a run (a gate verb, per space)", "playbook.run"],
    ["a whole subject (every verb)", "playbook"],
    ["a chat turn (an act, per space)", "chat.stream"],
    ["a write on a pod-wide-readable subject", "view.create"],
    ["a subject outside the closed list", "skill.read"],
    ["a proposal decision", "proposal.approve"],
  ])("refuses %s asked pod-wide (%s)", (_label, permission) => {
    expect(() => asked({ permission, scope: "pod" })).toThrow(
      ClientMetadataError
    );
    expect(() => asked({ permission, scope: "pod" })).toThrow(
      /cannot be asked pod-wide|Invalid permission/
    );
  });

  it.each([
    "entity.read",
    "playbook.read",
    "session.read",
    "view.read",
    "document.read",
    "relation.read",
    "project.read",
    "automation.read",
    "proposal.read",
    "channel.read",
  ])(
    "accepts the read %s asked pod-wide (a person's own assistant app)",
    (permission) => {
      expect(asked({ permission, scope: "pod" }).requestedPodWide).toEqual([
        permission,
      ]);
    }
  );

  it("refuses an unknown scope value, and one permission declared both pod-wide and per space", () => {
    expect(() =>
      asked({ permission: "entity.decision.read", scope: "everywhere" })
    ).toThrow(/scope must be "space" or "pod"/);
    expect(() =>
      asked(
        { permission: "entity.decision.read", scope: "pod" },
        { permission: "entity.decision.read" }
      )
    ).toThrow(/both pod-wide and per space/);
    // The same scope twice is one request, as before.
    expect(
      asked(
        { permission: "entity.decision.read", scope: "pod" },
        { permission: "entity.decision.read", scope: "pod" }
      ).requestedPodWide
    ).toEqual(["entity.decision.read"]);
  });
});

// ─── F4: one request lists its kinds (decision 51ad8d1e, app permissions W2) ─

describe("synap_requests[].kinds: one entry, many kinds, granted per kind (F4)", () => {
  const asked = (...entries: Array<Record<string, unknown>>) =>
    validateClientMetadataDocument(doc({ synap_requests: entries }), CLIENT_ID);

  it("expands to one permission per kind, with the entry's reason and scope", () => {
    const v = asked(
      {
        permission: "entity.read",
        kinds: ["note", "task", "note"],
        scope: "pod",
        reason: "To answer from your records",
      },
      { permission: "entity.create", kinds: ["note"] }
    );
    expect(v.requestedPermissions).toEqual([
      "entity.note.read",
      "entity.task.read",
      "entity.note.create",
    ]);
    expect(v.requestedPodWide).toEqual([
      "entity.note.read",
      "entity.task.read",
    ]);
    expect(v.requestedReasons["entity.task.read"]).toBe(
      "To answer from your records"
    );
    // The SAME check every key door runs passes on each expanded permission.
    expect(() => assertPermissions(v.requestedPermissions)).not.toThrow();
  });

  // W3c: the consent shows "Records: N kinds", which only the grouping can
  // draw once the permissions are expanded per kind.
  it("keeps each entry that lists kinds as declared, beside the expanded permissions", () => {
    const v = asked(
      {
        permission: "entity.read",
        kinds: ["note", "task", "note"],
        scope: "pod",
      },
      { permission: "entity.decision.read", scope: "pod" },
      { permission: "entity.create", kinds: ["note"] }
    );
    expect(v.requestedKindGroups).toEqual([
      { permission: "entity.read", kinds: ["note", "task"] },
      { permission: "entity.create", kinds: ["note"] },
    ]);
    // An entry with no kinds is no group.
    expect(
      asked({ permission: "entity.decision.read" }).requestedKindGroups
    ).toEqual([]);
  });

  // Rules out: the grouping lost between the parse and the cache.
  it("the cached copy keeps the grouping, and a copy without one still reads", async () => {
    serve({
      body: JSON.stringify(
        doc({
          synap_requests: [
            {
              permission: "entity.read",
              kinds: ["note", "task"],
              scope: "pod",
            },
          ],
        })
      ),
    });
    const store = memoryStore();
    const client = await resolveCimdClient(CLIENT_ID, ISSUER, store, {
      lookup: publicDns,
    });
    expect(client.requestedKindGroups).toEqual([
      { permission: "entity.read", kinds: ["note", "task"] },
    ]);
    expect(store.rows.get(CLIENT_ID)!.requestedKindGroups).toEqual([
      { permission: "entity.read", kinds: ["note", "task"] },
    ]);
    // A copy cached before 0437 has no grouping: it still answers.
    const old = { ...store.rows.get(CLIENT_ID)! };
    delete old.requestedKindGroups;
    store.rows.set(CLIENT_ID, old);
    m.httpsRequest.mockReset();
    const cached = await resolveCimdClient(CLIENT_ID, ISSUER, store, {
      lookup: publicDns,
    });
    expect(m.httpsRequest).not.toHaveBeenCalled();
    expect(cached.requestedKindGroups).toBeUndefined();
    expect(cached.requestedPermissions).toEqual([
      "entity.note.read",
      "entity.task.read",
    ]);
  });

  // Rules out: the cap counting kinds (29 kinds in one entry is one entry).
  it("the 48 cap counts entries, not kinds", () => {
    const kinds = Array.from({ length: 60 }, (_, i) => `kind${i}`);
    const v = asked(
      { permission: "entity.read", kinds },
      ...Array.from({ length: 47 }, (_, i) => ({
        permission: `entity.k${i}.update`,
      }))
    );
    expect(v.requestedPermissions).toHaveLength(60 + 47);
    expect(() =>
      asked(
        { permission: "entity.read", kinds: ["note"] },
        ...Array.from({ length: 48 }, (_, i) => ({
          permission: `entity.k${i}.update`,
        }))
      )
    ).toThrow(/at most 48/);
  });

  it("keeps the old shape (no kinds) working beside it", () => {
    const v = asked(
      { permission: "entity.decision.read", scope: "pod" },
      { permission: "entity.read", kinds: ["note"], scope: "pod" }
    );
    expect(v.requestedPodWide).toEqual([
      "entity.decision.read",
      "entity.note.read",
    ]);
  });

  it.each([
    [
      "kinds that is not an array",
      { permission: "entity.read", kinds: "note" },
    ],
    ["an empty kinds list", { permission: "entity.read", kinds: [] }],
    [
      "a kind that is not a slug",
      { permission: "entity.read", kinds: ["No te"] },
    ],
    ["a kind that is not a string", { permission: "entity.read", kinds: [3] }],
    [
      "kinds on a kind-specific permission",
      { permission: "entity.note.read", kinds: ["task"] },
    ],
    ["kinds on another subject", { permission: "playbook.read", kinds: ["x"] }],
    ["kinds on full access", { permission: "*", kinds: ["note"] }],
    [
      "more kinds than one entry may list",
      {
        permission: "entity.read",
        kinds: Array.from({ length: 65 }, (_, i) => `k${i}`),
      },
    ],
  ])("refuses %s", (_label, entry) => {
    expect(() => asked(entry)).toThrow(ClientMetadataError);
  });

  // Rules out: kinds smuggling a write past the pod-wide read rule.
  it("a listed write asked pod-wide is refused, as one permission would be", () => {
    expect(() =>
      asked({ permission: "entity.update", kinds: ["note"], scope: "pod" })
    ).toThrow(/cannot be asked pod-wide/);
  });
});

// ─── `person`: a native app that signs a person in (founder, 2026-11-05) ────
//
// Each refused row names the wrong rule it rules out; the CONTROL rows are
// the same redirects on a document WITHOUT `person`, where the old https-only
// rule must still hold.

describe("CIMD — a document declaring `person` (native sign-in)", () => {
  const LOOPBACK = "http://127.0.0.1/oauth/callback";
  const LOOPBACK_V6 = "http://[::1]/oauth/callback";
  const SCHEME = "com.example.studio:/oauth/callback";
  const person = (overrides: Record<string, unknown> = {}) =>
    doc({
      scope: "person",
      synap_requests: undefined,
      redirect_uris: [LOOPBACK, LOOPBACK_V6, SCHEME, CALLBACK],
      ...overrides,
    });

  it("takes loopback (no port), a reverse-DNS scheme and its own https origin; its scopes are exactly person", () => {
    const v = validateClientMetadataDocument(person(), CLIENT_ID);
    expect(v.redirectUris).toEqual([LOOPBACK, LOOPBACK_V6, SCHEME, CALLBACK]);
    expect(v.scopes).toEqual(["person"]);
    expect(v.requestedPermissions).toEqual([]);
  });

  it("drops the mcp.* scopes it declared beside person: it is a person, nothing else", () => {
    const v = validateClientMetadataDocument(
      person({ scope: "mcp.read person mcp:write" }),
      CLIENT_ID
    );
    expect(v.scopes).toEqual(["person"]);
  });

  const refused: Array<[string, Record<string, unknown>, RegExp]> = [
    [
      "person AND synap_requests (a pod app and a person at once)",
      { synap_requests: [{ permission: "entity.post.read" }] },
      /cannot also declare synap_requests/,
    ],
    [
      "a loopback with a port (the app picks it when it listens)",
      { redirect_uris: ["http://127.0.0.1:8080/oauth/callback"] },
      /https/,
    ],
    [
      "localhost (a name can resolve elsewhere, RFC 8252 §8.3)",
      { redirect_uris: ["http://localhost/oauth/callback"] },
      /https/,
    ],
    [
      "a loopback with a query",
      { redirect_uris: ["http://127.0.0.1/oauth/callback?x=1"] },
      /https/,
    ],
    [
      "a loopback dot-segment",
      { redirect_uris: ["http://127.0.0.1/oauth/../callback"] },
      /https/,
    ],
    [
      "a scheme with no period (not reverse-DNS)",
      { redirect_uris: ["synap:/oauth/callback"] },
      /https/,
    ],
    [
      "a scheme with an authority (scheme://host)",
      { redirect_uris: ["com.example.studio://oauth/callback"] },
      /https/,
    ],
    [
      "plain http to another host",
      { redirect_uris: ["http://10.0.0.5/oauth/callback"] },
      /https/,
    ],
    [
      "an https redirect on another origin (the same-origin rule stands)",
      { redirect_uris: ["https://evil.example/cb"] },
      /same origin/,
    ],
  ];
  it.each(refused)("refuses %s", (_label, overrides, message) => {
    expect(() =>
      validateClientMetadataDocument(person(overrides), CLIENT_ID)
    ).toThrow(message);
  });

  it.each([LOOPBACK, LOOPBACK_V6, SCHEME])(
    "CONTROL — %s on a document WITHOUT person is refused (https only)",
    (uri) => {
      expect(() =>
        validateClientMetadataDocument(doc({ redirect_uris: [uri] }), CLIENT_ID)
      ).toThrow(/https/);
    }
  );
});

describe("synap_requests[].podPlace: a write at the pod place too, nothing else (decision 097415a5)", () => {
  const asked = (...entries: Array<Record<string, unknown>>) =>
    validateClientMetadataDocument(doc({ synap_requests: entries }), CLIENT_ID);

  it("keeps the writes declared at the pod place; they stay requests offered per space too", () => {
    const v = asked(
      { permission: "view.create", podPlace: true },
      { permission: "view.update_content", podPlace: true },
      {
        permission: "entity.create",
        kinds: ["person", "company"],
        podPlace: true,
      },
      { permission: "entity.task.update" },
      { permission: "entity.task.read", podPlace: false }
    );
    expect(v.requestedPodPlace).toEqual([
      "view.create",
      "view.update_content",
      "entity.person.create",
      "entity.company.create",
    ]);
    expect(v.requestedPermissions).toEqual([
      "view.create",
      "view.update_content",
      "entity.person.create",
      "entity.company.create",
      "entity.task.update",
      "entity.task.read",
    ]);
    expect(v.requestedPodWide).toEqual([]);
  });

  it("a document that declares none reads exactly as before", () => {
    const v = validateClientMetadataDocument(doc(), CLIENT_ID);
    expect(v.requestedPodPlace).toEqual([]);
    expect(v.requestedPermissions).toEqual([
      "entity.post.read",
      "entity.post.create",
    ]);
  });

  it.each([
    ["a read", { permission: "entity.person.read", podPlace: true }],
    ["a delete", { permission: "entity.person.delete", podPlace: true }],
    ["a space make", { permission: "workspace.create", podPlace: true }],
    ["a package install", { permission: "package.install", podPlace: true }],
    ["a playbook", { permission: "playbook.create", podPlace: true }],
    ["a gate verb", { permission: "entity.deal.transition", podPlace: true }],
    ["a whole subject", { permission: "view", podPlace: true }],
    ["full access", { permission: "*", podPlace: true }],
    [
      "a pod-wide read",
      { permission: "entity.person.read", scope: "pod", podPlace: true },
    ],
    [
      "a value that is not true or false",
      { permission: "view.create", podPlace: "yes" },
    ],
  ])("refuses %s at the pod place", (_label, entry) => {
    expect(() => asked(entry)).toThrow(ClientMetadataError);
  });
});
