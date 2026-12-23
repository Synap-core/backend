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

/** An ok status without a number is a signal that did not read: never "ok". */
const normalize = (e) =>
  e.status === "ok" && !Number.isFinite(e.medianMs)
    ? { ...e, status: "no-signal", medianMs: null }
    : e;

/** Baseline from the entries BEFORE `index`, or null when fewer than minNights. */
function baselineBefore(entries, index, rule) {
  const valid = entries.slice(0, index).filter(isValid);
  if (valid.length < rule.minNights) return null;
  return median(valid.slice(-rule.baselineNights).map((e) => e.medianMs));
}

export function isRegressed(ms, baseline, rule = RULE) {
  return ms > rule.ratio * baseline && ms - baseline > rule.floorMs;
}

/** Index of the last non-noisy entry before `index`, or -1. */
function lastCountedBefore(entries, index) {
  let p = index - 1;
  while (p >= 0 && entries[p].noisy) p--;
  return p;
}

/**
 * Was night `i` REGRESSED, and how far did that get? null (not regressed or
 * not judgeable), "unconfirmed" (alone), "regression" (the last counted night
 * before it was REGRESSED too) or "cliff" (> cliffRatio x baseline).
 */
function regressionAt(entries, i, rule) {
  const e = entries[i];
  if (!isValid(e)) return null;
  const baseline = baselineBefore(entries, i, rule);
  if (baseline === null || !isRegressed(e.medianMs, baseline, rule))
    return null;
  const out = { baselineMs: baseline, previousMedianMs: null };
  if (e.medianMs > rule.cliffRatio * baseline) return { kind: "cliff", ...out };
  const p = lastCountedBefore(entries, i);
  if (p >= 0 && isValid(entries[p])) {
    const pb = baselineBefore(entries, p, rule);
    if (pb !== null && isRegressed(entries[p].medianMs, pb, rule)) {
      return {
        kind: "regression",
        ...out,
        previousMedianMs: entries[p].medianMs,
      };
    }
  }
  return { kind: "unconfirmed", ...out };
}

/** Judge ONE key. `history` = stored entries (any order); `tonight` = tonight's entry. */
export function judgeKey(history, rawTonight, rule = RULE) {
  const tonight = normalize(rawTonight);
  const past = history
    .filter((e) => e.night !== tonight.night)
    .map(normalize)
    .sort((a, b) => (a.night < b.night ? -1 : a.night > b.night ? 1 : 0));
  const entries = [...past, tonight];
  const idx = entries.length - 1;

  if (tonight.status !== "ok") {
    // timeout / error / no-signal: never a number. A noisy night is not counted:
    // it files nothing, but it is not "ok" either.
    if (tonight.noisy) {
      return {
        verdict: "regressed-unconfirmed",
        reason: "noisy-night-not-ok",
        status: tonight.status,
      };
    }
    // The last COUNTED night decides, skipping noisy ones.
    const p = lastCountedBefore(entries, idx);
    if (p >= 0 && entries[p].status === "ok") {
      return {
        verdict: "file-does-not-draw",
        status: tonight.status,
        previousMedianMs: entries[p].medianMs,
      };
    }
    // Still not drawing: only a page that DREW before can be "continuing".
    if (p >= 0 && past.some(isValid)) {
      return {
        verdict: "file-does-not-draw",
        status: tonight.status,
        continuing: true,
      };
    }
    return {
      verdict: "learning",
      reason: "never-drew",
      status: tonight.status,
    };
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

  const reg = regressionAt(entries, idx, rule);
  if (reg) {
    if (reg.kind === "cliff") return { verdict: "file-cliff", ...numbers };
    if (reg.kind === "regression") {
      return {
        verdict: "file-regression",
        ...numbers,
        previousMedianMs: reg.previousMedianMs,
      };
    }
    return { verdict: "regressed-unconfirmed", ...numbers };
  }

  // Recovery note: this and the 2 valid nights before are under recoverRatio x
  // their baselines, and the valid night before those was a CONFIRMED
  // regression (one that was filed), not a lone spike.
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
    const before = regressionAt(entries, recent[need], rule);
    if (calm && before && before.kind !== "unconfirmed") {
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
