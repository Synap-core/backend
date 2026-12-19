// BENCH ONLY (lane/pglite-clone-spike nonce commits; never in a PR): one line
// per test file with its worker-side wall split (prepare, setup, import, tests).
import type { Reporter, TestModule } from "vitest/node";

export default class PglBenchReporter implements Reporter {
  onTestModuleEnd(m: TestModule) {
    const d = m.diagnostic();
    const id = m.moduleId.replace(/.*packages\/api\//, "");
    console.log(
      `PGLBENCH ${id} prepare=${Math.round(d.prepareDuration)} setup=${Math.round(d.setupDuration)} collect=${Math.round(d.collectDuration)} tests=${Math.round(d.duration)} state=${m.state()}`
    );
  }
}
