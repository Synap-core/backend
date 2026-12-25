// Regenerates `builtin-fields-v1.2.13.json` from the release tag itself:
//   node builtin-fields-v1.2.13.gen.mjs   (run inside the backend repo)
// Every `kind.field` link `SYSTEM_PROFILE_PROPERTY_LINKS` declared at v1.2.13.
// Slugs may carry a hyphen (`discord-handle`), so they are read as [\w-]+.
import { execSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const text = execSync(
  "git show v1.2.13:packages/database/src/utils/ensure-system-profiles.ts",
  { encoding: "utf8", maxBuffer: 1e8 }
);
const a = text.indexOf("export const SYSTEM_PROFILE_PROPERTY_LINKS");
const b = text.indexOf("\n];", a);
let kind = null;
const out = new Set();
for (const line of text.slice(a, b).split("\n")) {
  const p = /^\s*profileSlug:\s*"([\w-]+)"/.exec(line);
  if (p) {
    kind = p[1];
    continue;
  }
  const s = /^\s*(?:\{\s*)?slug:\s*"([\w-]+)"/.exec(line);
  if (s && kind) out.add(`${kind}.${s[1]}`);
}
writeFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "builtin-fields-v1.2.13.json"),
  JSON.stringify([...out].sort(), null, 2) + "\n"
);
console.log(out.size, "fields");
