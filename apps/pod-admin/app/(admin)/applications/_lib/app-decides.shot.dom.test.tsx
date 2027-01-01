// @vitest-environment jsdom
/**
 * "What can be approved in the app" on a phone and on a desktop, in English
 * and in French, for the screenshot harness (the readme in
 * `app/_lib/__shots__`). Without `SHOTS_OUT` it proves the section draws its
 * words.
 */
import { describe, it, vi } from "vitest";

vi.mock("../../../../lib/trpc", async () => {
  const mock = await import("../../../_lib/__shots__/mock-trpc");
  return { trpc: mock.trpc };
});

import type { AppDecidesGroup } from "@synap-core/types/app-decides";
import { ReaderLocaleScope } from "../../../../lib/i18n/locale-provider";
import { reads } from "../../../_lib/__shots__/mock-trpc";
import { renderShot } from "../../../_lib/__shots__/shot-harness";
import { AppDecidesSection } from "./app-decides-section";

const CLIENT = "https://studio.example.com/.well-known/synap-client.json";
const policy = (
  trust: { decides: AppDecidesGroup[]; lapsed?: boolean } | null
) =>
  reads()
    .loading("users.me")
    .loading("presence.sensitivity")
    .ok("apps.adminPolicy", {
      mode: "all",
      modeIsDefault: true,
      managed: false,
      approved: [],
      decidableGroups: ["changes", "followups", "imports"],
      trusted: trust
        ? [
            {
              clientId: CLIENT,
              documentSha256: "doc-1",
              trustedBy: "u1",
              trustedAt: "2027-01-01T10:00:00.000Z",
              lapsed: trust.lapsed ?? false,
              decides: trust.decides,
            },
          ]
        : [],
      unverifiedLive: 0,
    } as never);

const DAILY: AppDecidesGroup[] = ["changes", "followups", "imports"];
const CASES = [
  ["daily-fr", "fr", 375, { decides: DAILY }, ["Le quotidien", "Suivis"]],
  ["some-fr", "fr", 375, { decides: ["changes"] }, ["Imports"]],
  ["none-fr", "fr", 375, { decides: [] }, ["Tout s’ouvre dans le pod."]],
  ["untrusted-fr", "fr", 375, null, ["Faites d’abord confiance à Studio"]],
  [
    "lapsed-fr",
    "fr",
    375,
    { decides: DAILY, lapsed: true },
    ["Lui faire de nouveau confiance"],
  ],
  ["daily-en", "en", 375, { decides: DAILY }, ["Everyday things"]],
  ["daily-wide-fr", "fr", 900, { decides: DAILY }, ["Le quotidien"]],
] as const;

describe("what can be approved in the app, drawn", () => {
  it.each(CASES)("%s", async (state, locale, width, trust, shows) => {
    await renderShot({
      screen: "app-decides",
      state,
      width,
      height: 520,
      locale,
      reads: policy(trust as Parameters<typeof policy>[0]),
      element: (
        <ReaderLocaleScope readerLocale={locale}>
          <div className="p-4">
            <AppDecidesSection clientId={CLIENT} appName="Studio" />
          </div>
        </ReaderLocaleScope>
      ),
      shows: [...shows],
    });
  });
});
