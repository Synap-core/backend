/**
 * `deriveMessagingAccountScope`: the pure derivation of the account a call to
 * the messaging provider acts on. No database: the module's db import is
 * stubbed and never reached.
 */
import { describe, expect, it, vi } from "vitest";
import { databaseMock } from "@synap/database/testing";

// The real module is spread; the pure function never reaches the database.
vi.mock("@synap/database", (importOriginal) =>
  databaseMock(importOriginal, { db: {} })
);

import {
  accountsToCheck,
  deriveMessagingAccountScope,
  isHostedAuthLinkCall,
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
      kind: "not_provider",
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
      kind: "no_account",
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
    expect(scope).toEqual({ kind: "no_account", named: ["MINE", "A", "B"] });
    expect(accountsToCheck(scope)).toEqual(["MINE", "A", "B"]);
  });
  it("checks only the path's account when the path names one", () => {
    expect(accountsToCheck(derive("GET", base))).toEqual(["ACCT"]);
  });
});

describe("shapes the check cannot read are refused", () => {
  const auth = "https://api.unipile.com/v2/auth/link";
  const refused = { kind: "refuse" };

  it.each([
    ["accountId", "A"],
    ["account_id", "A"],
    ["ACCOUNT-ID", "A"],
    ["Accounts", "A"],
    ["account", "A"],
    ["account_ids", "A"],
    ["account_id[]", "A"],
    ["account_id[0]", "A"],
    ["account.id", "A"],
    ["Account Id", "A"],
  ])("reads the key %s whatever its case or separators", (key, id) => {
    expect(derive("POST", auth, { [key]: id })).toEqual({
      kind: "no_account",
      named: [id],
    });
    expect(
      derive("POST", "https://api.unipile.com/v2/MINE/chats", { [key]: id })
    ).toEqual(refused);
  });

  it("allows a list of plain ids and checks each", () => {
    expect(derive("POST", auth, { accounts: ["A", "B"] })).toEqual({
      kind: "no_account",
      named: ["A", "B"],
    });
  });

  it.each([
    ["an object value", { accountId: { id: "A" } }],
    ["a number", { accountId: 7 }],
    ["a boolean", { accounts: true }],
    ["null", { account_id: null }],
    ["an empty string", { accountId: "" }],
    ["an empty list", { accounts: [] }],
    ["a list holding an object", { accounts: [{ id: "A" }] }],
    ["an id with a separator", { accountId: "A/../B" }],
    ["an id with a space", { accountId: "A B" }],
  ])("refuses %s", (_n, body) => {
    expect(derive("POST", auth, body)).toEqual(refused);
  });

  it("refuses a value nested deeper than the limit, and accepts the limit", () => {
    const nest = (depth: number): Record<string, unknown> => {
      let inner: Record<string, unknown> = { accountId: "A" };
      for (let i = 0; i < depth; i++) inner = { x: inner };
      return inner;
    };
    expect(derive("POST", auth, nest(6)).kind).toBe("no_account");
    expect(derive("POST", auth, nest(7))).toEqual(refused);
  });

  it("refuses a body of a kind it cannot read", () => {
    expect(derive("POST", auth, "{ not json")).toEqual(refused);
    expect(derive("POST", auth, 12)).toEqual(refused);
    expect(derive("POST", auth, new Uint8Array([1, 2]))).toEqual(refused);
  });

  it("reads a JSON string body and a form string body", () => {
    expect(derive("POST", auth, '{"accountId":"A"}')).toEqual({
      kind: "no_account",
      named: ["A"],
    });
    expect(derive("POST", auth, "text=hi&account_id=A")).toEqual({
      kind: "no_account",
      named: ["A"],
    });
    expect(derive("POST", auth, "")).toEqual({
      kind: "no_account",
      named: [],
    });
  });

  it("refuses a query value that is not a plain id", () => {
    expect(derive("GET", `${auth}?accounts=A,%20,B`)).toEqual(refused);
    expect(derive("GET", `${auth}?ACCOUNT_ID=`)).toEqual(refused);
  });
});

describe("keys with brackets and JSON carried in a string field", () => {
  const auth = "https://api.unipile.com/v2/auth/link";
  const mine = "https://api.unipile.com/v2/MINE/chats";

  it("reads bracketed keys in the query", () => {
    expect(derive("GET", `${auth}?account_id[]=A&account_id[0]=B`)).toEqual({
      kind: "no_account",
      named: ["A", "B"],
    });
    expect(derive("GET", `${mine}?account_id[]=OTHER`)).toEqual({
      kind: "refuse",
    });
  });

  it("reads an account named inside JSON carried as a string field", () => {
    expect(derive("POST", auth, { payload: '{"accountId":"A"}' })).toEqual({
      kind: "no_account",
      named: ["A"],
    });
    expect(
      derive("POST", mine, { payload: '{"nested":{"accounts":["OTHER"]}}' })
    ).toEqual({ kind: "refuse" });
    expect(derive("GET", `${mine}?filter={"account_id":"OTHER"}`)).toEqual({
      kind: "refuse",
    });
  });

  it("leaves a string that only looks like JSON alone", () => {
    expect(derive("POST", auth, { note: "{ not json" })).toEqual({
      kind: "no_account",
      named: [],
    });
  });

  it("recognises the hosted sign-in link request", () => {
    const yes = (m: string, u: string) => isHostedAuthLinkCall(m, new URL(u));
    expect(yes("POST", auth)).toBe(true);
    expect(yes("POST", "https://API.unipile.com/api/v1/auth/link")).toBe(true);
    expect(yes("GET", auth)).toBe(false);
    expect(yes("POST", "https://api.unipile.com/v2/auth/link/x")).toBe(false);
    expect(yes("POST", "https://example.com/v2/auth/link")).toBe(false);
  });
});
