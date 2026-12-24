/**
 * Failed pod reads: a failed read is never a fast time.
 *
 * Pod admin reads through `httpBatchStreamLink` (the SDK's `podBatchLinks`), so
 * a failed procedure answers HTTP 200 and its error sits inside the streamed
 * body. `readErrors` is the pure detector over one body; `watchReads` applies
 * it to every `/trpc/` answer of a page, `settleReads` waits for the reads in
 * flight and `judgeRun` decides: an unfinished read is not a clean one either.
 *
 * The streamed shape is tRPC's own (`@trpc/server` stream/jsonl.ts): a head
 * line `{ "<call>": encoded }`, then one line `[id, status, payload]` per
 * promise or iterable, each line passed through the transformer (superjson
 * wraps it in `{ "json": … }`). `encoded` is `[[value], ...[key, type, id]]`.
 */

const PROMISE = 0;
const REJECTED = { [PROMISE]: 1, 1: 2 }; // the failing status, by chunk type
const ITERABLE_YIELD = 1;

const isObject = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const unwrap = (v) => (isObject(v) && "json" in v ? v.json : v);
const messageOf = (error) =>
  String(unwrap(error)?.message ?? "no message").slice(0, 120);

/**
 * The failed calls of one tRPC answer: [] = every call answered. `call` is the
 * call's place in the batch, null when the body as a whole cannot be read.
 */
export function readErrors(body) {
  if (!body.trim()) return [{ call: null, message: "empty body" }];
  try {
    const [first, ...chunks] = body
      .split("\n")
      .filter((line) => line.trim())
      .map((line) => unwrap(JSON.parse(line)));
    const plain = Array.isArray(first) || "result" in first || "error" in first;
    return plain ? plainErrors(first) : streamErrors(first, chunks);
  } catch {
    return [{ call: null, message: "unreadable body" }];
  }
}

function plainErrors(answer) {
  return [answer].flat().flatMap((item, call) => {
    if ("error" in item) return [{ call, message: messageOf(item.error) }];
    return [];
  });
}

function streamErrors(head, chunks) {
  const errors = [];
  const open = new Map();
  // `envelope`: only a call's own `{ error }` is a failure; data may hold the word.
  const visit = ([[value], ...parts], call, envelope) => {
    if (envelope && isObject(value) && "error" in value)
      errors.push({ call, message: messageOf(value.error) });
    for (const [key, type, id] of parts)
      open.set(id, { call, type, envelope: key === null && envelope });
  };
  for (const [call, encoded] of Object.entries(head))
    visit(encoded, Number(call), true);
  for (const [id, status, payload] of chunks) {
    const { call, type, envelope } = open.get(id);
    if (type === PROMISE || status !== ITERABLE_YIELD) open.delete(id);
    if (status === REJECTED[type])
      errors.push({ call, message: messageOf(payload) });
    else visit(payload, call, envelope);
  }
  for (const { call } of open.values())
    errors.push({ call, message: "answer cut short" });
  return errors;
}

/** The procedure paths of a (batched) tRPC URL, in call order. */
const proceduresOf = (pathname) =>
  decodeURIComponent(pathname.split("/trpc/")[1] ?? "").split(",");

async function inspectRead(res, state) {
  const { pathname } = new URL(res.url());
  const status = res.status();
  if (status >= 400 || status === 207) {
    state.failedReads.push(`${status} ${pathname}`);
    return;
  }
  if (status !== 200) return; // a redirect or 304 carries no body to read
  let body;
  try {
    body = await res.text();
  } catch {
    if (!state.closed) state.failedReads.push(`no body ${pathname}`);
    return;
  }
  const names = proceduresOf(pathname);
  for (const { call, message } of readErrors(body))
    state.failedReads.push(`${names[call] ?? pathname}: ${message}`);
}

/**
 * Follow every pod read of `page`: `state.open` holds each request until its
 * body is read, `state.failedReads` each failure.
 */
export function watchReads(page, state) {
  const pathOf = (r) => new URL(r.url()).pathname;
  const isRead = (r) => pathOf(r).includes("/trpc/");
  page.on("request", (req) => isRead(req) && state.open.add(req));
  page.on("response", (res) => {
    if (!isRead(res)) return;
    void inspectRead(res, state).finally(() =>
      state.open.delete(res.request())
    );
  });
  page.on("requestfailed", (req) => {
    if (!isRead(req)) return;
    state.open.delete(req);
    // our own aborts are already in state.violations
    // exact: a dropped connection is ERR_CONNECTION_ABORTED
    if (req.failure()?.errorText !== "net::ERR_ABORTED")
      state.failedReads.push(`failed ${pathOf(req)}`);
  });
}

/**
 * Wait at most `ms` for every read in flight, answered or not (the page's time
 * is taken before this). Returns the paths of those still unfinished.
 */
export async function settleReads(state, ms) {
  const end = Date.now() + ms;
  while (state.open.size && Date.now() < end)
    await new Promise((resolve) => setTimeout(resolve, 25));
  return [...state.open].map((req) => new URL(req.url()).pathname);
}

/** The run's result: any violation, failed or unfinished read is an error. */
export function judgeRun(out, { violations, failedReads, unread }) {
  const problems = [
    ...violations,
    ...failedReads.map((r) => `failed read ${r}`),
    ...unread.map((r) => `unread ${r}`),
  ];
  const run = problems.length
    ? { status: "error", error: problems.slice(0, 3).join("; ") }
    : out;
  return { ...run, unreadBodies: unread.length };
}
