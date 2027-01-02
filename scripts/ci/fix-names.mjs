/**
 * A fix names the problem it closes (founder, 30 Dec 2026): "every fix names
 * the problem it closes, and the third fix on the same subject becomes a rule
 * in the product". The name started as a warning (30 Dec) and 62 of the next 78
 * merged fixes still named nothing, so a PR that names no problem is now not
 * queued (merge-bot.mjs needsProblemName, which holds the exemptions). The
 * repeat part below stays a warning.
 *
 * What it reads: a merged PR whose body has a `Fixes-finding: <id>, <id>` line
 * closes those recorded problems on the pod (`Fixes-report:` does the same for
 * reports): the grammar is packages/types/src/automations/keyed-id-lines.ts,
 * the reader the `move_named` step. Over 30 days only 7 of 1,568 merged
 * changes used it, against 626 titled `fix`.
 *
 * Where it speaks: ONE comment on the PR, written by the merge bot
 * (scripts/ci/merge-bot.mjs, the same app, token and once-only marker as its
 * Companion comment). A PR comment is what an agent reads when it looks at its
 * PR; a check summary or an annotation is not. It never fails a check.
 * Dependabot PRs are left out by the caller; merge-queue runs
 * are not open PRs, so the bot never sees them.
 *
 * Cost: see {@link NEW_WINDOW_MS} and {@link CALL_CAP}. The body check is
 * free and runs every pass; the history is read only for a PR new to the bot.
 *
 * Two parts, said together, once:
 *  1. A PR titled `fix...` whose body has no `Fixes-finding:` line, no
 *     `Fixes-report:` line and no `Fixes-finding: none (<reason>)`.
 *  2. The same subject already fixed twice in the last 30 days: the comment
 *     names those PRs and asks for the check that makes the fault impossible,
 *     or a `Guard: none (<why not>)` line. SAME SUBJECT, the simplest honest
 *     definition we measured (30 Nov - 30 Dec, 634 merged fixes: 70 flagged,
 *     of 20 read, 13 clearly, 4 arguably and 3 not deserved it; see {@link sameSubjectFixes}):
 *       - the fix has a conventional scope, `fix(<scope>): ...`;
 *       - an earlier fix merged within 30 days has the same scope and shares
 *         at least one source file with it;
 *       - at least {@link SAME_SUBJECT_MIN} such earlier fixes;
 *       - every fix counted changes at most {@link SAME_SUBJECT_MAX_FILES}
 *         source files (a sweeping change shares files by chance), and tests,
 *         generated files, locks, docs, json, workflows, scripts/ci and
 *         barrel files (`index.ts`, `*.d.ts`, `schema.ts`, `types.ts`) are not
 *         source files here.
 *     Without the scope it does not fire: the file alone was noise in 4 to 5 of 10
 *     (any shared file, `ci-changes.mjs`, `copy.ts`, `session.ts`).
 *
 * PR text is untrusted: it is only matched against fixed patterns and printed
 * in a comment, never put in a shell command (the transport is `gh api` with
 * an argument array).
 */

/** The once-only marker the comment starts with. */
export const FIX_NAMES_MARKER = "<!-- fix-names -->";
/** The start of the comment that says the PR is not queued: the bot says it once, not twice. */
export const FIX_NAMES_HELD = `${FIX_NAMES_MARKER}\n\nNot queued yet:`;
/** The window of "already fixed twice". */
export const SAME_SUBJECT_DAYS = 30;
/** Earlier fixes of the same subject that make a PR the third. */
export const SAME_SUBJECT_MIN = 2;
/** A fix that changes more source files than this shares files by chance. */
export const SAME_SUBJECT_MAX_FILES = 6;
/**
 * COST. The repeat part reads the history, which costs calls; the bot runs
 * about 23 passes an hour. So it is judged only for a PR new to the bot
 * (created or made ready in the last {@link NEW_WINDOW_MS}); any other PR gets
 * the free check on its body alone. One pass spends at most
 * {@link CALL_CAP} calls on it and then stops quietly.
 */
export const NEW_WINDOW_MS = 3_600_000;
export const CALL_CAP = 80;
/** Search results read for a scope (100 a page). */
const SEARCH_MAX_PAGES = 3;
/** Earlier same-scope fixes (the newest) whose files are read. */
const HISTORY_MAX_CANDIDATES = 20;
/** The most of a body that is read. */
const BODY_MAX = 65_536;

/** Is this PR title a fix: `fix`, `fix:`, `fix(scope):`, any case, not `fixture`. */
export function isFixTitle(title) {
  return /^fix(?![a-z0-9])/i.test(String(title ?? "").trim());
}

/** The first scope of `fix(a, b): ...`, lowercased, or null. */
export function fixScope(title) {
  const m = /^fix\(([^)]{1,80})\)/i.exec(String(title ?? "").trim());
  const scope = m?.[1]?.split(",")[0]?.trim().toLowerCase();
  return scope || null;
}

const LEAD_MARKS = new Set(["`", "*", "_", "("]);
const TRAIL_MARKS = new Set(["`", "*", "_", ")", "."]);
/** The token without the marks around it, one pass from each end (never a regex: quadratic on a long run). */
function stripMarks(raw) {
  let start = 0;
  let end = raw.length;
  while (start < end && LEAD_MARKS.has(raw[start])) start++;
  while (end > start && TRAIL_MARKS.has(raw[end - 1])) end--;
  return raw.slice(start, end);
}

const PROBLEM_LINE = /^[ \t>*-]*Fixes-(?:finding|report):[ \t]*(.*)$/gim;
const NONE_WITH_REASON = /^none[ \t]*\([ \t]*\S[^\n]*\)/i;

/**
 * Does this body name the problem it closes: a `Fixes-finding:` or
 * `Fixes-report:` line with at least one id (the keyed-id-lines grammar: a
 * hex token of 6 to 36 characters, marks around it ignored), or
 * `Fixes-finding: none (<reason>)`. A bare `none` or an empty line does not
 * count. The ids' grammar is keyed-id-lines.ts, which a plain node script run
 * with no install cannot import: fix-names.tripwire.test.ts pins this copy to
 * it on a table of lines.
 */
export function namesItsProblem(body) {
  const text = String(body ?? "").slice(0, BODY_MAX);
  for (const m of text.matchAll(PROBLEM_LINE)) {
    const value = (m[1] ?? "").replace(/^[*_`\s]+/, "");
    if (NONE_WITH_REASON.test(value)) return true;
    if (/^none\b/i.test(value)) continue; // a bare none: no id, no reason
    for (const raw of value.split(/[\s,;]+/)) {
      const token = stripMarks(raw).toLowerCase();
      if (
        token.length >= 6 &&
        token.length <= 36 &&
        /^[0-9a-f][0-9a-f-]*$/.test(token)
      )
        return true;
    }
  }
  return false;
}

const GUARD_LINE = /^[ \t>*-]*Guard:[ \t]*(\S.*)$/im;
/** A `Guard: <the check that makes it impossible>` or `Guard: none (<why not>)` line. */
export function hasGuardLine(body) {
  return GUARD_LINE.test(String(body ?? "").slice(0, BODY_MAX));
}

const NOT_SOURCE =
  /(\.test\.|\.spec\.|__tests__|__fixtures__|generated|\.gen\.|lock\.(json|yaml)$|pnpm-lock|\.md$|\.snap$|^docs\/|CHANGELOG|\.json$|^\.github\/|^scripts\/ci\/)/;
const BARREL = /(\/index\.tsx?$|generated|\.d\.ts$|\/(schema|types)\.ts$)/;

/** The source files among these file names (tests, generated files, locks, docs, json, workflows, scripts/ci out). */
export function sourceFiles(names) {
  return [...new Set((names ?? []).filter((f) => !NOT_SOURCE.test(f)))];
}
const coreFiles = (files) => files.filter((f) => !BARREL.test(f));

/**
 * The earlier fixes of the same subject. `files` is the PR's source files;
 * `history` the merged fixes of the window, each `{ number, title, scope,
 * files }` (source files). Pure. Fewer than {@link SAME_SUBJECT_MIN} of them
 * is not a repeat: returns [].
 */
export function sameSubjectFixes({ scope, files, history }) {
  if (!scope || !files?.length || files.length > SAME_SUBJECT_MAX_FILES)
    return [];
  const mine = new Set(coreFiles(files));
  const hits = [];
  for (const h of history ?? []) {
    if (h.scope !== scope || h.files.length > SAME_SUBJECT_MAX_FILES) continue;
    const shared = coreFiles(h.files).filter((f) => mine.has(f));
    if (shared.length)
      hits.push({ number: h.number, title: h.title, shared: shared[0] });
  }
  return hits.length >= SAME_SUBJECT_MIN ? hits : [];
}

/**
 * The comment (marker first). `needsName`: the body names no problem.
 * `repeats`: the earlier fixes of the same subject. Pure.
 */
export function fixNamesComment({ needsName, repeats }) {
  const parts = [FIX_NAMES_MARKER];
  if (needsName)
    parts.push(
      `Not queued yet: this PR is titled \`fix\`, but its body names no problem it closes, so the merge bot does not put it in the merge queue. Add one line to the description:
- \`Fixes-finding: <id>\` (a finding's id, or its first 6 or more characters; several with commas), or \`Fixes-report: <id>\` for a report; when this PR merges, the pod closes those problems;
- or \`Fixes-finding: none (<reason>)\` when no recorded problem fits. A private problem is never named here: write \`Fixes-finding: none (private)\`.

To find the problem, search the pod before writing a new finding: \`synap ask "<what broke>"\` (or \`synap_ask\`).`
    );
  if (repeats.length)
    parts.push(
      `This subject was already fixed ${repeats.length} times in the last ${SAME_SUBJECT_DAYS} days (same scope, same source file):
${repeats.map((r) => `- #${r.number} ${oneLine(r.title)} (\`${r.shared}\`)`).join("\n")}

A third fix on one subject should become a rule in the product. Add the check that makes the fault impossible (a test, a type, a lint rule, a tripwire) and name it in a line \`Guard: <the check>\`, or say why there is none: \`Guard: none (<why not>)\`. When the earlier fixes are about something else in the same file, write \`Guard: none (different fault)\`.`
    );
  const state = !needsName
    ? "A warning only: nothing is blocked"
    : repeats.length
      ? "The repeated subject is a warning only; the missing line is what holds this PR"
      : "It is queued once the line is there";
  parts.push(
    `${state}. The merge bot says this once. (scripts/ci/fix-names.mjs.)`
  );
  return parts.join("\n\n");
}

/** A title on one line, capped, with no markdown that could ping or link. */
function oneLine(s) {
  return String(s ?? "")
    .replace(/[\r\n]+/g, " ")
    .replace(/[@`<>[\]]/g, "")
    .slice(0, 100);
}

class CapReached extends Error {}

/** Was this PR created, or made ready for review, in the last {@link NEW_WINDOW_MS}? */
export function isNewToTheBot(pr, now) {
  const at = (v) => {
    const t = Date.parse(v ?? "");
    return Number.isNaN(t) ? 0 : t;
  };
  const ready = pr?.readied?.nodes?.[0]?.createdAt;
  return Math.max(at(pr?.createdAt), at(ready)) > now - NEW_WINDOW_MS;
}

/** A GET that spends from this pass's budget; past the cap it throws {@link CapReached}. */
function reader(gh, token, cache) {
  cache.budget ??= { left: CALL_CAP };
  return (path) => {
    if (cache.budget.left <= 0) throw new CapReached("call cap");
    cache.budget.left--;
    return gh.rest(path, { token });
  };
}

/**
 * The merged `fix` PRs of the last {@link SAME_SUBJECT_DAYS} days with this
 * scope, newest first: `{ number, title, scope, mergedAt }`. One search of
 * merged PRs by title (100 a page, at most {@link SEARCH_MAX_PAGES} pages);
 * a search matches words, so each hit is checked against the scope again.
 * A scope with a character a search cannot take returns []. Throws when the
 * search cannot be read.
 */
export function listScopeFixes(read, repo, scope, now) {
  if (!/^[a-z0-9][a-z0-9 _-]{0,40}$/.test(scope)) return [];
  const since = now - SAME_SUBJECT_DAYS * 86_400_000;
  const day = new Date(since).toISOString().slice(0, 10);
  const q = encodeURIComponent(
    `repo:${repo} is:pr is:merged base:main merged:>=${day} in:title fix ${scope}`
  );
  const out = [];
  for (let page = 1; page <= SEARCH_MAX_PAGES; page++) {
    const res = read(
      `search/issues?q=${q}&per_page=100&page=${page}&sort=updated&order=desc`
    );
    const items = res?.items;
    if (!Array.isArray(items)) throw new Error("search: no items");
    for (const p of items) {
      const merged = Date.parse(
        p?.pull_request?.merged_at ?? p?.closed_at ?? ""
      );
      if (merged >= since && isFixTitle(p.title) && fixScope(p.title) === scope)
        out.push({ number: p.number, title: p.title, scope, mergedAt: merged });
    }
    if (items.length < 100) break;
  }
  return out.sort((a, b) => b.mergedAt - a.mergedAt);
}

/** A PR's source files (first page of 100; a PR with a full page is too big to be a small fix: null). */
function readSourceFiles(read, repo, number) {
  try {
    const batch = read(
      `repos/${repo}/pulls/${number}/files?per_page=100&page=1`
    );
    if (!Array.isArray(batch) || batch.length >= 100) return null;
    return sourceFiles(batch.map((f) => f?.filename).filter(Boolean));
  } catch (e) {
    if (e instanceof CapReached) throw e;
    return null;
  }
}

/**
 * The earlier fixes of `pr`'s subject, or [] (no scope, no source file, too
 * big, the cap reached, or the history cannot be read: logged, never a
 * failure). `cache` is shared by one pass: the search and the files are read
 * once, and the call budget is one per pass.
 */
export function readRepeats(gh, repo, pr, { token, now, log, cache }) {
  const scope = fixScope(pr.title);
  if (!scope) return [];
  const read = reader(gh, token, cache);
  try {
    const mine = readSourceFiles(read, repo, pr.number);
    if (!mine?.length || mine.length > SAME_SUBJECT_MAX_FILES) return [];
    cache.fixes ??= new Map();
    if (!cache.fixes.has(scope))
      cache.fixes.set(scope, listScopeFixes(read, repo, scope, now));
    cache.files ??= new Map();
    const history = [];
    for (const f of cache.fixes
      .get(scope)
      .filter((x) => x.number !== pr.number)
      .slice(0, HISTORY_MAX_CANDIDATES)) {
      if (!cache.files.has(f.number))
        cache.files.set(f.number, readSourceFiles(read, repo, f.number));
      const files = cache.files.get(f.number);
      if (files) history.push({ ...f, files });
    }
    return sameSubjectFixes({ scope, files: mine, history });
  } catch (e) {
    log(
      e instanceof CapReached
        ? `#${pr.number}: this pass spent its ${CALL_CAP} calls on repeat checks; no repeat check now`
        : `::warning::#${pr.number}: could not read the last ${SAME_SUBJECT_DAYS} days of fixes (${e.message}); no repeat check`
    );
    return [];
  }
}

/** Was the comment with this marker already posted? The default reader looks at the PR's own comment nodes. */
function toldBy(pr, marker) {
  return (pr.comments?.nodes ?? []).some((c) =>
    String(c?.body ?? "").startsWith(marker)
  );
}

/**
 * Tell a `fix` PR once. `needsName(pr)` says which must name a problem;
 * `skip(pr)` names the PRs left out (Dependabot);
 * `hasMarker(pr, marker)` is the bot's one reader of "already said"
 * (merge-bot.mjs hasMarker; it looks past the comments the listing holds).
 * The body is checked on every pass (free); the repeat part only for a PR
 * new to the bot. A failed comment is only logged. Returns true when it
 * commented (or would).
 */
export function sayFixNames(
  gh,
  repo,
  pr,
  {
    dryRun,
    token,
    readToken,
    log,
    now,
    cache,
    skip,
    hasMarker,
    needsName: mustName = (p) => !namesItsProblem(p.body),
  }
) {
  if (!isFixTitle(pr.title) || skip?.(pr) || pr.isInMergeQueue) return false;
  const needsName = mustName(pr);
  const fresh = !hasGuardLine(pr.body) && isNewToTheBot(pr, now);
  if (!needsName && !fresh) return false;
  if ((hasMarker ?? toldBy)(pr, FIX_NAMES_MARKER)) return false;
  const repeats = fresh
    ? readRepeats(gh, repo, pr, { token: readToken, now, log, cache })
    : [];
  if (!needsName && !repeats.length) return false;
  if (dryRun) {
    log(
      `#${pr.number} WOULD be told${needsName ? " to name its problem" : ""}${repeats.length ? ` and that its subject was fixed before (#${repeats.map((r) => r.number).join(", #")})` : ""}`
    );
    return true;
  }
  const comment = fixNamesComment({ needsName, repeats });
  try {
    gh.rest(`repos/${repo}/issues/${pr.number}/comments`, {
      token,
      method: "POST",
      body: { body: comment },
    });
    // So this pass's "why it is not queued" does not say it again.
    (pr.comments ??= { nodes: [] }).nodes.push({ body: comment });
  } catch (e) {
    log(
      `::warning::#${pr.number} should be told to name its problem, but the comment failed (${e.message})`
    );
    return false;
  }
  return true;
}
