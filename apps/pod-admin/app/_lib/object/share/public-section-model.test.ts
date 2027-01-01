/**
 * The public link's ONE state (`publicSectionView`), and the policy
 * edit its Allow button sends (`allowPublicDocumentCopies`).
 *
 * The discriminating rows: a live copy under a policy that now DENIES is
 * still `live` (stays readable, `canUpdate: false`), so a rule that checks
 * the policy before the publication reads it as "off" and hides Stop
 * sharing; a failed document read is `unread`, never `notAllowed` (a
 * failure is not a refusal); a refused answer shows a link only when one is
 * still out, to be stopped, and says why it is refused.
 */
import { describe, expect, it } from "vitest";
import { catalogProblems } from "@synap-core/types/i18n";
import { en, fr } from "../../public-copy/copy";
import {
  allowPublicDocumentCopies,
  offersPublicCopy,
  publicSectionView,
  type PublicSectionInput,
} from "./public-section-model";

const base: PublicSectionInput = {
  document: { state: "read", canShare: true, canEdit: true, type: "markdown" },
  status: {
    state: "read",
    data: {
      availability: "allowed",
      workspaceId: "w1",
      canAllowInSpace: false,
      publicPagesOn: true,
      publication: null,
    },
  },
  linkRead: { state: "read", link: null, noAddress: false },
  heldLink: null,
  noAddress: false,
};
const withStatus = (
  data: Partial<
    Extract<PublicSectionInput["status"], { state: "read" }>["data"]
  >
): PublicSectionInput => ({
  ...base,
  status: {
    state: "read",
    data: {
      ...(
        base.status as Extract<PublicSectionInput["status"], { state: "read" }>
      ).data,
      ...data,
    },
  },
});
const LIVE = {
  live: true,
  publishedAt: "2026-12-14T10:00:00Z",
  hasToken: true,
};

describe("a web page, opened as itself", () => {
  const webPage = (canShare: boolean, type = "html") =>
    publicSectionView({
      ...base,
      webPage: true,
      document: { state: "read", canShare, canEdit: canShare, type },
    }).kind;

  it("is offered; who may is the pod's answer, not `canShare`", () => {
    expect(webPage(true)).toBe("off");
    // `canShare` is also false where the space's policy says no, and that
    // state has its own words and next step.
    expect(webPage(false)).toBe("off");
  });

  it("as the body of something else it is still not", () => {
    expect(
      publicSectionView({
        ...base,
        document: {
          state: "read",
          canShare: true,
          canEdit: true,
          type: "html",
        },
      }).kind
    ).toBe("notText");
  });
});

describe("publicSectionView", () => {
  it("the document read decides first: loading, failed (never a refusal), no right, not text", () => {
    expect(
      publicSectionView({ ...base, document: { state: "loading" } })
    ).toEqual({
      kind: "checking",
    });
    expect(
      publicSectionView({ ...base, document: { state: "failed" } })
    ).toEqual({
      kind: "unread",
    });
    expect(
      publicSectionView({
        ...base,
        document: {
          state: "read",
          canShare: false,
          canEdit: false,
          type: "markdown",
        },
      })
    ).toEqual({ kind: "notAllowed" });
    expect(
      publicSectionView({
        ...base,
        document: {
          state: "read",
          canShare: true,
          canEdit: true,
          type: "html",
        },
      })
    ).toEqual({ kind: "notText" });
    // Nobody can: never blamed on the right of who looks.
    expect(
      publicSectionView({
        ...base,
        document: {
          state: "read",
          canShare: false,
          canEdit: false,
          type: "html",
        },
      })
    ).toEqual({ kind: "notText" });
  });

  it("the status: not asked yet, asking, failed", () => {
    expect(publicSectionView({ ...base, status: { state: "idle" } }).kind).toBe(
      "checking"
    );
    expect(
      publicSectionView({ ...base, status: { state: "loading" } }).kind
    ).toBe("checking");
    expect(
      publicSectionView({ ...base, status: { state: "failed" } }).kind
    ).toBe("unread");
  });

  it("allowed and nothing live: off (Publish)", () => {
    expect(publicSectionView(base)).toEqual({ kind: "off", canTurnOff: false });
    // A drafted (unpublished) row is not live either.
    expect(
      publicSectionView(withStatus({ publication: { ...LIVE, live: false } }))
    ).toEqual({ kind: "off", canTurnOff: false });
  });

  it("a live copy under a policy that now denies: still live, can't be updated", () => {
    const view = publicSectionView(
      withStatus({ availability: "policy_denies", publication: LIVE })
    );
    expect(view).toMatchObject({ kind: "live", canUpdate: false });
  });

  it("policy denies, nothing live: who may allow", () => {
    expect(
      publicSectionView(
        withStatus({ availability: "policy_denies", canAllowInSpace: true })
      )
    ).toEqual({ kind: "policyOff", canAllow: true, askWho: null });
  });

  it("somebody who may edit it is never told they may not: the pod is asked, and its reason is the one shown", () => {
    const document = {
      state: "read" as const,
      canShare: false,
      canEdit: true,
      type: "markdown",
    };
    expect(offersPublicCopy(document)).toBe(true);
    expect(
      publicSectionView({
        ...withStatus({ availability: "refused", refusal: "session_report" }),
        document,
      })
    ).toEqual({ kind: "refused", reason: "session_report" });
    expect(
      publicSectionView({
        ...withStatus({ availability: "policy_denies" }),
        document,
      }).kind
    ).toBe("policyOff");
  });

  it("refused with its link still out: shown with why, to be stopped, never updated", () => {
    expect(
      publicSectionView(
        withStatus({
          availability: "refused",
          refusal: "item_in_trash",
          publication: LIVE,
        })
      )
    ).toMatchObject({
      kind: "live",
      refusal: "item_in_trash",
      canUpdate: false,
      canAllow: false,
    });
    expect(publicSectionView(withStatus({ publication: LIVE }))).toMatchObject({
      kind: "live",
      refusal: null,
    });
  });

  it("refused: it says why", () => {
    for (const reason of [
      "not_found",
      "no_owner",
      "pod_wide",
      "session_report",
      "not_allowed",
    ] as const) {
      expect(
        publicSectionView(
          withStatus({ availability: "refused", refusal: reason })
        )
      ).toEqual({ kind: "refused", reason });
    }
    // A pod that does not say why: the plain "not from here".
    expect(publicSectionView(withStatus({ availability: "refused" }))).toEqual({
      kind: "refused",
      reason: "not_allowed",
    });
  });

  it("live: the held link, the day, public pages off", () => {
    const view = publicSectionView({
      ...withStatus({ publication: LIVE, publicPagesOn: false }),
      heldLink: "https://admin.x/d/t",
    });
    expect(view).toMatchObject({
      kind: "live",
      link: "https://admin.x/d/t",
      canUpdate: true,
      pagesOff: true,
    });
    // The pod did not keep this one: it is here only this once.
    expect(view).toMatchObject({ once: true, linkState: "read" });
    expect((view as { publishedAt: Date }).publishedAt).toBeInstanceOf(Date);
  });
});

describe("the live link, as the pod gives it back", () => {
  const live = (over: Partial<PublicSectionInput>) =>
    publicSectionView({ ...withStatus({ publication: LIVE }), ...over });

  it("the pod's own comes first, and is not a last chance", () => {
    expect(
      live({
        linkRead: { state: "read", link: "kept", noAddress: false },
        heldLink: "handed",
      })
    ).toMatchObject({ link: "kept", once: false });
  });

  it("not read yet, or not readable, is never 'not kept'", () => {
    expect(live({ linkRead: { state: "loading" } })).toMatchObject({
      link: null,
      linkState: "loading",
      once: false,
    });
    expect(live({ linkRead: { state: "failed" } })).toMatchObject({
      link: null,
      linkState: "failed",
    });
    // One just handed out is there whatever the read says.
    expect(
      live({ linkRead: { state: "failed" }, heldLink: "handed" })
    ).toMatchObject({ link: "handed", linkState: "read", once: false });
  });

  it("an older pod says nothing of an older version: not marked", () => {
    expect(live({})).toMatchObject({ behind: false });
    expect(
      publicSectionView(withStatus({ publication: { ...LIVE, behind: true } }))
    ).toMatchObject({ behind: true });
  });

  it("how its text stands is the pod's answer; one that does not say is not guessed", () => {
    expect(live({})).toMatchObject({ text: null });
    expect(
      publicSectionView(
        withStatus({ publication: { ...LIVE, text: "unread" } })
      )
    ).toMatchObject({ text: "unread" });
  });
});

describe("allowPublicDocumentCopies", () => {
  const cell = (read: "direct" | "denied", fields: string[] = []) => ({
    guest: { read: "direct" as const, create: "proposal" as const },
    link: { read: "direct" as const, create: "proposal" as const },
    public: { read, create: "denied" as const, fields },
  });

  it("opens the document cell, adds the title once, sends every other cell back as read", () => {
    const policy = {
      entity: cell("direct", ["price"]),
      document: cell("denied", ["summary"]),
      view: cell("denied"),
      project: cell("denied"),
    };
    const out = allowPublicDocumentCopies(policy);
    expect(out.version).toBe(1);
    expect(out.kinds.document.public).toEqual({
      read: "direct",
      create: "denied",
      fields: ["title", "summary"],
    });
    expect(out.kinds.entity).toBe(policy.entity);
    expect(out.kinds.view).toBe(policy.view);
    expect(out.kinds.document.guest).toBe(policy.document.guest);
    const again = allowPublicDocumentCopies(out.kinds);
    expect(again.kinds.document.public.fields).toEqual(["title", "summary"]);
  });
});

describe("the public copy page's words", () => {
  it("every English key has its French, with the same arguments", () => {
    expect(catalogProblems({ en, fr })).toEqual([]);
  });
});
