/**
 * The GitHub account on Sources (slice BE5): the page's ONE derivation (state
 * → chip tone, one move, sections), the card's binding line, the repository
 * count, the GitHub settings door and the space question's choices.
 */
import { describe, expect, it } from "vitest";
import { catalogProblems } from "@synap-core/types/i18n";
import {
  codeHostBindingMessage,
  githubAccountView,
  githubInstallationSettingsUrl,
  installationIdOf,
  repositoryCount,
  spaceChoices,
} from "./github-account-model";
import { GITHUB_ACCOUNT_CATALOGS } from "./github-account-copy";
import { SOURCE_LIST_CATALOGS } from "./source-list-copy";

describe("the page's state: one chip, one move", () => {
  it("live in a space: no filled button, what came in is drawn", () => {
    expect(githubAccountView({ state: "live", workspaceId: "w1" })).toEqual({
      phase: "live",
      tone: "healthy",
      move: null,
      showCameIn: true,
    });
  });

  it("just connected (no space): the one move is Choose a space, nothing came in yet", () => {
    expect(githubAccountView({ state: "live", workspaceId: null })).toEqual({
      phase: "choose_space",
      tone: "unknown",
      move: "choose_space",
      showCameIn: false,
    });
  });

  it.each([
    ["needs_you", "w1"],
    ["needs_you", null],
    ["failing", "w1"],
  ] as const)(
    "needs you (%s, space %s): Open GitHub settings, before any space question",
    (state, workspaceId) => {
      expect(githubAccountView({ state, workspaceId })).toMatchObject({
        phase: "needs_you",
        tone: "stale",
        move: "open_github_settings",
      });
    }
  );
});

describe("the card's binding line", () => {
  it("says how many repositories, every one, or none when not known", () => {
    expect(codeHostBindingMessage(2)).toEqual({
      key: "card.codeHostRepos",
      n: 2,
    });
    expect(codeHostBindingMessage("all")).toEqual({ key: "card.codeHostAll" });
    expect(codeHostBindingMessage(null)).toEqual({ key: "card.codeHost" });
  });

  it("reads in words, plural included", () => {
    const en = SOURCE_LIST_CATALOGS.en;
    expect(en["card.codeHost"]).toBe("GitHub account");
    expect(en["card.codeHostRepos"]).toContain("one {# repository}");
  });
});

describe("the repository count", () => {
  it("is a count, `all`, or null (never a guess)", () => {
    expect(
      repositoryCount({
        selection: "selected",
        names: ["a/b", "a/c"],
        truncated: false,
      })
    ).toBe(2);
    expect(
      repositoryCount({ selection: "all", names: [], truncated: false })
    ).toBe("all");
    // A truncated list is a lower bound, not a count.
    expect(
      repositoryCount({
        selection: "selected",
        names: ["a/b"],
        truncated: true,
      })
    ).toBeNull();
    // A failed read is not zero.
    expect(repositoryCount({ error: "GITHUB_MINT_DISABLED" })).toBeNull();
    expect(repositoryCount(undefined)).toBeNull();
  });
});

describe("the GitHub settings door", () => {
  it("opens an organization's installation settings, or the person's own", () => {
    expect(
      githubInstallationSettingsUrl({
        installationId: "4242",
        account: { login: "acme", type: "Organization" },
      })
    ).toBe("https://github.com/organizations/acme/settings/installations/4242");
    expect(
      githubInstallationSettingsUrl({
        installationId: "4242",
        account: { login: "ada", type: "User" },
      })
    ).toBe("https://github.com/settings/installations/4242");
  });

  it("reads the installation id off the row id", () => {
    expect(installationIdOf("code_host:4242")).toBe("4242");
  });
});

describe("the space question", () => {
  const spaces = [
    { id: "w-b", name: "Builder", role: "owner" },
    { id: "w-a", name: "Accounts", role: "editor" },
    { id: "w-v", name: "Viewed", role: "viewer" },
    { id: "w-n", name: "Nothing", role: null },
  ];

  it("offers only the spaces the person can write in, and pre-chooses none", () => {
    expect(spaceChoices(spaces)).toEqual({
      options: [
        { id: "w-a", name: "Accounts" },
        { id: "w-b", name: "Builder" },
      ],
      preselected: null,
    });
  });

  it("pre-chooses the space only when it is the only one", () => {
    expect(spaceChoices(spaces.slice(1)).preselected).toBe("w-a");
    expect(spaceChoices([]).preselected).toBeNull();
  });
});

describe("the page's words", () => {
  it("the French catalog holds every English key, well formed", () => {
    expect(catalogProblems(GITHUB_ACCOUNT_CATALOGS)).toEqual([]);
    expect(catalogProblems(SOURCE_LIST_CATALOGS)).toEqual([]);
  });
});
