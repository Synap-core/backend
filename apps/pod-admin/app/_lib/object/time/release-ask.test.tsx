/**
 * An agent's ask to release a version, drawn on the document (versions plan
 * b24e4f1a): ONE line, the question first ("Release this version?"), then
 * which version (the draft saved when) and the label the agent suggests;
 * nothing invented when the ask carries no date or label. The decision bar's
 * verbs are the ask's own ("Release" / "Not now"). In English and in French,
 * where a release is a "version validée" and releasing is "Valider".
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createT } from "@synap-core/types/i18n";
import { formatRelative } from "@synap-core/types/value-format";
import { TIME_CATALOGS, en, fr } from "./copy";
import { ReleaseAskLine, isReleaseAsk, releaseAskVerbs } from "./release-ask";

const NOW = Date.UTC(2026, 11, 19, 12, 0);
const ASK = {
  versionId: "00000000-0000-4000-8000-0000000000e1",
  savedAt: new Date(NOW - 2 * 3_600_000).toISOString(),
  label: "Pricing agreed",
};

function draw(
  locale: "en" | "fr",
  release: Parameters<typeof ReleaseAskLine>[0]["release"] = ASK
) {
  return renderToStaticMarkup(
    <ReleaseAskLine
      release={release}
      t={createT(locale, TIME_CATALOGS)}
      locale={locale}
      now={NOW}
    />
  );
}

describe("the release ask on the document", () => {
  it("is one line: the question, the draft it releases, the label", () => {
    const html = draw("en");
    expect(html).toContain(`data-release-ask="${ASK.versionId}"`);
    expect(html.match(/<p\b/g)).toHaveLength(1);
    expect(html).toContain("Release this version?");
    expect(html).toContain(
      `Draft saved ${formatRelative(ASK.savedAt, NOW, { locale: "en" })}`
    );
    expect(html).toContain("Label: Pricing agreed");
    // The question comes first.
    expect(html.indexOf("Release this version?")).toBeLessThan(
      html.indexOf("Draft saved")
    );
  });

  it("says nothing it was not given: no date, no label", () => {
    const html = draw("en", { ...ASK, savedAt: null, label: null });
    expect(html).toContain("Release this version?");
    expect(html).not.toContain("Draft saved");
    expect(html).not.toContain("Label:");
  });

  it("names the bar's verbs for the ask: Release, Not now", () => {
    expect(releaseAskVerbs(createT("en", TIME_CATALOGS))).toEqual({
      approve: "Release",
      reject: "Not now",
      blocked: null,
    });
  });

  it("an editor who may not release is told so, in both languages; unread or allowed says nothing", () => {
    const en_ = createT("en", TIME_CATALOGS);
    const fr_ = createT("fr", TIME_CATALOGS);
    expect(releaseAskVerbs(en_, false).blocked).toBe(
      en["release.ask.blocked"]
    );
    expect(releaseAskVerbs(fr_, false).blocked).toBe(
      fr["release.ask.blocked"]
    );
    expect(fr["release.ask.blocked"]).not.toBe(en["release.ask.blocked"]);
    expect(releaseAskVerbs(en_, true).blocked).toBeNull();
    expect(releaseAskVerbs(en_, null).blocked).toBeNull();
  });

  it("is told apart from other requests, so only it loses 'Always approve'", () => {
    const ask = { targetType: "document", proposalType: "release" };
    expect(isReleaseAsk(ask)).toBe(true);
    expect(isReleaseAsk({ ...ask, proposalType: "update" })).toBe(false);
    expect(isReleaseAsk({ targetType: 3, proposalType: undefined })).toBe(false);
  });

  it("speaks French: valider, version validée", () => {
    const html = draw("fr");
    expect(html).toContain(fr["release.ask"]);
    expect(html).toContain("Valider cette version");
    expect(html).toContain(
      `Brouillon enregistré ${formatRelative(ASK.savedAt, NOW, { locale: "fr" })}`
    );
    expect(html).toContain("Pricing agreed");
    expect(html).not.toContain(en["release.ask"]);
    expect(releaseAskVerbs(createT("fr", TIME_CATALOGS))).toEqual({
      approve: "Valider",
      reject: "Pas maintenant",
      blocked: null,
    });
  });
});
