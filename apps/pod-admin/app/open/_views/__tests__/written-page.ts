/**
 * A web page as an assistant writes one for a person: everything it needs is in
 * it, one script of its own switches what it shows, and it reads nothing.
 * Made-up content. `bytes` pads it to the size such a page can have.
 */
export function writtenPage(bytes = 0): string {
  const page = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Season plan</title><style>*{box-sizing:border-box}body{margin:0;padding:32px;font:16px/1.5 Georgia,serif;background:var(--synap-background-surface,ivory);color:var(--synap-text,black)}nav{display:flex;gap:8px;margin:16px 0}button{border:1px solid var(--synap-primary,sienna);background:none;padding:6px 14px;font:inherit}button[aria-pressed=true]{background:var(--synap-primary,sienna);color:white}[hidden]{display:none}table{border-collapse:collapse;width:100%}td{border-top:1px solid var(--synap-border-color,tan);padding:8px 0}</style></head><body><main><h1>Season plan</h1><nav><button data-to="spring" aria-pressed="true">Spring</button><button data-to="autumn" aria-pressed="false">Autumn</button></nav><section id="spring"><h2>Spring</h2><table><tr><td>Open the north pier</td><td>April</td></tr><tr><td>Paint the boats</td><td>May</td></tr></table></section><section id="autumn" hidden><h2>Autumn</h2><p>Close the pier before the storms.</p></section></main><script>document.querySelectorAll("button").forEach(function(b){b.addEventListener("click",function(){document.querySelectorAll("section").forEach(function(s){s.hidden=s.id!==b.dataset.to});document.querySelectorAll("button").forEach(function(x){x.setAttribute("aria-pressed",String(x===b))})})})</script></body></html>`;
  const missing = bytes - page.length;
  return missing > 0
    ? page.replace("</main>", `<!--${"x".repeat(missing)}--></main>`)
    : page;
}
