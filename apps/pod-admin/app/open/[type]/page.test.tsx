/**
 * `/open/<id>` resolves a bare id ON THE SERVER and redirects before any page
 * is sent (#11, waterfall of 11 Dec 2026: asked from the browser, the object's
 * own reads started 1.1 s after the answer came back). The pod caller and
 * Next's redirect are mocked: what is asserted is where the request goes, and
 * that an outcome the client page must say (nothing here, a failed lookup)
 * is still rendered, with the server's answer handed over.
 */
import { describe, expect, it, vi, beforeEach } from "vitest";

const { Redirect, pod } = vi.hoisted(() => {
  class Redirect extends Error {
    constructor(public href: string) {
      super(`NEXT_REDIRECT ${href}`);
    }
  }
  return {
    Redirect,
    pod: {
      calls: [] as Array<{ procedure: string; input: unknown }>,
      answer: null as unknown,
    },
  };
});

vi.mock("next/headers", () => ({
  headers: async () => new Headers({ host: "pod.example.test" }),
}));
vi.mock("next/navigation", () => ({
  redirect: (href: string) => {
    throw new Redirect(href);
  },
  useRouter: () => ({ push() {}, refresh() {}, replace() {} }),
}));
vi.mock("../../../lib/pod-trpc", () => ({
  callPodQuery: async (procedure: string, input: unknown) => {
    pod.calls.push({ procedure, input });
    return pod.answer;
  },
}));

import OpenBareIdPage from "./page";

const ID = "8316bdc5-9b4a-4fa8-a1be-fccacc1a6c1f";

async function landing(
  id: string,
  query: Record<string, string> = {}
): Promise<string> {
  try {
    await OpenBareIdPage({
      params: Promise.resolve({ type: id }),
      searchParams: Promise.resolve(query),
    });
  } catch (err) {
    if (err instanceof Redirect) return err.href;
    throw err;
  }
  return "(rendered)";
}

beforeEach(() => {
  pod.calls.length = 0;
  pod.answer = null;
});

describe("/open/<id> resolves on the server", () => {
  it("an openable object redirects to its page before any page is sent", async () => {
    pod.answer = {
      ok: true,
      data: {
        type: "view",
        id: ID,
        displayName: "Dashboard",
        workspaceId: null,
        updatedAt: null,
        openable: true,
      },
    };
    expect(await landing(ID)).toBe(`/open/view/${ID}`);
    expect(pod.calls).toEqual([
      { procedure: "diagnose.resolveOpen", input: { id: ID } },
    ]);
  });

  it("keeps the tab the link names (a goal's Progress), and only a tab", async () => {
    pod.answer = {
      ok: true,
      data: {
        type: "track",
        id: ID,
        displayName: "Landing page",
        workspaceId: null,
        updatedAt: null,
        openable: true,
      },
    };
    expect(await landing(ID, { tab: "progress" })).toBe(
      `/open/track/${ID}?tab=progress`
    );
    expect(await landing(ID, { tab: "x&y=1" })).toBe(`/open/track/${ID}`);
  });

  it("nothing openable, or a failed lookup, is the client page's to say", async () => {
    pod.answer = {
      ok: true,
      data: {
        type: "unknown",
        id: ID,
        displayName: null,
        workspaceId: null,
        updatedAt: null,
        openable: false,
      },
    };
    expect(await landing(ID)).toBe("(rendered)");
    pod.answer = { ok: false, status: 500, message: "down" };
    expect(await landing(ID)).toBe("(rendered)");
  });

  it("an id that is not a uuid asks the pod nothing", async () => {
    expect(await landing("not-an-id")).toBe("(rendered)");
    expect(pod.calls).toEqual([]);
  });
});
