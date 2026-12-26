/**
 * A capability asked by name on a pod with no Control Plane: Synap's public
 * catalog, the one the sync reads, answers. It used to give up without asking,
 * so a template that needs a capability kept out of the default list lost it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  official: null as null | { enabled: boolean },
  ownerAsked: 0,
  unreadable: false,
}));
vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  readMarketplaceSources: async () => {
    if (h.unreadable) throw new Error("no settings");
    return {
      sources: [],
      official: h.official,
      status: {},
      tombstones: {},
      officialSignature: null,
    };
  },
  podCpAuthHeaders: async () => {
    h.ownerAsked++;
    return null;
  },
}));
vi.mock("./catalog-cache-query.js", () => ({
  queryCatalogCache: async () => [],
  officialCatalogCondition: vi.fn(),
}));

import { DEFAULT_CATALOG_SOURCE } from "@synap/jobs/workers/cp-catalog-sync.js";
import { loadCapabilityTemplate } from "./create-from-definition.js";
import { fetchCPCapabilityTemplate } from "./cp-template-client.js";

const KEY = "unipile-linkedin";
const CAP = { key: KEY, name: "LinkedIn", tools: [] };
const before = {
  CONTROL_PLANE_URL: process.env.CONTROL_PLANE_URL,
  CP_URL: process.env.CP_URL,
  SYNAP_CATALOG_SOURCE: process.env.SYNAP_CATALOG_SOURCE,
};
let asked: string[] = [];

beforeEach(() => {
  for (const name of Object.keys(before)) delete process.env[name];
  h.official = null;
  h.unreadable = false;
  h.ownerAsked = 0;
  asked = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string | URL | Request) => {
      asked.push(String(url));
      // Kept out of the default list, served by name.
      return String(url).endsWith(`/capabilities/${KEY}`)
        ? new Response(JSON.stringify({ ...CAP, definition: CAP }))
        : new Response(JSON.stringify({ capabilities: [] }));
    })
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  for (const [name, value] of Object.entries(before))
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
});
const from = (base: string) => [
  `${base}/api/marketplace/capabilities`,
  `${base}/api/marketplace/capabilities/${KEY}`,
];

describe("a capability asked by name", () => {
  it("no address set: Synap's public catalog gives it, and no owner's door is tried", async () => {
    expect(await fetchCPCapabilityTemplate(KEY)).toEqual(CAP);
    expect(asked).toEqual(from(DEFAULT_CATALOG_SOURCE));
    expect(h.ownerAsked).toBe(0);
  });

  it("an address set: that one alone is asked", async () => {
    process.env.CONTROL_PLANE_URL = "https://cp.example.test";
    expect(await fetchCPCapabilityTemplate(KEY)).toEqual(CAP);
    expect(asked).toEqual(from("https://cp.example.test"));
    expect(h.ownerAsked).toBe(1);
  });

  it.each([
    [
      "by the environment",
      () => void (process.env.SYNAP_CATALOG_SOURCE = "off"),
    ],
    ["by a pod admin", () => void (h.official = { enabled: false })],
    ["or not, nobody can read it", () => void (h.unreadable = true)],
  ])(
    "the catalog switched off %s: nothing is fetched, and it is said",
    async (_how, off) => {
      off();
      expect(await fetchCPCapabilityTemplate(KEY)).toBeNull();
      await expect(loadCapabilityTemplate(KEY)).rejects.toThrow(
        /did not give the capability "unipile-linkedin"/
      );
      expect(asked).toEqual([]);
    }
  );
});
