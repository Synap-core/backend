/**
 * Template bodies kept in the process (`admittedBodies`), through the real
 * `resolveWorkspaceTemplate`. Stubbed: the catalog row, the request, the
 * bundle and the VERDICT of the signature rule (its own rules are in
 * `official-catalog-trust.test.ts`); what is tested is that it is asked, on
 * every read, about the body that is about to be used.
 *
 * Rows rule out: a request for each read, a failure or a refused body kept, a
 * body used after the policy stopped admitting it, one version served for
 * another, a retired template answered from memory, one reader changing what
 * the next one gets, and a store with no end.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { databaseMock } from "@synap/database/testing";

const h = vi.hoisted(() => ({
  row: null as null | Record<string, unknown>,
  admitted: true,
  asked: [] as Array<{ slug: string; version: string; definition: unknown }>,
}));

vi.mock("@synap/database", (importOriginal) =>
  databaseMock(importOriginal, {
    db: {
      select: () => ({
        from: () => ({
          where: () => ({ limit: async () => (h.row ? [h.row] : []) }),
        }),
      }),
    },
    and: (...a: unknown[]) => a,
    eq: (...a: unknown[]) => a,
  })
);
vi.mock("@synap/database/schema", () => ({
  cpCatalogCache: {
    kind: "kind",
    slug: "slug",
    source: "source",
    version: "version",
    definition: "definition",
  },
}));
vi.mock("@synap-core/workspace-templates", () => ({
  getWorkspaceTemplate: () => undefined,
  toWorkspaceDefinition: vi.fn(),
  toPackageDefinition: vi.fn(),
}));
vi.mock("./official-catalog-trust.js", () => ({
  admitOfficialDefinition: async (input: (typeof h.asked)[number]) => {
    h.asked.push(input);
    return { admitted: h.admitted };
  },
}));

import { resolveWorkspaceTemplate } from "./resolve-workspace-template.js";

const request = vi.fn();
/** A slug no other test used: the store lives as long as the module. */
let n = 0;
let slug = "";
const publish = (version: string | null, over = {}) => {
  h.row = {
    source: "https://cp.example",
    version,
    definition: null,
    name: "",
    tags: null,
    retiredAt: null,
    ...over,
  };
};
const served = (name: string) => ({
  ok: true,
  json: async () => ({
    package: { definition: { workspaceName: name, profiles: [{ slug: "a" }] } },
  }),
});
const nameOf = async () =>
  (await resolveWorkspaceTemplate(slug))?.packageDefinition.workspaceName;

beforeEach(() => {
  slug = `t-${n++}`;
  h.admitted = true;
  h.asked = [];
  request.mockReset().mockResolvedValue(served("One"));
  vi.stubGlobal("fetch", request);
  publish("h-1");
});

describe("a body fetched and admitted", () => {
  it("is not fetched again, and the signature rule is asked each time about it", async () => {
    expect(await nameOf()).toBe("One");
    expect(await nameOf()).toBe("One");
    expect(request).toHaveBeenCalledTimes(1);
    expect(h.asked).toHaveLength(2);
    expect(h.asked[1]).toMatchObject({
      slug,
      version: "h-1",
      definition: { workspaceName: "One" },
    });
  });

  it("is each reader's own copy", async () => {
    const [first, beside] = await Promise.all([
      resolveWorkspaceTemplate(slug),
      resolveWorkspaceTemplate(slug),
    ]);
    first!.packageDefinition.profiles.push({ slug: "added" } as never);
    expect(beside!.packageDefinition.profiles).toHaveLength(1);
    const later = await resolveWorkspaceTemplate(slug);
    expect(later!.packageDefinition.profiles).toHaveLength(1);
  });

  it("asked for at the same time is one request", async () => {
    await Promise.all([nameOf(), nameOf(), nameOf()]);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("is not used once the policy refuses it, and is fetched anew after", async () => {
    await nameOf();
    h.admitted = false;
    expect(await resolveWorkspaceTemplate(slug)).toBeNull();
    h.admitted = true;
    expect(await nameOf()).toBe("One");
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("is not used for another version, nor another source", async () => {
    await nameOf();
    request.mockResolvedValue(served("Two"));
    publish("h-2");
    expect(await nameOf()).toBe("Two");
    publish("h-2", { source: "https://other.example" });
    await nameOf();
    expect(request).toHaveBeenCalledTimes(3);
  });

  it("is not used once the row says the template is retired", async () => {
    await nameOf();
    publish("h-1", { retiredAt: new Date() });
    expect(await resolveWorkspaceTemplate(slug)).toBeNull();
  });
});

describe("never kept", () => {
  it("a failed request", async () => {
    request.mockResolvedValueOnce({ ok: false });
    request.mockRejectedValueOnce(new Error("down"));
    expect(await resolveWorkspaceTemplate(slug)).toBeNull();
    expect(await resolveWorkspaceTemplate(slug)).toBeNull();
    expect(await nameOf()).toBe("One");
  });

  it("a refused body", async () => {
    h.admitted = false;
    await resolveWorkspaceTemplate(slug);
    await resolveWorkspaceTemplate(slug);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it.each([[null], ["1.2.0"]])(
    "a body whose version (%s) is not a content hash",
    async (version) => {
      publish(version);
      await nameOf();
      await nameOf();
      expect(request).toHaveBeenCalledTimes(2);
    }
  );

  it("more than the store holds: the least recently used leaves", async () => {
    const first = slug;
    await nameOf();
    for (let i = 0; i < 64; i++) {
      slug = `t-${n++}`;
      await nameOf();
    }
    const last = slug;
    request.mockClear();
    slug = last;
    await nameOf();
    expect(request).not.toHaveBeenCalled();
    slug = first;
    await nameOf();
    expect(request).toHaveBeenCalledTimes(1);
  });
});
