/**
 * The consent for a French reader: its catalogs agree, the Synap-app
 * consent and its notices hold none of the English source, and the words the
 * access model builds (where it reaches, what it decides) are French too.
 */
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { Card } from "@heroui/react";
import {
  catalogProblems,
  setAmbientCatalogLocale,
} from "@synap-core/types/i18n";
import { OAUTH_SCOPE_LABELS } from "@synap-core/types/vocabulary";

vi.mock("../../../lib/trpc", () => ({
  trpc: { users: { me: { useQuery: () => ({ data: undefined }) } } },
}));

import { ReaderLocaleScope } from "../../../lib/i18n/locale-provider";
import {
  FirstPartyConsent,
  PodApprovedNotice,
  PodCredentialNotice,
  ReconfirmingNotice,
} from "./ConsentForm";
import {
  decideLine,
  groupByObject,
  invalidRequestHint,
  levelControlLabel,
  placeReachNote,
  podWideNote,
} from "./consent-model";
import { en, fr, scopeWords } from "./copy";

afterEach(() => setAmbientCatalogLocale("en"));

const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");

const base = {
  name: "Synap Desktop",
  redirectHost: "127.0.0.1:53111",
  busy: false,
  step: { kind: "idle" } as const,
  onDecide: () => {},
};

const inFrench = (...els: ReactElement[]) =>
  text(
    renderToStaticMarkup(
      <ReaderLocaleScope readerLocale="fr">
        <Card>{els}</Card>
      </ReaderLocaleScope>
    )
  );

/** English source strings (no placeholder) that French does not share. */
const englishOnly = () =>
  Object.entries(en)
    .filter(
      ([key, value]) =>
        value.length >= 8 &&
        !value.includes("{") &&
        fr[key as keyof typeof fr] !== value
    )
    .map(([, value]) => value);

describe("consent catalogs", () => {
  it("translate every English key, with the same arguments", () => {
    expect(catalogProblems({ en, fr })).toEqual([]);
  });

  it("the English scope words are the shared vocabulary's", () => {
    expect(en["scope.mcp.read"]).toBe(OAUTH_SCOPE_LABELS["mcp.read"]);
    expect(en["scope.mcp.write"]).toBe(OAUTH_SCOPE_LABELS["mcp.write"]);
  });

  it("never says pod in French", () => {
    expect(Object.values(fr).join("\n")).not.toMatch(/\bpods?\b/i);
  });
});

describe("the consent in French", () => {
  it("a Synap app's sign-in and its notices hold no English source", () => {
    const out = inFrench(
      <FirstPartyConsent {...base} onComputer reconfirm={false} />,
      <FirstPartyConsent {...base} onComputer={false} reconfirm />,
      <ReconfirmingNotice />,
      <PodCredentialNotice name="Synap Desktop" onContinue={() => {}} />,
      <PodApprovedNotice name="Menteo" />
    );
    expect(out).toContain("Synap Desktop agira comme vous.");
    expect(out).toContain("Cet ordinateur");
    expect(out).toContain(fr["act.confirm"]);
    for (const word of englishOnly()) expect(out).not.toContain(word);
    expect(out).not.toMatch(/\b(Allow|Decline|Cancel|Sign in|act as you)\b/);
  });

  it("the access model's own sentences are French", () => {
    setAmbientCatalogLocale("fr");
    const rows = groupByObject(
      [
        { permission: "proposal.approve", workspaces: [] },
        { permission: "proposal.read", workspaces: [] },
        { permission: "*", workspaces: [] },
      ],
      "person"
    );
    const said = [
      ...(["spaces", "pod", "podPlace", "unbounded", "projects"] as const).map(
        placeReachNote
      ),
      invalidRequestHint("synap-desktop"),
      invalidRequestHint("dcr_x"),
      invalidRequestHint("https://app.example/client.json"),
      ...rows.flatMap((row) => [
        row.label,
        decideLine(row),
        levelControlLabel(row),
        podWideNote(row),
      ]),
      scopeWords("mcp.read"),
      scopeWords("mcp.write"),
    ].join("\n");
    for (const word of englishOnly()) expect(said).not.toContain(word);
    expect(said).not.toMatch(/\b(as you|Everything|Full access|sent to you)\b/);
    expect(scopeWords("vault.redeem")).toBe("vault.redeem");
  });
});
