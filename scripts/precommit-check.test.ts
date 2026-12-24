/**
 * precommit-check.mjs judges the STAGED content. A merge commit stages every file the
 * other side changed; agents hit prettier-dirty files that main already carried and
 * committed merges with --no-verify. So during a merge (MERGE_HEAD present) only the
 * files the merge resolution itself produced are judged; a normal commit is judged as
 * before. Each case builds a throwaway git repo and runs the real script against it.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const SCRIPT = fileURLToPath(new URL("./precommit-check.mjs", import.meta.url));
const DIRTY = "const   x=1\n";
const CLEAN = "const x = 1;\n";
const dirs: string[] = [];

function repo() {
  const dir = mkdtempSync(join(tmpdir(), "precommit-merge-"));
  dirs.push(dir);
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@t",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@t",
    GIT_CONFIG_GLOBAL: "/dev/null",
  };
  const git = (...args: string[]) => {
    const r = spawnSync("git", args, { cwd: dir, env, encoding: "utf8" });
    return { status: r.status, out: `${r.stdout}${r.stderr}` };
  };
  const write = (f: string, text: string) => {
    mkdirSync(join(dir, f, ".."), { recursive: true });
    writeFileSync(join(dir, f), text);
  };
  const commitAll = (msg: string) => {
    git("add", "-A");
    git("commit", "-q", "-m", msg);
  };
  const hook = () =>
    spawnSync("node", [SCRIPT, "--prettier=ts"], {
      cwd: dir,
      encoding: "utf8",
    });
  git("init", "-q", "-b", "main");
  write("base.ts", CLEAN);
  commitAll("base");
  return { git, write, commitAll, hook };
}

afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("precommit-check prettier gate", () => {
  it("a normal commit with a prettier-dirty new file still fails", () => {
    const r = repo();
    r.write("new.ts", DIRTY);
    r.git("add", "-A");
    const res = r.hook();
    expect(res.status).toBe(1);
    expect(res.stderr).toContain("new.ts is not prettier-clean");
  });

  it("a merge does not judge a dirty file that the other side brought unchanged", () => {
    const r = repo();
    r.git("checkout", "-q", "-b", "feature");
    r.write("mine.ts", CLEAN);
    r.commitAll("feature work");
    r.git("checkout", "-q", "main");
    r.write("theirs.ts", DIRTY); // dirty on main, a person authored nothing in the merge
    r.commitAll("main brings a dirty file");
    r.git("checkout", "-q", "feature");
    const m = r.git("merge", "--no-commit", "--no-ff", "main");
    expect(m.status).toBe(0);
    const res = r.hook();
    expect(res.stderr).not.toContain("theirs.ts");
    expect(res.status).toBe(0);
  });

  it("a merge still judges a file the resolution itself wrote", () => {
    const r = repo();
    r.git("checkout", "-q", "-b", "feature");
    r.write("base.ts", "export const a = 1;\n");
    r.commitAll("feature edits base");
    r.git("checkout", "-q", "main");
    r.write("base.ts", "export const b = 2;\n");
    r.commitAll("main edits base");
    r.git("checkout", "-q", "feature");
    expect(r.git("merge", "--no-commit", "--no-ff", "main").status).toBe(1); // conflict
    r.write("base.ts", "export   const c=3\n"); // resolved by hand, left dirty
    r.git("add", "base.ts");
    const res = r.hook();
    expect(res.status).toBe(1);
    expect(res.stderr).toContain("base.ts is not prettier-clean");
  });
});
