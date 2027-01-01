/**
 * One place to connect an account: Sources ("Add a source"). `/accounts` is
 * only the person's own secrets, and the old `/accounts/connect` link hands
 * over to the Sources connect step, keeping what it carries (founder, 23 Dec
 * 2026). Settings names the secrets page by what it holds.
 */
import { describe, expect, it, vi } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { settingsHref } from "../../../lib/console-nav";

const SESSION = "6f1c2a3b-0000-4000-8000-000000000001";

vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
}));

const HERE = fileURLToPath(new URL(".", import.meta.url));

async function landsOn(query: Record<string, string>): Promise<string> {
  const { default: Page } = await import("../../accounts/connect/page");
  try {
    await Page({ searchParams: Promise.resolve(query) });
  } catch (e) {
    return (e as Error).message.replace("REDIRECT ", "");
  }
  throw new Error("did not redirect");
}

describe("/accounts/connect hands over to Sources", () => {
  it("service → the Add a source service step", async () => {
    expect(await landsOn({ service: "google-mail" })).toBe(
      "/sources/add?step=service&service=google-mail"
    );
  });

  it("keeps the ask, the install and a Back the console serves; drops a foreign Back", async () => {
    const to = await landsOn({
      service: "gmail",
      session: SESSION,
      label: "Gmail",
      fp: "fp1",
      return: "/review",
    });
    const q = new URL(to, "http://x").searchParams;
    expect(to.startsWith("/sources/add?step=service&service=gmail")).toBe(true);
    expect(q.get("session")).toBe(SESSION);
    expect(q.get("return")).toBe("/review");
    expect(
      await landsOn({ service: "gmail", return: "https://evil.example" })
    ).toBe("/sources/add?step=service&service=gmail");
  });

  it("no service: the start of Add a source, never a dead step", async () => {
    expect(await landsOn({})).toBe("/sources/add");
  });
});

describe("/accounts is secrets only", () => {
  const files = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory()
        ? files(join(dir, e.name))
        : /\.tsx?$/.test(e.name) && !/\.test\./.test(e.name)
          ? [join(dir, e.name)]
          : []
    );

  it("no file under /accounts reads or starts a provider connection", () => {
    // The page here, and the old connect link, which keeps its own folder.
    const all = [HERE, join(HERE, "../../accounts/connect")].flatMap(files);
    expect(all.length).toBeGreaterThan(2);
    const hits = all.filter((f) =>
      /connectors\.|useProviderConnect|useStartSignIn/.test(
        readFileSync(f, "utf8")
      )
    );
    expect(hits).toEqual([]);
  });

  it("Settings opens it as 'My secrets', and no menu line says accounts", () => {
    expect(settingsHref("mySecrets")).toBe("/accounts");
    const copy = readFileSync(join(HERE, "../components/copy.ts"), "utf8");
    expect(copy).toContain('"settings.page.mySecrets": "My secrets"');
    expect(copy).not.toMatch(
      /"(?:user|settings\.page)\.[A-Za-z]+": "[^"]*[Aa]ccounts/
    );
  });
});
