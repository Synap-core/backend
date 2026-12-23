/**
 * The page-timing finding rule (design "Page timing design", section 7), pure.
 *
 * Input: the stored series (last nights per `pageKey.variant`) and tonight's
 * result per key. Output: one verdict per key with the numbers behind it.
 * No clock, no file, no network: the runner reads and writes, this decides.
 *
 * A night entry: { night: "2026-12-23", status: "ok"|"timeout"|"error"|"no-signal",
 *                  medianMs: number|null, noisy?: boolean }
 */

export const RULE = Object.freeze({
  baselineNights: 7, // baseline = median of the last 7 valid nightly medians
  minNights: 4, // fewer valid nights: the page is `learning`
  ratio: 1.5, // REGRESSED needs tonight > ratio x baseline ...
  floorMs: 500, // ... AND tonight - baseline > floorMs (80 ms -> 130 ms never alerts)
  cliffRatio: 3, // REGRESSED and > 3 x baseline files at once
  recoverRatio: 1.2, // under 1.2 x baseline for 3 nights: a recovery note
  recoverNights: 3,
});

export const VERDICTS = Object.freeze([
  "learning",
  "ok",
  "regressed-unconfirmed",
  "file-regression",
  "file-cliff",
  "file-does-not-draw",
  "recovered-note",
]);

const isValid = (e) =>
  e.status === "ok" && !e.noisy && Number.isFinite(e.medianMs);

export function median(values) {
  const s = [...values].sort((a, b) => a - b);
  const n = s.length;
  if (n === 0) return null;
  return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
}

/** Baseline from the entries BEFORE `index`, or null when fewer than minNights. */
function baselineBefore(entries, index, rule) {
  const valid = entries.slice(0, index).filter(isValid);
  if (valid.length < rule.minNights) return null;
  return median(valid.slice(-rule.baselineNights).map((e) => e.medianMs));
}

export function isRegressed(ms, baseline, rule = RULE) {
  return ms > rule.ratio * baseline && ms - baseline > rule.floorMs;
}

/** Judge ONE key. `history` = stored entries (any order); `tonight` = tonight's entry. */
export function judgeKey(history, tonight, rule = RULE) {
  const past = history
    .filter((e) => e.night !== tonight.night)
    .sort((a, b) => (a.night < b.night ? -1 : a.night > b.night ? 1 : 0));
  const entries = [...past, tonight];
  const idx = entries.length - 1;
  const prev = past.length ? past[past.length - 1] : null;

  if (tonight.status !== "ok") {
    // timeout / error / no-signal: never a number. A page that drew last night
    // and does not draw tonight files at once; a noisy night does not count.
    if (tonight.noisy) return { verdict: "ok", reason: "noisy-night-ignored" };
    if (prev && prev.status === "ok" && !prev.noisy) {
      return {
        verdict: "file-does-not-draw",
        status: tonight.status,
        previousMedianMs: prev.medianMs,
      };
    }
    if (prev && prev.status !== "ok" && !prev.noisy) {
      // Still not drawing: same finding, the runner appends to the open one.
      return {
        verdict: "file-does-not-draw",
        status: tonight.status,
        continuing: true,
      };
    }
    return { verdict: "learning", reason: "no-ok-night-before" };
  }
  if (tonight.noisy) return { verdict: "ok", reason: "noisy-night-ignored" };

  const baseline = baselineBefore(entries, idx, rule);
  if (baseline === null) {
    return {
      verdict: "learning",
      validNights: past.filter(isValid).length,
      needed: rule.minNights,
    };
  }
  const ms = tonight.medianMs;
  const numbers = { baselineMs: baseline, tonightMs: ms, ratio: ms / baseline };

  if (isRegressed(ms, baseline, rule)) {
    if (ms > rule.cliffRatio * baseline) {
      return { verdict: "file-cliff", ...numbers };
    }
    // Confirmation: the last non-noisy night was REGRESSED against its own baseline.
    let p = past.length - 1;
    while (p >= 0 && past[p].noisy) p--;
    if (p >= 0 && isValid(past[p])) {
      const pb = baselineBefore(entries, p, rule);
      if (pb !== null && isRegressed(past[p].medianMs, pb, rule)) {
        return {
          verdict: "file-regression",
          ...numbers,
          previousMedianMs: past[p].medianMs,
        };
      }
    }
    return { verdict: "regressed-unconfirmed", ...numbers };
  }

  // Recovery note: this and the 2 valid nights before are under recoverRatio x
  // their baselines, and the night before those was REGRESSED.
  const need = rule.recoverNights;
  const recent = [];
  for (let i = idx; i >= 0 && recent.length < need + 1; i--) {
    if (isValid(entries[i])) recent.push(i);
  }
  if (recent.length === need + 1) {
    const calm = recent.slice(0, need).every((i) => {
      const b = baselineBefore(entries, i, rule);
      return b !== null && entries[i].medianMs < rule.recoverRatio * b;
    });
    const j = recent[need];
    const jb = baselineBefore(entries, j, rule);
    if (calm && jb !== null && isRegressed(entries[j].medianMs, jb, rule)) {
      return {
        verdict: "recovered-note",
        ...numbers,
        recoveredOn: tonight.night,
      };
    }
  }
  return { verdict: "ok", ...numbers };
}

/**
 * series: { [key]: entry[] }; tonight: { [key]: entry }.
 * Returns [{ key, verdict, ... }] in the order of `tonight`.
 */
export function evaluate(series, tonight, rule = RULE) {
  return Object.entries(tonight).map(([key, entry]) => ({
    key,
    ...judgeKey(series[key] ?? [], entry, rule),
  }));
}
