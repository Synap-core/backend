/** An address line is read whole, or not at all. */
import { describe, expect, it } from "vitest";
import { MAIL_RECIPIENTS_MAX, readMailRecipients } from "./confirm.js";

describe("readMailRecipients", () => {
  it("reads each recipient, in order, by name and address", () => {
    expect(
      readMailRecipients("ada@exemple.fr, Alan Turing <alan+t@mail.exemple.fr>")
    ).toEqual([
      { name: null, address: "ada@exemple.fr" },
      { name: "Alan Turing", address: "alan+t@mail.exemple.fr" },
    ]);
  });

  it.each([
    "",
    "ada",
    "ada@exemple",
    "ada@exemple.fr,",
    "ada@exemple.fr; alan@exemple.fr",
    "ada@exemple.fr\r\nalan@exemple.fr",
    "ada@exemple.fr alan@exemple.fr",
    "ada@exemple.fr <alan@exemple.fr>",
    '"Ada, L." <ada@exemple.fr>',
    "adа@exemple.fr",
    42,
  ])("answers null for a line with a part it does not read: %j", (line) => {
    expect(readMailRecipients(line)).toBeNull();
  });

  it("answers null past the most it lists", () => {
    const many = Array.from(
      { length: MAIL_RECIPIENTS_MAX + 1 },
      (_, i) => `a${i}@exemple.fr`
    );
    expect(readMailRecipients(many.slice(1).join(","))).toHaveLength(
      MAIL_RECIPIENTS_MAX
    );
    expect(readMailRecipients(many.join(","))).toBeNull();
  });
});
