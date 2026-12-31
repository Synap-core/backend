/**
 * The page-timing finding rule (design "Page timing design", section 7) on
 * synthetic series. Each rule line has a test that goes red when that line is
 * broken (negative controls: negctl/page-timing-* branches).
 * Named `*.tripwire.test.ts` so `pnpm tripwires` (CI) runs it.
 */
import { describe, expect, it } from "vitest";
import { evaluate, judgeKey, type NightEntry } from "./finding-rule.mjs";

const day = (i: number) => `2026-12-${String(i).padStart(2, "0")}`;
const ok = (i: number, ms: number, noisy = false): NightEntry => ({
  night: day(i),
  status: "ok",
  medianMs: ms,
  noisy,
});
const bad = (i: number, status: NightEntry["status"]): NightEntry => ({
  night: day(i),
  status,
  medianMs: null,
});
/** n calm nights at 1000 ms, nights 1..n */
const calm = (n: number, ms = 1000) =>
  Array.from({ length: n }, (_, i) => ok(i + 1, ms));

describe("page-timing finding rule", () => {
  it("fewer than 4 nights: learning, even for a huge night", () => {
    const r = judgeKey(calm(3), ok(4, 20000));
    expect(r.verdict).toBe("learning");
  });

  it("one noisy regressed night alone is NOT filed", () => {
    const r = judgeKey(calm(7), ok(8, 2000));
    expect(r.verdict).toBe("regressed-unconfirmed");
    expect(r.baselineMs).toBe(1000);
  });

  it("two regressed nights in a row file", () => {
    const history = [...calm(7), ok(8, 2000)];
    const r = judgeKey(history, ok(9, 2100));
    expect(r.verdict).toBe("file-regression");
    expect(r.tonightMs).toBe(2100);
  });

  it("a regressed night after a calm night does not confirm", () => {
    const history = [...calm(7), ok(8, 1000)];
    expect(judgeKey(history, ok(9, 2000)).verdict).toBe(
      "regressed-unconfirmed"
    );
  });

  it("tonight above 3x baseline files at once", () => {
    const r = judgeKey(calm(7), ok(8, 3500));
    expect(r.verdict).toBe("file-cliff");
    expect(r.ratio).toBeCloseTo(3.5);
  });

  it("80 ms -> 130 ms (under the 500 ms floor) is not regressed, even twice", () => {
    const history = [...calm(7, 80), ok(8, 130)];
    expect(judgeKey(calm(7, 80), ok(8, 130)).verdict).toBe("ok");
    expect(judgeKey(history, ok(9, 130)).verdict).toBe("ok");
  });

  it("a timeout after an ok night files 'does not draw'", () => {
    const r = judgeKey(calm(7), bad(8, "timeout"));
    expect(r.verdict).toBe("file-does-not-draw");
    expect(r.status).toBe("timeout");
    expect(r.previousMedianMs).toBe(1000);
    expect(r.continuing).toBeUndefined();
  });

  it("error and no-signal after an ok night file 'does not draw' too", () => {
    expect(judgeKey(calm(7), bad(8, "error")).verdict).toBe(
      "file-does-not-draw"
    );
    expect(judgeKey(calm(7), bad(8, "no-signal")).verdict).toBe(
      "file-does-not-draw"
    );
  });

  it("noisy nights are excluded from the baseline", () => {
    // 4 calm nights (1000) + 4 noisy nights at 9000. Counted, the last 7 are
    // 3 calm + 4 noisy, the median is 9000 and 2000 would look fine; excluded,
    // the baseline is 1000 (4 valid nights, the minimum) and 2000 is regressed.
    const history = [
      ...calm(4),
      ok(5, 9000, true),
      ok(6, 9000, true),
      ok(7, 9000, true),
      ok(8, 9000, true),
    ];
    const r = judgeKey(history, ok(9, 2000));
    expect(r.baselineMs).toBe(1000);
    expect(r.verdict).toBe("regressed-unconfirmed");
  });

  it("a noisy tonight neither files nor confirms", () => {
    const history = [...calm(7), ok(8, 2000)];
    const noisyTonight = judgeKey(history, ok(9, 5000, true));
    expect(noisyTonight.verdict).toBe("ok");
    // and a noisy night in between does not break a confirmation
    const withNoisy = [...calm(7), ok(8, 2000), ok(9, 100, true)];
    expect(judgeKey(withNoisy, ok(10, 2100)).verdict).toBe("file-regression");
  });

  it("recovery: 3 calm nights after a CONFIRMED regression give a note", () => {
    const history = [
      ...calm(7),
      ok(8, 2000),
      ok(9, 2100), // confirmed: second regressed night in a row
      ok(10, 1000),
      ok(11, 1000),
    ];
    expect(judgeKey(history, ok(12, 1000)).verdict).toBe("recovered-note");
    expect(judgeKey(history.slice(0, -1), ok(11, 1000)).verdict).toBe("ok");
  });

  it("recovery: one unfiled spike then 3 calm nights gives no note", () => {
    const history = [...calm(7), ok(8, 2000), ok(9, 1000), ok(10, 1000)];
    expect(judgeKey(history, ok(11, 1000)).verdict).toBe("ok");
  });

  it("ok, a noisy ok night, then a timeout: does not draw (noisy skipped)", () => {
    const history = [...calm(7), ok(8, 1000, true)];
    const r = judgeKey(history, bad(9, "timeout"));
    expect(r.verdict).toBe("file-does-not-draw");
    expect(r.continuing).toBeUndefined();
  });

  it("two failures on a page that never drew are not 'continuing'", () => {
    const r = judgeKey([bad(1, "error")], bad(2, "error"));
    expect(r.verdict).toBe("learning");
    expect(r.continuing).toBeUndefined();
  });

  it("a page that drew, then failed twice, is 'continuing'", () => {
    const history = [...calm(7), bad(8, "timeout")];
    const r = judgeKey(history, bad(9, "timeout"));
    expect(r.verdict).toBe("file-does-not-draw");
    expect(r.continuing).toBe(true);
  });

  it("a noisy night that did not draw is not 'ok'", () => {
    const r = judgeKey(calm(7), { ...bad(8, "timeout"), noisy: true });
    expect(r.verdict).not.toBe("ok");
    expect(r.verdict.startsWith("file-")).toBe(false);
  });

  it("status ok with no number is no-signal, never ok", () => {
    const r = judgeKey(calm(7), {
      night: day(8),
      status: "ok",
      medianMs: null,
    });
    expect(r.verdict).toBe("file-does-not-draw");
    expect(r.status).toBe("no-signal");
  });

  it("evaluate returns one verdict per key tonight", () => {
    const out = evaluate(
      { "a.cold": calm(7) },
      { "a.cold": ok(8, 1000), "b.cold": ok(8, 500) }
    );
    expect(out.map((o) => [o.key, o.verdict])).toEqual([
      ["a.cold", "ok"],
      ["b.cold", "learning"],
    ]);
  });
});
