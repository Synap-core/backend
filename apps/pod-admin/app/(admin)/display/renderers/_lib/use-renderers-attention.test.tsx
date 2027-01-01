/**
 * The Renderers source of the Needs attention strip, as the hook maps the
 * two queries: a failed status or updates read becomes its own "Not
 * checked" item (never nothing), a 403 on updates is omitted, a held newer
 * version is a "Held" item opening the Renderers tab.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Q = {
  isLoading?: boolean;
  isError?: boolean;
  error?: unknown;
  data?: unknown;
};
const reads: { status: Q; updates: Q } = { status: {}, updates: {} };

vi.mock("../../../../../lib/trpc", () => ({
  trpc: {
    renderers: {
      status: { useQuery: () => reads.status },
      updates: { useQuery: () => reads.updates },
    },
  },
}));

import type { AttentionItem } from "../../_lib/attention";
import { en } from "./copy";
import { SYNAP_RENDERERS_SLUG } from "./renderers-model";
import { useRenderersAttention } from "./use-renderers-attention";

function items(enabled = true): AttentionItem[] {
  let out: AttentionItem[] = [];
  function Probe() {
    out = useRenderersAttention(enabled);
    return null;
  }
  renderToStaticMarkup(<Probe />);
  return out;
}

const okStatus: Q = {
  data: {
    bundle: {
      slug: SYNAP_RENDERERS_SLUG,
      version: "h-111111111111",
      setSha256: "a".repeat(64),
      reactVersion: "19.1.0",
    },
    defaults: {},
    installed: [],
  },
};
const okUpdates = (over: Record<string, unknown> = {}): Q => ({
  data: {
    slug: SYNAP_RENDERERS_SLUG,
    latestVersion: "h-222222222222",
    refusal: null,
    hold: null,
    pausedAt: null,
    waitReason: null,
    ...over,
  },
});

describe("useRenderersAttention", () => {
  beforeEach(() => {
    reads.status = okStatus;
    reads.updates = okUpdates();
  });

  it("has nothing when both reads answer and nothing waits on a person", () => {
    expect(items()).toEqual([]);
  });

  it("turns a failed status read into a Not checked item", () => {
    reads.status = { isError: true };
    expect(items()).toEqual([
      {
        key: "renderers.status",
        tab: "renderers",
        tone: "unknown",
        text: en["renderers.read.failed"],
        mark: en["attention.unchecked"],
      },
    ]);
  });

  it("turns a failed updates read into a Not checked item, and omits a 403", () => {
    reads.updates = { isError: true, error: { data: { code: "INTERNAL" } } };
    expect(items().map((i) => [i.key, i.tone, i.text])).toEqual([
      ["renderers.updates", "unknown", en["renderers.updates.failed"]],
    ]);
    reads.updates = { isError: true, error: { data: { code: "FORBIDDEN" } } };
    expect(items()).toEqual([]);
  });

  it("says nothing where it is off (a member)", () => {
    reads.status = { isError: true };
    expect(items(false)).toEqual([]);
  });

  it("says nothing while a read loads", () => {
    reads.status = { isLoading: true };
    expect(items()).toEqual([]);
  });

  it("raises a held newer version, in the tab's words", () => {
    reads.updates = okUpdates({
      hold: {
        version: "h-222222222222",
        reason: "kit",
        detail: "",
        at: "2026-11-23T11:00:00.000Z",
      },
    });
    expect(items()).toEqual([
      {
        key: "renderers.held",
        tab: "renderers",
        tone: "stale",
        text: en["attention.held"],
        mark: en["attention.held.mark"],
      },
    ]);
  });
});
