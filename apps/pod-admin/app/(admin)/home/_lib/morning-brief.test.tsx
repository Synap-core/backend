/**
 * The brief card on the first day (`omitEmpty`): an empty brief draws nothing,
 * a failed read is still said. Rendered with react-dom/server.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const read = vi.hoisted(() => ({ isError: false }));

vi.mock("../../../../lib/trpc", () => ({
  trpc: {
    notifCenter: {
      list: {
        useQuery: () => ({
          data: read.isError ? undefined : { notifications: [] },
          isError: read.isError,
          isLoading: false,
          refetch: () => undefined,
        }),
      },
    },
  },
}));
vi.mock("../../../../lib/i18n/locale-provider", async (original) => ({
  ...(await original<object>()),
  useConsoleLocale: () => "en",
  useT: () => (key: string) => key,
}));

import { MorningBriefCard } from "./morning-brief";

describe("MorningBriefCard", () => {
  it("omits an empty brief on the first day, and only then", () => {
    read.isError = false;
    expect(renderToStaticMarkup(<MorningBriefCard omitEmpty />)).toBe("");
    expect(renderToStaticMarkup(<MorningBriefCard />)).toContain("brief.empty");
  });

  it("still says a failed read", () => {
    read.isError = true;
    expect(renderToStaticMarkup(<MorningBriefCard omitEmpty />)).toContain(
      "brief.failed"
    );
  });
});
