import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

// tools/dev-agent/review with fake codex and gh binaries: only a schema-valid, SHA-bound output is accepted,
// invalid output is rerun once and never approves, codex runs with stdin closed, records are reserved atomically,
// and review-pr.sh keeps reviews separate from publication.
const TOOL = resolve("tools/dev-agent/review");

const FAKE_CODEX = `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
const out = args[args.indexOf("-o") + 1];
const prompt = args[args.length - 1];
const s = /candidate_sha=([0-9a-f]{40})/.exec(prompt)[1];
const b = /base_sha=([0-9a-f]{40})/.exec(prompt)[1];
const stdin = fs.fstatSync(0), devnull = fs.statSync("/dev/null");
if (stdin.rdev !== devnull.rdev || !stdin.isCharacterDevice()) { console.error("stdin not closed"); process.exit(9); }
const countFile = process.env.FAKE_COUNT;
const count = (countFile && fs.existsSync(countFile) ? Number(fs.readFileSync(countFile, "utf8")) : 0) + 1;
if (countFile) fs.writeFileSync(countFile, String(count));
if (process.env.FAKE_SLEEP) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(process.env.FAKE_SLEEP));
const mode = process.env.FAKE_MODE === "malformed-once" ? (count === 1 ? "malformed" : "approve") : process.env.FAKE_MODE;
const finding = { id: "F1", severity: "high", category: "correctness", blocking: true, location: "a", evidence: "b", required_outcome: "c" };
const review = { review_type: "implementation", candidate_sha: s, base_sha: b, instructions_version: "v3",
  verdict: "approve", summary: "ok", findings: [] };
const outputs = {
  approve: review,
  "changes-required": { ...review, verdict: "changes_required", findings: [finding] },
  "wrong-sha": { ...review, candidate_sha: b },
  "approve-with-blocker": { ...review, findings: [finding] },
  "no-summary": (({ summary, ...rest }) => rest)(review),
  "empty-finding": { ...review, findings: [{}] },
  "wrong-type": { ...review, verdict: "changes_required", findings: [{ ...finding, blocking: "yes" }] },
  "extra-key": { ...review, extra: true },
};
if (mode === "malformed") fs.writeFileSync(out, "not json");
else if (mode === "two-documents") fs.writeFileSync(out, JSON.stringify(review) + JSON.stringify(review));
else if (mode !== "missing") fs.writeFileSync(out, JSON.stringify(outputs[mode]));
`;

// Minimal gh: PR head from a file, completed CI, one linked issue; comment/status calls are logged and can fail.
const FAKE_GH = `#!/usr/bin/env node
const fs = require("node:fs");
const { spawnSync } = require("node:child_process");
const d = process.env.FAKE_GH_DIR, a = process.argv.slice(2), log = (l) => fs.appendFileSync(d + "/calls", l + "\\n");
const head = fs.readFileSync(d + "/head", "utf8").trim();
const jq = a.includes("--jq") ? a[a.indexOf("--jq") + 1] : "";
if (a[0] === "pr" && a[1] === "view") {
  if (jq === ".headRefOid") console.log(head);
  else console.log(JSON.stringify({ state: "OPEN", headRefOid: head, baseRefName: "main", body: "Fixes #3", closingIssuesReferences: [] }));
} else if (a[0] === "run" && a[1] === "list") console.log(JSON.stringify({ databaseId: 1, status: "completed", conclusion: "success" }));
else if (a[0] === "run" && a[1] === "view") console.log(JSON.stringify({ conclusion: "success", databaseId: 1, headSha: head, jobs: [] }));
else if (a[0] === "issue" && a[1] === "view") console.log("# Issue #3: t\\n\\nbody");
else if (a[0] === "pr" && a[1] === "comment") {
  // fail-after-comment: GitHub accepted the comment but the client saw an error.
  fs.appendFileSync(d + "/bodies", JSON.stringify({ user: { login: "okp-agent" }, body: fs.readFileSync(a[a.indexOf("--body-file") + 1], "utf8") }) + "\\n");
  log("comment " + head);
  if (fs.existsSync(d + "/fail-after-comment")) { fs.rmSync(d + "/fail-after-comment"); process.exit(1); }
} else if (a[0] === "api" && a[1] === "user") console.log("okp-agent");
else if (a[0] === "api" && a[1].endsWith("/comments")) {   // real jq over stored comments, like gh --jq
  const all = fs.existsSync(d + "/bodies") ? fs.readFileSync(d + "/bodies", "utf8").trim().split("\\n").map((l) => JSON.parse(l)) : [];
  process.stdout.write(spawnSync("jq", ["-r", jq], { input: JSON.stringify(all), encoding: "utf8" }).stdout);
} else if (a[0] === "api") { if (fs.existsSync(d + "/fail-status")) process.exit(1); log("status " + a.find((x) => x.startsWith("state=")) + " " + head); }
else { console.error("unexpected gh " + a.join(" ")); process.exit(2); }
`;

function sh(cwd, cmd, args) {
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "review-tool-"));
  const work = join(dir, "work"), upstream = join(dir, "upstream.git"), repo = join(dir, "repo");
  mkdirSync(work);
  sh(work, "git", ["init", "-q", "-b", "main"]);
  sh(work, "git", ["config", "user.email", "test@example.test"]); sh(work, "git", ["config", "user.name", "test"]);
  writeFileSync(join(work, "a.txt"), "one\n"); sh(work, "git", ["add", "."]); sh(work, "git", ["commit", "-qm", "base"]);
  const base = sh(work, "git", ["rev-parse", "HEAD"]);
  sh(dir, "git", ["init", "-q", "--bare", upstream]);
  sh(work, "git", ["push", "-q", upstream, "main"]);
  sh(dir, "git", ["clone", "-q", "-o", "upstream", upstream, repo]);
  const bin = join(dir, "bin"); mkdirSync(bin);
  writeFileSync(join(bin, "codex"), FAKE_CODEX); chmodSync(join(bin, "codex"), 0o755);
  writeFileSync(join(bin, "gh"), FAKE_GH); chmodSync(join(bin, "gh"), 0o755);
  const gh = join(dir, "gh"); mkdirSync(gh); writeFileSync(join(gh, "calls"), "");
  const ev = join(dir, "ev"); mkdirSync(ev); writeFileSync(join(ev, "issue-1.md"), "# Issue\n");
  let n = 0;
  const commit = () => {   // new PR head, published as refs/pull/7/head
    writeFileSync(join(work, "a.txt"), `change ${++n}\n`); sh(work, "git", ["commit", "-qam", `c${n}`]);
    const head = sh(work, "git", ["rev-parse", "HEAD"]);
    for (const pr of [7, 8]) sh(work, "git", ["push", "-qf", upstream, `${head}:refs/pull/${pr}/head`]);
    writeFileSync(join(gh, "head"), head);
    return head;
  };
  return { dir, work, repo, base, bin, gh, ev, commit };
}

function record(out) {
  return Object.fromEntries(readFileSync(join(out, "record.txt"), "utf8").trim().split("\n")
    .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]));
}

function runReview(t, head, mode, round, extra = {}) {
  const env = { ...process.env, PATH: `${t.bin}:${process.env.PATH}`, FAKE_MODE: mode,
    FAKE_COUNT: join(t.dir, `count-${round}`), REVIEW_RECORDS: join(t.dir, "records"), ...extra };
  const r = spawnSync("bash", [join(TOOL, "run-review.sh"), t.work, head, t.base, String(round), t.ev], { encoding: "utf8", env });
  const out = r.stdout.trim().split("\n").at(-1);
  return { status: r.status, out, record: existsSync(join(out, "record.txt")) ? record(out) : {} };
}

function reviewPr(t, mode, extra = {}, pr = "7") {
  const env = { ...process.env, PATH: `${t.bin}:${process.env.PATH}`, FAKE_MODE: mode, FAKE_COUNT: join(t.dir, "count-pr"),
    FAKE_GH_DIR: t.gh, REVIEW_STATE: join(t.dir, "state"), REVIEW_REPO: t.repo, ...extra };
  return spawnSync("bash", [join(TOOL, "review-pr.sh"), pr], { encoding: "utf8", env });
}
const stateOf = (t) => join(t.dir, "state", "repos", readdirSync(join(t.dir, "state", "repos"))
  .find((d) => d.endsWith("_upstream")));
const calls = (t) => readFileSync(join(t.gh, "calls"), "utf8").trim().split("\n").filter(Boolean);
const codexRuns = (t) => (existsSync(join(t.dir, "count-pr")) ? Number(readFileSync(join(t.dir, "count-pr"), "utf8")) : 0);

test("run-review accepts only schema-valid, SHA-bound output", () => {
  const t = setup();
  try {
    const head = t.commit();
    const ok = runReview(t, head, "approve", 1);
    assert.equal(ok.status, 0);
    assert.equal(ok.record.valid, "yes");
    assert.equal(ok.record.attempts, "1");
    assert.equal(ok.record.manifest_post, "match");
    assert.match(readFileSync(join(ok.out, "bundle", "diff-against-base.patch"), "utf8"), /\+change 1/);

    const retried = runReview(t, head, "malformed-once", 2);
    assert.equal(retried.status, 0);
    assert.equal(retried.record.attempts, "2");

    const invalid = ["malformed", "wrong-sha", "missing", "approve-with-blocker", "no-summary", "empty-finding",
      "wrong-type", "extra-key", "two-documents"];
    invalid.forEach((mode, i) => {
      const bad = runReview(t, head, mode, 10 + i);
      assert.equal(bad.status, 1, mode);
      assert.equal(bad.record.valid, "NO", mode);
      assert.equal(readFileSync(join(t.dir, `count-${10 + i}`), "utf8"), "2", `${mode}: rerun once`);
    });

    assert.equal(runReview(t, head, "approve", 1).status, 2, "an existing record is never overwritten");
    assert.equal(runReview(t, head.slice(0, 7), "approve", 30).status, 2, "abbreviated SHAs are rejected");

    // Two simultaneous invocations for the same record: exactly one reserves it.
    const both = spawnSync("bash", ["-c", [
      `{ date +%s.%N; "$1" "$2" "$3" "$4" 40 "$5"; s=$?; date +%s.%N; exit $s; } > "$6/c1.out" 2> "$6/c1.err" & p1=$!`,
      `{ date +%s.%N; "$1" "$2" "$3" "$4" 40 "$5"; s=$?; date +%s.%N; exit $s; } > "$6/c2.out" 2> "$6/c2.err" & p2=$!`,
      `wait $p1; a=$?; wait $p2; echo "$a $?"`].join("\n"),
      "_", join(TOOL, "run-review.sh"), t.work, head, t.base, t.ev, t.dir], { encoding: "utf8",
      env: { ...process.env, PATH: `${t.bin}:${process.env.PATH}`, FAKE_MODE: "approve", FAKE_SLEEP: "500",
        REVIEW_RECORDS: join(t.dir, "records") } });
    const r40 = join(t.dir, "records", `${head}-r40`);
    const detail = ["c1.out", "c1.err", "c2.out", "c2.err"].map((f) => `${f}: ${readFileSync(join(t.dir, f), "utf8")}`)
      .concat(existsSync(r40) ? [`r40: ${readdirSync(r40).join(",")}`, `record: ${readFileSync(join(r40, "record.txt"), "utf8")}`] : [])
      .join("\n");
    assert.deepEqual(both.stdout.trim().split(" ").sort(), ["0", "2"], `${both.stderr}\n${detail}`);
  } finally {
    rmSync(t.dir, { recursive: true, force: true });
  }
});

test("run-review snapshots the exact tree regardless of candidate .gitattributes", () => {
  const t = setup();
  try {
    writeFileSync(join(t.work, ".gitattributes"), "hidden.txt export-ignore\nsubst.txt export-subst\ncrlf.txt text eol=crlf\n");
    writeFileSync(join(t.work, "crlf.txt"), "line one\nline two\n");
    writeFileSync(join(t.work, "café.txt"), "non-ASCII path\n");
    writeFileSync(join(t.work, "new\nline.txt"), "embedded newline in path\n");
    writeFileSync(join(t.work, "hidden.txt"), "reviewer must see this\n");
    writeFileSync(join(t.work, "subst.txt"), "$Format:%H$\n");
    sh(t.work, "git", ["add", "."]); sh(t.work, "git", ["commit", "-qm", "attributes"]);
    const head = sh(t.work, "git", ["rev-parse", "HEAD"]);
    const r = runReview(t, head, "approve", 1);
    assert.equal(r.status, 0);
    assert.equal(r.record.snapshot_tree_check, "match");
    const files = readFileSync(join(r.out, "snap-files.z"), "utf8").split("\0").filter(Boolean).sort();
    for (const name of ["hidden.txt", "subst.txt", "crlf.txt", "café.txt", "new\nline.txt"]) {
      assert.ok(files.some((f) => f.endsWith(` ${name}`)), name);
    }
    assert.deepEqual(files, readFileSync(join(r.out, "tree-files.z"), "utf8").split("\0").filter(Boolean).sort(),
      "every blob byte-identical: no substitution or eol conversion");
  } finally {
    rmSync(t.dir, { recursive: true, force: true });
  }
});

test("review-pr separates reviews from publication", () => {
  const t = setup();
  try {
    const h1 = t.commit();
    const dry = reviewPr(t, "approve", { REVIEW_DRY_RUN: "1" });
    assert.equal(dry.status, 0, dry.stderr);
    assert.match(dry.stdout, /DRY RUN status=success/);
    assert.deepEqual(calls(t), [], "a dry run posts nothing");

    const real = reviewPr(t, "approve");
    assert.equal(real.status, 0, real.stderr);
    assert.deepEqual(calls(t), [`comment ${h1}`, `status state=success ${h1}`], "a dry run does not consume the real round");
    assert.equal(reviewPr(t, "approve").status, 2, "a posted head is not reviewed twice");

    // An invalid round does not stop the next one, and the next round is told about it.
    const h2 = t.commit();
    assert.equal(reviewPr(t, "missing").status, 0);
    assert.equal(calls(t).at(-1), `status state=failure ${h2}`);
    const h3 = t.commit();
    assert.equal(reviewPr(t, "changes-required").status, 0);
    assert.equal(calls(t).at(-1), `status state=failure ${h3}`);
    const r3 = readFileSync(join(stateOf(t), "pr-7.log"), "utf8").trim().split("\n")[2].split(" ")[2];
    assert.deepEqual(readdirSync(join(r3, "bundle", "previous-rounds")).sort(), ["round-1.json", "round-2-invalid.txt"]);
    assert.ok(existsSync(join(r3, "bundle", "issue-3.md")));

    // Bound of 3 rounds; an owner-authorized extra round with a failed status post resumes without re-review.
    const h4 = t.commit();
    assert.equal(reviewPr(t, "approve").status, 4);
    writeFileSync(join(t.gh, "fail-status"), "");
    const runs = codexRuns(t);
    assert.notEqual(reviewPr(t, "approve", { REVIEW_EXTRA_ROUND: "1" }).status, 0);
    rmSync(join(t.gh, "fail-status"));
    assert.equal(reviewPr(t, "approve").status, 0);
    assert.equal(codexRuns(t), runs + 1, "publication resumed without another review");
    assert.deepEqual(calls(t).slice(-2), [`comment ${h4}`, `status state=success ${h4}`], "no duplicate comment");

    // An ambiguous comment failure (accepted remotely) is reconciled by its marker: no duplicate comment.
    const h5 = t.commit();
    writeFileSync(join(t.gh, "fail-after-comment"), "");
    assert.notEqual(reviewPr(t, "approve", { REVIEW_EXTRA_ROUND: "1" }).status, 0);
    assert.equal(reviewPr(t, "approve").status, 0);
    assert.deepEqual(calls(t).slice(-2), [`comment ${h5}`, `status state=success ${h5}`]);

    // Another PR with the same head SHA is reviewed independently.
    const other = reviewPr(t, "approve", {}, "8");
    assert.equal(other.status, 0, other.stderr);
    assert.equal(readFileSync(join(stateOf(t), "pr-8.log"), "utf8").trim().split(" ")[2].includes("/pr-8/"), true);

    // A marker comment from anyone else does not suppress the real review comment.
    const h6 = t.commit();
    writeFileSync(join(t.gh, "bodies"), readFileSync(join(t.gh, "bodies"), "utf8") + JSON.stringify(
      { user: { login: "someone-else" }, body: `<!-- codex-review pr=7 sha=${h6} round=6 -->` }) + "\n");
    assert.equal(reviewPr(t, "approve", { REVIEW_EXTRA_ROUND: "1" }).status, 0);
    assert.deepEqual(calls(t).slice(-2), [`comment ${h6}`, `status state=success ${h6}`]);

    // A second upstream repository with the same PR number and state directory has its own history.
    const repo2 = join(t.dir, "repo2");
    sh(t.dir, "git", ["clone", "-q", "--bare", join(t.dir, "upstream.git"), join(t.dir, "upstream2.git")]);
    sh(t.work, "git", ["push", "-qf", join(t.dir, "upstream2.git"), `${h6}:refs/pull/7/head`]);
    sh(t.dir, "git", ["clone", "-q", "-o", "upstream", join(t.dir, "upstream2.git"), repo2]);
    const second = reviewPr(t, "approve", { REVIEW_REPO: repo2 });
    assert.equal(second.status, 0, second.stderr);
    assert.equal(readdirSync(join(t.dir, "state", "repos")).length, 2);

    // A held lock blocks a concurrent invocation.
    writeFileSync(join(stateOf(t), "pr-7.lock"), "12345\n");
    t.commit();
    assert.equal(reviewPr(t, "approve", { REVIEW_EXTRA_ROUND: "1" }).status, 6);
  } finally {
    rmSync(t.dir, { recursive: true, force: true });
  }
});
