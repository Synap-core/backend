/**
 * `deriveMessagingAccountScope`: the pure derivation of the account a call to
 * the messaging provider acts on. No database: the module's db import is
 * stubbed and never reached.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@synap/database", () => ({ db: {}, and: vi.fn(), eq: vi.fn() }));
vi.mock("@synap/database/schema", () => ({ messagingAccounts: {} }));

import {
  accountsToCheck,
  deriveMessagingAccountScope,
} from "./messaging-account-scope.js";

function derive(
  method: string,
  url: string,
  body?: unknown
): ReturnType<typeof deriveMessagingAccountScope> {
  const u = new URL(url);
  return deriveMessagingAccountScope({
    method,
    url: u,
    query: u.searchParams,
    body,
  });
}

const SEND = "/ACCT/chats/t1/messages/send";

describe("the url forms name the same account", () => {
  it.each([
    ["the plain v2 url", `https://api.unipile.com/v2${SEND}`],
    ["a host in capitals", `HTTPS://API.UNIPILE.COM/v2${SEND}`],
    ["no version at all", `https://api.unipile.com${SEND}`],
    [
      "another unipile.com host, port and /api/v1",
      `https://api9.unipile.com:13443/api/v1${SEND}`,
    ],
    ["a trailing-dot host", `https://api.unipile.com./v2${SEND}`],
  ])("%s", (_n, url) => {
    expect(derive("POST", url)).toEqual({ kind: "account", accountId: "ACCT" });
  });

  it("a host that only ends in the name is not the provider", () => {
    expect(derive("POST", `https://evilunipile.com/v2${SEND}`)).toEqual({
      kind: "none",
      named: [],
    });
  });
});

describe("path shapes", () => {
  it("reads `/accounts/{id}`", () => {
    expect(derive("GET", "https://api.unipile.com/v2/accounts/X")).toEqual({
      kind: "account",
      accountId: "X",
    });
  });
  it("lists on GET `/accounts`, refuses other methods", () => {
    expect(derive("GET", "https://api.unipile.com/v2/accounts/").kind).toBe(
      "list"
    );
    expect(derive("POST", "https://api.unipile.com/v2/accounts/")).toEqual({
      kind: "refuse",
    });
  });
  it("names no account for the hosted-auth link", () => {
    expect(derive("POST", "https://api.unipile.com/v2/auth/link")).toEqual({
      kind: "none",
      named: [],
    });
  });
  it.each([
    ["an encoded separator", "https://api.unipile.com/v2/A%2f..%2fB/chats"],
    ["no account at all", "https://api.unipile.com/v2/"],
  ])("refuses %s", (_n, url) => {
    expect(derive("GET", url)).toEqual({ kind: "refuse" });
  });
});

describe("accounts named in the query or body", () => {
  const base = "https://api.unipile.com/v2/ACCT/chats";
  it("refuses one that differs from the path's account", () => {
    expect(derive("GET", `${base}?account_id=OTHER`)).toEqual({
      kind: "refuse",
    });
    for (const key of ["account_id", "accountId", "accounts"]) {
      expect(derive("POST", base, { [key]: ["OTHER"] })).toEqual({
        kind: "refuse",
      });
    }
  });
  it("accepts one equal to the path's account", () => {
    expect(derive("GET", `${base}?account_id=ACCT`)).toEqual({
      kind: "account",
      accountId: "ACCT",
    });
  });
  it("hands the named accounts to the ownership check when the path names none", () => {
    const scope = derive("POST", "https://api.unipile.com/v2/auth/link", {
      accountId: "MINE",
      nested: { accounts: "A,B" },
    });
    expect(scope).toEqual({ kind: "none", named: ["MINE", "A", "B"] });
    expect(accountsToCheck(scope)).toEqual(["MINE", "A", "B"]);
  });
  it("checks only the path's account when the path names one", () => {
    expect(accountsToCheck(derive("GET", base))).toEqual(["ACCT"]);
  });
});
