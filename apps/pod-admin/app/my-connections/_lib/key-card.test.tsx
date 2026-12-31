/**
 * A key's card (react-dom/server): its name and tool on the face, its prefix
 * only behind Details.
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import { KeyCard, type ConnectionKey } from "./key-card";

const key: ConnectionKey = {
  id: "e34d39dc-a912-4fec-86aa-d3b7affd1f7c",
  userId: "11111111-1111-4111-8111-111111111111",
  keyName: "My laptop",
  keyPrefix: "synap_user_9f3a",
  hubId: "integration:cli",
  isActive: true,
  access: "ungranted",
  grants: [],
};

describe("KeyCard", () => {
  it("names the key and offers Details; the prefix is not on the face", () => {
    const out = renderToStaticMarkup(<KeyCard apiKey={key} />);
    expect(out).toContain("My laptop");
    expect(out).toContain("Synap CLI");
    expect(out).toContain("Details");
    expect(out).not.toContain("synap_user_9f3a");
  });
});
