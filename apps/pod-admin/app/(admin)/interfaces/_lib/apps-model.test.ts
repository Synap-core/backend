import { describe, expect, it } from "vitest";
import { appTiles } from "./apps-model";

const made = (id: string, address: string | null, title = id) => ({
  id,
  title,
  address,
});
const connected = (key: string, url: string, name = key) => ({
  key,
  url,
  name,
});

describe("appTiles", () => {
  it("leaves out what cannot be opened", () => {
    expect(
      appTiles({
        made: [made("draft", null), made("bad", "javascript:alert(1)")],
        connected: [connected("app:x", "not a url")],
      })
    ).toEqual([]);
  });

  it("draws an app made here and connected once, as made here", () => {
    const tiles = appTiles({
      made: [made("r1", "https://www.crm.example/app", "CRM")],
      connected: [
        connected("app:1", "https://crm.example", "CRM"),
        connected("app:2", "https://other.example", "Other"),
      ],
    });
    expect(tiles.map((t) => [t.name, t.from])).toEqual([
      ["CRM", "made"],
      ["Other", "connected"],
    ]);
  });
});
