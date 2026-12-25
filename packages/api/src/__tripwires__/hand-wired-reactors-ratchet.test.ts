import { describeCallSiteRatchet } from "./call-site-ratchet.js";

/**
 * TRIPWIRE — hand-wired reactors only go DOWN. One door for "when X happens,
 * do Y": a row of `BUILT_IN_REACTIONS` (`packages/jobs/src/utils/reactions.ts`).
 *
 * NOT covered: what a reactor already registered does (it can grow a second
 * reaction inside itself), a registration through an alias or a wrapper of
 * `registerReactor`, and a subscriber that is not a reactor (a cron, a worker,
 * a direct call beside the write).
 */
describeCallSiteRatchet({
  noun: "registerReactor() calls",
  insteadDo:
    "Do not hand-wire a reactor: declare the reaction in BUILT_IN_REACTIONS (packages/jobs/src/utils/reactions.ts), the one door.",
  forms: { registerReactor: /\bregisterReactor\s*\(/g },
  prefilter: ["registerReactor"],
  sample: [
    "export function registerReactor(reactor: Reactor): void {}",
    "// a new reaction = registerReactor(...)",
    "/* registerReactor(x) */",
    "export { registerReactor, getReactors };",
    "registerReactor(searchIndexReactor);",
    "  registerReactor(waitsReactor);",
  ],
  expected: { registerReactor: 2 },
});
