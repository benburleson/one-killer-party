import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

// tools/dev-agent/review/run-review.sh with a fake codex: only a valid, SHA-bound output is accepted,
// one rerun on invalid output, and codex always runs with stdin closed.
const RUN = resolve("tools/dev-agent/review/run-review.sh");

const FAKE_CODEX = `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
const out = args[args.indexOf("-o") + 1];
const prompt = args[args.length - 1];
const s = /candidate_sha=([0-9a-f]{40})/.exec(prompt)[1];
const b = /base_sha=([0-9a-f]{40})/.exec(prompt)[1];
const stdin = fs.fstatSync(0), devnull = fs.statSync("/dev/null");
if (stdin.rdev !== devnull.rdev || !stdin.isCharacterDevice()) { console.error("stdin not closed"); process.exit(9); }
const count = (process.env.FAKE_COUNT && fs.existsSync(process.env.FAKE_COUNT) ? Number(fs.readFileSync(process.env.FAKE_COUNT, "utf8")) : 0) + 1;
if (process.env.FAKE_COUNT) fs.writeFileSync(process.env.FAKE_COUNT, String(count));
const mode = process.env.FAKE_MODE === "malformed-once" ? (count === 1 ? "malformed" : "approve") : process.env.FAKE_MODE;
const review = { review_type: "implementation", candidate_sha: s, base_sha: b, instructions_version: "v3",
  verdict: "approve", summary: "ok", findings: [] };
if (mode === "malformed") fs.writeFileSync(out, "not json");
else if (mode === "wrong-sha") fs.writeFileSync(out, JSON.stringify({ ...review, candidate_sha: b }));
else if (mode === "approve-with-blocker") fs.writeFileSync(out, JSON.stringify({ ...review, findings: [
  { id: "F1", severity: "high", category: "correctness", blocking: true, location: "a", evidence: "b", required_outcome: "c" }] }));
else if (mode === "missing") {}
else fs.writeFileSync(out, JSON.stringify(review));
`;

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "review-tool-"));
  const repo = join(dir, "repo");
  mkdirSync(repo);
  const git = (...a) => spawnSync("git", ["-C", repo, ...a], { encoding: "utf8" }).stdout.trim();
  git("init", "-q");
  git("config", "user.email", "test@example.test"); git("config", "user.name", "test");
  writeFileSync(join(repo, "a.txt"), "one\n"); git("add", "."); git("commit", "-qm", "base");
  const base = git("rev-parse", "HEAD");
  writeFileSync(join(repo, "a.txt"), "two\n"); git("commit", "-qam", "candidate");
  const head = git("rev-parse", "HEAD");
  const bin = join(dir, "bin"); mkdirSync(bin);
  writeFileSync(join(bin, "codex"), FAKE_CODEX); chmodSync(join(bin, "codex"), 0o755);
  const ev = join(dir, "ev"); mkdirSync(ev); writeFileSync(join(ev, "issue-1.md"), "# Issue\n");
  return { dir, repo, base, head, ev, bin };
}

function review(t, mode, round = 1) {
  const env = { ...process.env, PATH: `${t.bin}:${process.env.PATH}`, FAKE_MODE: mode,
    FAKE_COUNT: join(t.dir, `count-${round}`), REVIEW_RECORDS: join(t.dir, "records") };
  const run = spawnSync("bash", [RUN, t.repo, t.head, t.base, String(round), t.ev], { encoding: "utf8", env });
  const out = run.stdout.trim().split("\n").at(-1);
  const record = Object.fromEntries(readFileSync(join(out, "record.txt"), "utf8").trim().split("\n")
    .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]));
  return { status: run.status, record, out };
}

test("review tool accepts only valid, SHA-bound output", () => {
  const t = setup();
  try {
    const ok = review(t, "approve", 1);
    assert.equal(ok.status, 0);
    assert.equal(ok.record.valid, "yes");
    assert.equal(ok.record.verdict, "approve");
    assert.equal(ok.record.attempts, "1");
    assert.equal(ok.record.manifest_post, "match");
    assert.match(readFileSync(join(ok.out, "bundle", "diff-against-base.patch"), "utf8"), /\+two/);

    const retried = review(t, "malformed-once", 2);
    assert.equal(retried.status, 0);
    assert.equal(retried.record.attempts, "2");

    for (const [round, mode] of [[3, "malformed"], [4, "wrong-sha"], [5, "missing"], [6, "approve-with-blocker"]]) {
      const bad = review(t, mode, round);
      assert.equal(bad.status, 1, mode);
      assert.equal(bad.record.valid, "NO", mode);
      assert.equal(readFileSync(join(t.dir, `count-${round}`), "utf8"), "2", `${mode}: rerun once`);
    }

    const again = spawnSync("bash", [RUN, t.repo, t.head, t.base, "1", t.ev], {
      encoding: "utf8", env: { ...process.env, REVIEW_RECORDS: join(t.dir, "records") } });
    assert.equal(again.status, 2, "an existing record is never overwritten");
    const short = spawnSync("bash", [RUN, t.repo, t.head.slice(0, 7), t.base, "9", t.ev], { encoding: "utf8" });
    assert.equal(short.status, 2, "abbreviated SHAs are rejected");
  } finally {
    rmSync(t.dir, { recursive: true, force: true });
  }
});
