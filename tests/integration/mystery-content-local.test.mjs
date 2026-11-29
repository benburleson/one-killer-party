import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { sealMysteryDefinition } from "../../src/lib/mystery-content/integrity.ts";
import { loadTrustedPublishedMystery } from "../../src/lib/mystery-content/trusted-loader-core.ts";
import { EIGHT_ROLE_PROTOTYPE_RULES } from "../../src/lib/mystery-content/validate.ts";
import { syntheticMysteryPackage } from "../unit/fixtures/synthetic-mystery-package.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const bucket = "private-mystery-packages";
const db = "supabase_db_one-killer-party";
const psqlArgs = ["psql", "-X", "-qAt", "-v", "ON_ERROR_STOP=1", "-U", "postgres", "-d", "postgres"];
const metadata = {
  provenance: "synthetic:local-integration",
  approvedBy: "local-test-operator",
  approvalReference: "issue-45",
};

function localStatus() {
  const status = JSON.parse(execFileSync("npx", ["supabase", "status", "-o", "json"], {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }));
  assert.equal(status.API_URL, "http://127.0.0.1:54321");
  assert.ok(status.ANON_KEY && status.SERVICE_ROLE_KEY && status.JWT_SECRET);
  return status;
}

function operatorToken(secret, { expiresAt } = {}) {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({
    aud: "authenticated",
    exp: expiresAt ?? now + 300,
    iat: now,
    iss: "supabase",
    role: "mystery_operator",
    sub: "00000000-0000-4000-8000-000000000001",
  })}`;
  return `${unsigned}.${createHmac("sha256", secret).update(unsigned).digest("base64url")}`;
}

function runPublisher(inputPath, status) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [
      "--experimental-strip-types",
      "scripts/publish-mystery.mjs",
      "--target", "local",
      "--input", inputPath,
      "--provenance", metadata.provenance,
      "--approved-by", metadata.approvedBy,
      "--approval-reference", metadata.approvalReference,
      "--confirm-approval",
    ], {
      cwd: root,
      env: {
        ...process.env,
        SUPABASE_URL: status.API_URL,
        SUPABASE_ANON_KEY: status.ANON_KEY,
        SUPABASE_JWT_SECRET: status.JWT_SECRET,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    child.once("error", reject);
    child.once("close", (code) => resolve({ code, stdout, stderr }));
  });
}

function queryDatabase(sql) {
  return execFileSync("docker", ["exec", db, ...psqlArgs, "-c", sql], {
    encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 5_000,
  }).trim();
}

function publicationSession(name) {
  const child = spawn("docker", [
    "exec", "-i", "-e", `PGAPPNAME=${name}`,
    "-e", "PGOPTIONS=-c statement_timeout=15000 -c idle_in_transaction_session_timeout=15000",
    db, ...psqlArgs, "-v", "VERBOSITY=verbose",
  ], { stdio: ["pipe", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
  child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
  child.stdin.on("error", () => {}); // Report premature closure via the process result.
  const done = new Promise((resolve) => {
    child.once("error", (error) => resolve({ code: null, stdout, stderr: error.message }));
    child.once("close", (code) => resolve({ code, stdout: stdout.trim(), stderr }));
  });
  return { name, input: child.stdin, output: () => stdout, done };
}

async function observePublication(probe, description) {
  const deadline = Date.now() + 8_000;
  while (Date.now() < deadline) {
    const observed = probe();
    if (observed) return observed;
    await sleep(50);
  }
  assert.fail(`Timed out waiting for ${description}`);
}

async function assertOverlappingPublications({ retries, conflicting }) {
  const id = `synthetic-race-${randomUUID()}`;
  const digest = "a".repeat(64);
  const otherDigest = "b".repeat(64);
  const objectPath = (hash) => `${id}/v1/${hash}.json`;
  queryDatabase(`INSERT INTO storage.objects (bucket_id, name) VALUES
    ('${bucket}', '${objectPath(digest)}'), ('${bucket}', '${objectPath(otherDigest)}')`);
  const publish = (hash, provenance) => `SELECT public.publish_mystery_version(
    '${id}', 'v1', 1, '${hash}', '${objectPath(hash)}', 'eight-role-prototype-v1',
    '${provenance}', 'test-operator', 'test-approval');`;
  const start = "BEGIN ISOLATION LEVEL READ COMMITTED;\nSET LOCAL ROLE mystery_operator;\n";
  const first = publicationSession(`first-${id}`);
  const contenders = Array.from({ length: retries }, (_, index) => ({
    session: publicationSession(`retry-${index}-${id}`),
    hash: digest,
  }));
  if (conflicting) contenders.push({ session: publicationSession(`conflict-${id}`), hash: otherDigest });
  const sessions = [first, ...contenders.map(({ session }) => session)];
  try {
    first.input.write(`${start}${publish(digest, "synthetic:first")}\n\\echo READY\n`);
    await observePublication(() => first.output().includes("READY\n"), "the first uncommitted publication");
    for (const { session, hash } of contenders) {
      session.input.end(`${start}${publish(hash, "synthetic:contender")}\nCOMMIT;\n`);
    }

    // Verify that each call really overlaps the uncommitted winner.
    const contenderNames = contenders.map(({ session }) => `'${session.name}'`).join(", ");
    await observePublication(() => queryDatabase(`
      SELECT count(*)
      FROM pg_catalog.pg_stat_activity AS waiter
      JOIN pg_catalog.pg_stat_activity AS winner
        ON winner.application_name = '${first.name}'
       AND winner.pid = ANY(pg_catalog.pg_blocking_pids(waiter.pid))
      WHERE waiter.application_name IN (${contenderNames});
    `) === String(contenders.length), "all contenders to block on the winner");
    first.input.end("COMMIT;\n");
    const [winner, ...outcomes] = await Promise.all(sessions.map(({ done }) => done));
    assert.equal(winner.code, 0, winner.stderr);
    assert.equal(winner.stdout, "published\nREADY");
    for (const [index, outcome] of outcomes.entries()) {
      if (contenders[index].hash === digest) {
        assert.equal(outcome.code, 0, outcome.stderr);
        assert.equal(outcome.stdout, "already_published");
      } else {
        assert.equal(outcome.code, 3, outcome.stderr);
        assert.match(outcome.stderr, /23505: mystery version conflict/);
      }
    }
    assert.equal(queryDatabase(`SELECT digest_sha256, object_path, provenance
      FROM private_mystery.published_versions WHERE mystery_id='${id}' AND version='v1'`),
    `${digest}|${objectPath(digest)}|synthetic:first`);
  } finally {
    for (const { input } of sessions) {
      if (!input.writableEnded && !input.destroyed) input.end();
    }
    await Promise.all(sessions.map(({ done }) => done));
  }
}

test("overlapping publications of one version preserve its content", async (t) => {
  const status = localStatus();
  const database = new URL(status.DB_URL);
  assert.ok(["postgres:", "postgresql:"].includes(database.protocol));
  assert.equal(database.hostname, "127.0.0.1");
  assert.equal(database.port, "54322");
  assert.equal(database.pathname, "/postgres");
  await t.test("two identical writers", () => assertOverlappingPublications({ retries: 1 }));
  await t.test("three identical writers", () => assertOverlappingPublications({ retries: 2 }));
  await t.test("identical and conflicting contenders",
    () => assertOverlappingPublications({ retries: 1, conflicting: true }));
});

test("local operator publication, exact loading, retries and browser storage denial", async (t) => {
  const status = localStatus();
  const temp = await mkdtemp(join(tmpdir(), "mystery-storage-"));
  t.after(() => rm(temp, { recursive: true, force: true }));

  const packageOne = syntheticMysteryPackage();
  packageOne.mysteryId = "synthetic-local";
  packageOne.version = "local-v1";
  const inputOne = join(temp, "package-one.json");
  await writeFile(inputOne, JSON.stringify(packageOne), { mode: 0o600 });

  const attempts = await Promise.all([
    runPublisher(inputOne, status),
    runPublisher(inputOne, status),
  ]);
  for (const attempt of attempts) {
    assert.equal(attempt.code, 0, attempt.stderr);
    assert.doesNotMatch(attempt.stdout + attempt.stderr, /SENTINEL/);
  }
  assert.ok(attempts.every(({ stdout }) => /^(published|already_published): synthetic-local\/local-v1 /m.test(stdout)));

  const runtime = createClient(status.API_URL, status.SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const store = {
    async lookup(ref) {
      const { data, error } = await runtime.rpc("get_published_mystery", {
        p_mystery_id: ref.mysteryId,
        p_version: ref.version,
        p_schema_version: ref.schemaVersion,
        p_digest_sha256: ref.digestSha256,
      });
      if (error) throw new Error("lookup failed");
      return data;
    },
    async download(path) {
      const { data, error } = await runtime.storage.from(bucket).download(path);
      if (error || !data) throw new Error("download failed");
      return new Uint8Array(await data.arrayBuffer());
    },
  };
  const firstRef = sealMysteryDefinition(packageOne, EIGHT_ROLE_PROTOTYPE_RULES).ref;
  assert.equal((await loadTrustedPublishedMystery(firstRef, store)).ok, true);

  const packageTwo = { ...packageOne, version: "local-v2" };
  const inputTwo = join(temp, "package-two.json");
  await writeFile(inputTwo, JSON.stringify(packageTwo), { mode: 0o600 });
  const secondPublication = await runPublisher(inputTwo, status);
  assert.equal(secondPublication.code, 0, secondPublication.stderr);
  const secondRef = sealMysteryDefinition(packageTwo, EIGHT_ROLE_PROTOTYPE_RULES).ref;
  assert.equal((await loadTrustedPublishedMystery(firstRef, store)).ok, true);
  assert.equal((await loadTrustedPublishedMystery(secondRef, store)).ok, true);

  const backup = { registry: new Map(), objects: new Map() };
  for (const ref of [firstRef, secondRef]) {
    const { data: registryRows, error: registryError } = await runtime.rpc("get_published_mystery", {
      p_mystery_id: ref.mysteryId,
      p_version: ref.version,
      p_schema_version: ref.schemaVersion,
      p_digest_sha256: ref.digestSha256,
    });
    assert.equal(registryError, null);
    assert.equal(registryRows.length, 1);
    const row = registryRows[0];
    const { data: object, error: objectError } = await runtime.storage.from(bucket).download(row.object_path);
    assert.equal(objectError, null);
    backup.registry.set(`${ref.mysteryId}/${ref.version}`, row);
    backup.objects.set(row.object_path, new Uint8Array(await object.arrayBuffer()));
  }
  const restoredStore = {
    async lookup(ref) {
      const row = backup.registry.get(`${ref.mysteryId}/${ref.version}`);
      return row ? [row] : [];
    },
    async download(path) {
      const bytes = backup.objects.get(path);
      if (!bytes) throw new Error("unavailable");
      return new Uint8Array(bytes);
    },
  };
  assert.equal((await loadTrustedPublishedMystery(firstRef, restoredStore)).ok, true);
  assert.equal((await loadTrustedPublishedMystery(secondRef, restoredStore)).ok, true);
  const firstPath = backup.registry.get("synthetic-local/local-v1").object_path;
  const savedFirstBytes = backup.objects.get(firstPath);
  backup.objects.delete(firstPath);
  assert.deepEqual(await loadTrustedPublishedMystery(firstRef, restoredStore), {
    ok: false,
    code: "CONTENT_UNAVAILABLE",
  });
  backup.objects.set(firstPath, savedFirstBytes);
  const secondPath = backup.registry.get("synthetic-local/local-v2").object_path;
  const savedSecondBytes = backup.objects.get(secondPath);
  backup.objects.set(secondPath, new Uint8Array([0x7b, 0x7d]));
  assert.deepEqual(await loadTrustedPublishedMystery(secondRef, restoredStore), {
    ok: false,
    code: "CONTENT_UNAVAILABLE",
  });
  backup.objects.set(secondPath, savedSecondBytes);

  const changedPackage = { ...packageOne, title: "Another synthetic title" };
  const changedPath = join(temp, "changed-package.json");
  await writeFile(changedPath, JSON.stringify(changedPackage), { mode: 0o600 });
  const conflict = await runPublisher(changedPath, status);
  assert.notEqual(conflict.code, 0);
  assert.match(conflict.stderr, /REGISTRATION_FAILED/);
  assert.doesNotMatch(conflict.stdout + conflict.stderr, /SENTINEL/);
  const changedRef = sealMysteryDefinition(changedPackage, EIGHT_ROLE_PROTOTYPE_RULES).ref;
  assert.deepEqual(await loadTrustedPublishedMystery(changedRef, store), {
    ok: false,
    code: "CONTENT_UNAVAILABLE",
  });
  assert.equal((await loadTrustedPublishedMystery(firstRef, store)).ok, true);

  const path = `${firstRef.mysteryId}/${firstRef.version}/${firstRef.digestSha256}.json`;
  const operator = createClient(status.API_URL, status.ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: "Bearer " + operatorToken(status.JWT_SECRET) } },
  });
  const operatorBuckets = await operator.storage.listBuckets();
  assert.ok(operatorBuckets.error);
  for (const [index, token] of [
    operatorToken(status.JWT_SECRET, { expiresAt: Math.floor(Date.now() / 1000) - 60 }),
    operatorToken("untrusted-local-test-secret"),
  ].entries()) {
    const untrustedOperator = createClient(status.API_URL, status.ANON_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { headers: { Authorization: "Bearer " + token } },
    });
    const denied = await untrustedOperator.storage.from(bucket).upload(
      `synthetic-local/unauthorized/attempt-${index}.json`,
      new Uint8Array([1]),
      { contentType: "application/json" },
    );
    assert.ok(denied.error);
  }
  const overwrite = await operator.storage.from(bucket).upload(path, new Uint8Array([1, 2, 3]), {
    contentType: "application/json",
    upsert: true,
  });
  assert.ok(overwrite.error);
  const operatorDelete = await operator.storage.from(bucket).remove([path]);
  assert.ok(operatorDelete.error);
  const runtimeOverwrite = await runtime.storage.from(bucket).upload(path, new Uint8Array([1, 2, 3]), {
    contentType: "application/json",
    upsert: true,
  });
  assert.ok(runtimeOverwrite.error);
  const runtimeDelete = await runtime.storage.from(bucket).remove([path]);
  assert.ok(runtimeDelete.error);
  const runtimePublish = await runtime.rpc("publish_mystery_version", {
    p_mystery_id: firstRef.mysteryId,
    p_version: firstRef.version,
    p_schema_version: firstRef.schemaVersion,
    p_digest_sha256: firstRef.digestSha256,
    p_object_path: path,
    p_rule_set_id: EIGHT_ROLE_PROTOTYPE_RULES.id,
    p_provenance: metadata.provenance,
    p_approved_by: metadata.approvedBy,
    p_approval_reference: metadata.approvalReference,
  });
  assert.ok(runtimePublish.error);
  assert.equal((await loadTrustedPublishedMystery(firstRef, store)).ok, true);

  const browser = createClient(status.API_URL, status.ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const anonymousBuckets = await browser.storage.listBuckets();
  assert.ok(anonymousBuckets.error ||
    !anonymousBuckets.data?.some(({ name }) => name === bucket));
  const anonymousAttempts = [
    browser.storage.from(bucket).list("synthetic-local"),
    browser.storage.from(bucket).download(path),
    browser.storage.from(bucket).upload("browser-attempt/blocked.json", new Uint8Array([1]), {
      contentType: "application/json",
    }),
    browser.storage.from(bucket).update(path, new Uint8Array([1]), { contentType: "application/json" }),
    browser.storage.from(bucket).remove([path]),
  ];
  const anonymousResults = await Promise.all(anonymousAttempts);
  assert.deepEqual(anonymousResults.map(({ error }) => Boolean(error)), [false, true, true, true, false]);
  assert.equal(anonymousResults[0].data.length, 0);
  assert.deepEqual(anonymousResults[4].data, []);
  const anonymousSignIn = await browser.auth.signInAnonymously();
  assert.equal(anonymousSignIn.error, null);
  const authenticatedBuckets = await browser.storage.listBuckets();
  assert.ok(authenticatedBuckets.error ||
    !authenticatedBuckets.data?.some(({ name }) => name === bucket));
  const authenticatedResults = await Promise.all([
    browser.storage.from(bucket).list("synthetic-local"),
    browser.storage.from(bucket).download(path),
    browser.storage.from(bucket).upload("browser-attempt/blocked-authenticated.json", new Uint8Array([1]), {
      contentType: "application/json",
    }),
    browser.storage.from(bucket).update(path, new Uint8Array([1]), { contentType: "application/json" }),
    browser.storage.from(bucket).remove([path]),
  ]);
  assert.deepEqual(authenticatedResults.map(({ error }) => Boolean(error)), [false, true, true, true, false]);
  assert.equal(authenticatedResults[0].data.length, 0);
  assert.deepEqual(authenticatedResults[4].data, []);

  const publishedBytes = await runtime.storage.from(bucket).download(path);
  assert.equal(publishedBytes.error, null);
  assert.equal((await loadTrustedPublishedMystery(firstRef, store)).ok, true);
  const serializedResponse = JSON.stringify({
    anonymous: anonymousResults.map(({ error }) => error?.status),
    authenticated: authenticatedResults.map(({ error }) => error?.status),
    operator: attempts.map(({ stdout }) => stdout),
  });
  assert.doesNotMatch(serializedResponse, /SENTINEL|private-item|solution narrative/i);
});
