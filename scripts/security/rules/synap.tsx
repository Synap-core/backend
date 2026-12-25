// Fixture of synap.yml, run by scan.mjs before every scan: a line under
// "ruleid" must be found, one under "ok" must be left. Never imported.

export function database(sql, id) {
  // ruleid: sql-raw-with-interpolation
  sql.raw(`select * from t where id = '${id}'`);
  // ok: sql-raw-with-interpolation
  sql.raw("select 1");
  // ok: sql-raw-with-interpolation
  return sql`select * from t where id = ${id}`;
}

export function shell(name) {
  // ruleid: shell-command-with-interpolation
  execSync(`git log ${name}`);
  // ruleid: shell-command-with-interpolation
  spawn(`git log ${name}`, { shell: true });
  // ok: shell-command-with-interpolation
  execFileSync("git", ["log", name]);
}

export async function route(c) {
  const url = c.req.query("url");
  // ruleid: request-value-reaches-fetch
  await fetch(url, { method: "GET" });
  // ok: request-value-reaches-fetch
  await fetch("https://api.example.com/v1");
  // ok: request-value-reaches-fetch
  await fetch(`https://api.example.com/v1?q=${encodeURIComponent(url)}`);
  // ok: request-value-reaches-fetch
  await safePublicFetch(url);
}

export async function procedure({ input }) {
  // ruleid: request-value-reaches-fetch
  await fetch(input.webhookUrl);
}

export function logs(logger, token, userId) {
  // ruleid: secret-in-log
  logger.info({ userId, token: token }, "signed in");
  // ok: secret-in-log
  logger.info({ userId: userId }, "signed in");
}

export function compare(req, secret, given) {
  // ruleid: secret-compared-with-equals
  if (secret === given) return true;
  // ok: secret-compared-with-equals
  if (secret === undefined) return false;
  // ok: secret-compared-with-equals
  return safeTokenEqual(secret, given);
}

export function Html({ body }) {
  // ruleid: html-set-without-sanitizer
  const bad = <div dangerouslySetInnerHTML={{ __html: body }} />;
  // ok: html-set-without-sanitizer
  const good = <div dangerouslySetInnerHTML={{ __html: "<b>x</b>" }} />;
  // ok: html-set-without-sanitizer
  const clean = (
    <div dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(body) }} />
  );
  return [bad, good, clean];
}

export function dom(node, body) {
  // ruleid: html-set-without-sanitizer
  node.innerHTML = body;
  // ruleid: html-set-without-sanitizer
  node.innerHTML += `<li>${body}</li>`;
  // ruleid: html-set-without-sanitizer
  node.outerHTML = body;
  // ruleid: html-set-without-sanitizer
  node.insertAdjacentHTML("beforeend", body);
  // ruleid: html-set-without-sanitizer
  node.srcdoc = body;
  // ruleid: html-set-without-sanitizer
  node.setAttribute("srcdoc", body);
  // ruleid: html-set-without-sanitizer
  document.write(body);
  // ruleid: html-set-without-sanitizer
  const frame = <iframe title="x" srcDoc={body} />;
  // ok: html-set-without-sanitizer
  node.innerHTML = "<b>x</b>";
  // ok: html-set-without-sanitizer
  node.innerHTML = `<b>x</b>`;
  // ok: html-set-without-sanitizer
  node.outerHTML = DOMPurify.sanitize(body);
  // ok: html-set-without-sanitizer
  node.insertAdjacentHTML("beforeend", "<hr>");
  // ok: html-set-without-sanitizer
  node.srcdoc = DOMPurify.sanitize(body);
  // ok: html-set-without-sanitizer
  document.write("<p>x</p>");
  // ok: html-set-without-sanitizer
  const fixed = <iframe title="x" srcDoc="<p>x</p>" />;
  // ok: html-set-without-sanitizer
  const read = node.innerHTML;
  return [frame, fixed, read];
}

export function trims(text) {
  // ruleid: slow-trim-regex
  text.replace(/(?<![.\s])[.\s]+$/, "");
  // ruleid: slow-trim-regex
  text.match(/\s*x\s*$/);
  // ruleid: slow-trim-regex
  /(?<!\s)\s+$/.test(text);
  // ruleid: slow-trim-regex
  text.replace(/^-/, "").replace(/(?<!\s)\s+$/, "");
  // ok: slow-trim-regex
  text.replace(/^[.\s]+$/, "");
  // ok: slow-trim-regex
  text.replace(/\s+/g, " ");
  // ok: slow-trim-regex
  text.replace(/x\s*$/, "");
  // ok: slow-trim-regex
  text.match(/[a-z]+\$/);
  // ok: slow-trim-regex
  return text.trimEnd();
}
