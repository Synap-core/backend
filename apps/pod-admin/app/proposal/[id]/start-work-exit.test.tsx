/**
 * THE DOOR TO START WORK (plan 1fb5ec9a §3.3, D6 "both, the match first"):
 * once a request applied, the request page draws the pod's MAIN offer as one
 * exit to the desktop app, where work is done ("Start: <process>", else
 * "Start a job about it"); nothing while it waits or when nothing can start;
 * a failed read says so, with Try again.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { stripComments } from "../../../../../scripts/strip-comments.mjs";

const h = vi.hoisted(() => ({
  offers: {} as {
    data?: unknown;
    error?: unknown;
    isLoading?: boolean;
  },
  calls: [] as Array<{ input: unknown; enabled: unknown }>,
}));

vi.mock("../../../lib/trpc", () => ({
  trpc: {
    proposals: {
      offers: {
        useQuery: (input: unknown, opts: { enabled?: boolean }) => {
          h.calls.push({ input, enabled: opts?.enabled });
          // A disabled query holds no data and is not loading.
          if (opts?.enabled === false) {
            return { data: undefined, isLoading: false, error: null };
          }
          return {
            data: undefined,
            isLoading: false,
            error: null,
            refetch() {},
            ...h.offers,
          };
        },
      },
    },
  },
}));

import { StartWorkExit, startWorkView } from "./StartWorkExit";

const PLAYBOOK = "11111111-1111-4111-8111-111111111111";
const ENTITY = "22222222-2222-4222-8222-222222222222";
const SUBJECT = {
  kind: "entity",
  id: ENTITY,
  profileSlug: "decision",
  name: "Ship",
};
const PROCESS = {
  kind: "process" as const,
  playbookId: PLAYBOOK,
  name: "Act on a decision",
  reason: "Built for decisions",
  subject: SUBJECT,
};
const BLANK = { kind: "blank" as const, subject: SUBJECT };

const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();

function draw(status: string, offers: typeof h.offers) {
  h.offers = offers;
  h.calls = [];
  return renderToStaticMarkup(
    <StartWorkExit proposalId="p-1" status={status} />
  );
}

describe("startWorkView — the main offer as one exit", () => {
  it("a matching process first: Start: <process>, opened in the app", () => {
    const view = startWorkView({ status: "ok", offers: [PROCESS, BLANK] });
    expect(view).toMatchObject({
      kind: "exit",
      label: "Start: Act on a decision",
    });
    expect(view.kind === "exit" && view.exit.href).toBe(
      `synap://open/playbook/${PLAYBOOK}`
    );
  });

  it("no process fits: a job about the thing it landed on", () => {
    const view = startWorkView({ status: "ok", offers: [BLANK] });
    expect(view).toMatchObject({ kind: "exit", label: "Start a job about it" });
    expect(view.kind === "exit" && view.exit.href).toBe(
      `synap://open/entity/${ENTITY}`
    );
  });

  it("nothing to start, or a failed read, are not an exit", () => {
    expect(startWorkView({ status: "none" })).toEqual({ kind: "none" });
    expect(startWorkView({ status: "ok", offers: [] })).toEqual({
      kind: "none",
    });
    expect(startWorkView({ status: "failed" })).toEqual({ kind: "failed" });
  });
});

describe("StartWorkExit — on the request page", () => {
  it("an applied request with offers draws the main one", () => {
    const html = draw("approved", {
      data: { status: "ok", offers: [PROCESS, BLANK] },
    });
    expect(html).toContain('data-start-work="exit"');
    expect(text(html)).toContain("Start: Act on a decision");
    expect(html).toContain(`synap://open/playbook/${PLAYBOOK}`);
    // One exit: the blank job is not a second door.
    expect(text(html)).not.toContain("Start a job about it");
    expect(h.calls[0]).toEqual({
      input: { proposalId: "p-1" },
      enabled: true,
    });
  });

  it("nothing when nothing can start", () => {
    expect(
      draw("approved", { data: { status: "none", reason: "nothing_landed" } })
    ).toBe("");
  });

  it("a pending or rejected request does not even ask", () => {
    for (const status of ["pending", "rejected"]) {
      expect(draw(status, { data: { status: "ok", offers: [BLANK] } })).toBe(
        ""
      );
      expect(h.calls[0]?.enabled).toBe(false);
    }
  });

  it("a failed read says so, with Try again", () => {
    for (const offers of [
      { error: { message: "boom", data: { code: "INTERNAL_SERVER_ERROR" } } },
      { data: { status: "failed", error: "matcher down" } },
    ]) {
      const html = draw("approved", offers);
      expect(html).toContain('data-start-work="failed"');
      expect(text(html)).toContain(
        "What you can start from this couldn’t be read."
      );
      expect(text(html)).toContain("Try again");
    }
  });
});

describe("the request page mounts it", () => {
  it("the review card draws the exit, once", () => {
    const src = stripComments(
      readFileSync(
        fileURLToPath(new URL("./ProposalReviewCard.tsx", import.meta.url)),
        "utf8"
      ),
      "ts"
    );
    expect(src.match(/<StartWorkExit\b/g)).toHaveLength(1);
    expect(src).toContain(
      "<StartWorkExit proposalId={p.id} status={p.status} />"
    );
  });
});
