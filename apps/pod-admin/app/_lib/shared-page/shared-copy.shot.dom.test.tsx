// @vitest-environment jsdom
/**
 * The page somebody outside the team opens for a copy of a view, drawn for the
 * screenshot harness (the readme in `app/_lib/__shots__`): the real `SharedPage`
 * around the page the pod draws. That page is written by the pod's own test
 * (`view-copy.pglite.test.ts`, with the same `SHOTS_OUT`); without it a one-line
 * stand-in is used, and only the words around it are proved. Fixture names only.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, vi } from "vitest";

vi.mock("../../../lib/trpc", async () => {
  const mock = await import("../__shots__/mock-trpc");
  return { trpc: mock.trpc };
});

import { reads } from "../__shots__/mock-trpc";
import { renderShot } from "../__shots__/shot-harness";
import { SharedPage } from "./shared-page";

const drawn = join(process.env.SHOTS_OUT ?? "", "shared-copy.source.html");
const page =
  process.env.SHOTS_OUT && existsSync(drawn)
    ? readFileSync(drawn, "utf8")
    : "<!doctype html><p>stand-in</p>";

describe("a copy of a view, as its reader opens it: shots", () => {
  for (const { state, locale, width, shows } of [
    {
      state: "desktop",
      locale: "en" as const,
      width: 1100,
      shows: ["Open deals", "Shared with you by Ada", "Rows: 3."],
    },
    {
      state: "phone-fr",
      locale: "fr" as const,
      width: 390,
      shows: ["Open deals", "Partagée avec vous par Ada", "Lignes : 3."],
    },
  ])
    it(`draws ${state}`, async () => {
      await renderShot({
        screen: "shared-copy",
        state,
        width,
        height: 720,
        locale,
        reads: reads().ok("shares.openPage", {
          title: "Open deals",
          page,
          sharedBy: "Ada",
          sharedAt: new Date("2026-12-29T10:00:00Z"),
          copy: { rows: 3, more: false },
        }),
        element: <SharedPage shareId="s-1" />,
        shows,
      });
    });
});
