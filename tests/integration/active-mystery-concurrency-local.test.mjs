import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { test } from "node:test";

const container = "supabase_db_one-killer-party";
const psql = (sql) => execFileSync("docker", [
  "exec", container, "psql", "-X", "-A", "-t", "-v", "ON_ERROR_STOP=1",
  "-U", "postgres", "-d", "postgres", "-c", sql,
], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test("creation serializes activation updates for absent and present snapshots", async () => {
  const status = JSON.parse(execFileSync("npx", ["supabase", "status", "-o", "json"], {
    encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
  }));
  assert.equal(status.API_URL, "http://127.0.0.1:54321");
  assert.match(status.DB_URL, /^postgres(?:ql)?:\/\/[^@]+@127\.0\.0\.1:54322\/postgres$/);
  const id = `synthetic-${randomUUID()}`;
  const host = randomUUID();
  const digest = "d".repeat(64);
  psql(`INSERT INTO auth.users (id,aud,role,email) VALUES ('${host}','authenticated','authenticated','${host}@test.invalid');
    INSERT INTO private_mystery.published_versions (mystery_id,version,schema_version,digest_sha256,object_path,rule_set_id,provenance,approved_by,approval_reference)
    VALUES ('${id}','v1',1,'${digest}','${id}/v1/${digest}.json','eight-role-prototype-v1','synthetic:test','test-operator','test');
    CREATE FUNCTION private_mystery.test_delay_creation() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN PERFORM pg_catalog.pg_sleep(3); RETURN NEW; END $$;
    CREATE TRIGGER test_delay_creation BEFORE INSERT ON public.parties FOR EACH ROW EXECUTE FUNCTION private_mystery.test_delay_creation();`);
  try {
    for (const active of [false, true]) {
      psql(active
        ? `UPDATE private_mystery.active_version SET mystery_id='${id}',version='v1',schema_version=1,digest_sha256='${digest}' WHERE singleton`
        : "UPDATE private_mystery.active_version SET mystery_id=NULL,version=NULL,schema_version=NULL,digest_sha256=NULL WHERE singleton");
      const party = randomUUID();
      const verifier = createHash("sha256").update(party).digest("hex");
      const app = `test-active-${randomUUID()}`;
      const creation = spawn("docker", ["exec", "-e", `PGAPPNAME=${app}`, container, "psql", "-X", "-A", "-t",
        "-v", "ON_ERROR_STOP=1", "-U", "postgres", "-d", "postgres", "-c",
        `SELECT * FROM public.create_pinned_host_party('${host}','${party}',decode('${verifier}','hex'),
         ${active ? `'${id}','v1',1,'${digest}',ARRAY['role-1','role-2','role-3','role-4','role-5','role-6','role-7','role-8']` : "NULL,NULL,NULL,NULL,NULL"})`,
      ], { stdio: ["ignore", "pipe", "pipe"] });
      const done = new Promise((resolve, reject) => {
        creation.once("error", reject);
        creation.once("close", (code) => code === 0 ? resolve() : reject(new Error("creation failed")));
      });
      let sleeping = false;
      for (let attempt = 0; attempt < 30; attempt++) {
        if (psql(`SELECT count(*) FROM pg_catalog.pg_stat_activity WHERE application_name='${app}' AND wait_event='PgSleep'`) === "1") {
          sleeping = true;
          break;
        }
        await sleep(50);
      }
      assert.equal(sleeping, true, "creation reached delayed insert while holding the pointer lock");
      const start = Date.now();
      psql(active
        ? "UPDATE private_mystery.active_version SET mystery_id=NULL,version=NULL,schema_version=NULL,digest_sha256=NULL WHERE singleton"
        : `UPDATE private_mystery.active_version SET mystery_id='${id}',version='v1',schema_version=1,digest_sha256='${digest}' WHERE singleton`);
      assert.ok(Date.now() - start >= 500, "activation waited for creation's transaction");
      await done;
      assert.equal(psql(`SELECT mystery_id FROM public.parties WHERE id='${party}'`),
        active ? id : "blackwood-affair");
    }
  } finally {
    psql("DROP TRIGGER IF EXISTS test_delay_creation ON public.parties; DROP FUNCTION IF EXISTS private_mystery.test_delay_creation(); UPDATE private_mystery.active_version SET mystery_id=NULL,version=NULL,schema_version=NULL,digest_sha256=NULL WHERE singleton");
  }
});

test("start serializes roster mutations, recovery, and duplicate commands", async () => {
        const status = JSON.parse(execFileSync("npx", ["supabase", "status", "-o", "json"], {
          encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
        }));
        assert.equal(status.API_URL, "http://127.0.0.1:54321");
        assert.match(status.DB_URL, /^postgres(?:ql)?:\/\/[^@]+@127\.0\.0\.1:54322\/postgres$/);
        const host = randomUUID();
        const guests = Array.from({ length: 10 }, () => randomUUID());
        const mystery = `synthetic-${randomUUID()}`;
        const digest = "f".repeat(64);
        const refs = Array.from({ length: 8 }, (_, i) => `role-${i + 1}`);
        const refsSql = `ARRAY[${refs.map((id) => `'${id}'`).join(",")}]`;
        psql(`INSERT INTO auth.users (id,aud,role,email,is_anonymous) VALUES
          ('${host}','authenticated','authenticated','${host}@test.invalid',false),
          ${guests.map((id) => `('${id}','authenticated','authenticated','${id}@test.invalid',true)`).join(",")};
          INSERT INTO private_mystery.published_versions (mystery_id,version,schema_version,digest_sha256,object_path,rule_set_id,provenance,approved_by,approval_reference)
          VALUES ('${mystery}','v1',1,'${digest}','${mystery}/v1/${digest}.json','eight-role-prototype-v1','synthetic:test','test-operator','test');`);
        const hash = () => createHash("sha256").update(randomUUID()).digest("hex");
        const party = (count = 8) => {
          const id = randomUUID();
          const participants = Array.from({ length: count }, () => randomUUID());
          const invite = hash();
          psql(`INSERT INTO public.parties (id,host_principal_id,mystery_id,mystery_version,mystery_schema_version,mystery_digest_sha256)
            VALUES ('${id}','${host}','${mystery}','v1',1,'${digest}');
            INSERT INTO public.party_character_refs (party_id,character_id) SELECT '${id}', unnest(${refsSql});
            INSERT INTO public.participants (id,party_id,principal_id,display_name,assigned_character_id) VALUES
            ${participants.map((pid, i) => `('${pid}','${id}','${guests[i]}','guest','${refs[i]}')`).join(",")};
            INSERT INTO public.invitation_credentials (party_id,verifier_hash) VALUES ('${id}',decode('${invite}','hex'));`);
          return { id, participants, invite };
        };
        const start = (id) => `SELECT outcome FROM public.start_party_act_1('${host}','${id}',0,'${mystery}','v1',1,'${digest}',${refsSql})`;
        const assign = (p) => `SELECT outcome FROM public.assign_public_character('${host}','${p.id}','${p.participants[0]}',NULL,0,true)`;
        const remove = (p) => `SELECT public.remove_host_participant('${host}','${p.id}','${p.participants[0]}')`;
        const join = (p) => `SELECT outcome FROM public.join_party('${guests[9]}',decode('${p.invite}','hex'),'new guest',decode('${hash()}','hex'))`;
        const recovery = (p) => {
          const token = hash();
          assert.equal(psql(`SELECT public.initiate_participant_recovery('${host}','${p.id}','${p.participants[0]}',decode('${token}','hex'),decode('${hash()}','hex'))`), "t");
          return `SELECT outcome FROM public.redeem_participant_recovery('${guests[8]}',decode('${token}','hex'),decode('${hash()}','hex'))`;
        };
        const run = (sql, app) => spawn("docker", ["exec", "-i", "-e", `PGAPPNAME=${app}`, container, "psql",
          "-X", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1", "-U", "postgres", "-d", "postgres"],
        { stdio: ["pipe", "pipe", "pipe"] });
        const collect = (proc) => {
          let output = "";
          let errors = "";
          proc.stdout.on("data", (chunk) => { output += chunk; });
          proc.stderr.on("data", (chunk) => { errors += chunk; });
          const done = new Promise((resolve, reject) => {
            proc.once("error", reject);
            proc.once("close", (code) => code === 0 ? resolve(output.trim()) : reject(new Error(`psql exited ${code}: ${errors}`)));
          });
          return { done, output: () => output };
        };
        const waitFor = async (predicate, label) => {
          for (let attempt = 0; attempt < 100; attempt++) {
            if (predicate()) return;
            await sleep(50);
          }
          throw new Error(`timed out waiting for ${label}`);
        };
        const race = async (p, firstSql, secondSql, firstOutcome, secondOutcome) => {
          const first = run(firstSql, `test-first-${randomUUID()}`);
          const firstResult = collect(first);
          let second;
          try {
            first.stdin.write(`BEGIN;\n${firstSql};\n\\echo FIRST_READY\n`);
            await waitFor(() => firstResult.output().includes("FIRST_READY"), "first transaction holding party lock");
            const app = `test-second-${randomUUID()}`;
            second = run(secondSql, app);
            const secondResult = collect(second);
            second.stdin.end(`${secondSql};\n`);
            await waitFor(() => psql(`SELECT count(*) FROM pg_catalog.pg_stat_activity WHERE application_name='${app}' AND wait_event_type='Lock'`) === "1",
              "second transaction blocked on party");
            const independent = party();
            assert.equal(psql(start(independent.id)), "started", "unrelated party progresses while lock is held");
            first.stdin.end("COMMIT;\n");
            const [a, b] = await Promise.all([firstResult.done, secondResult.done]);
            assert.equal(a.split("\n")[0], firstOutcome);
            assert.equal(b, secondOutcome);
            assert.ok(Number(psql(`SELECT count(*) FROM public.party_phase_events WHERE party_id='${p.id}'`)) <= 1);
          } finally {
            if (!first.stdin.destroyed) first.stdin.end("ROLLBACK;\n");
            if (second && !second.stdin.destroyed) second.stdin.end();
          }
        };
        for (const kind of ["assign", "remove", "recovery", "join", "duplicate"]) {
          for (const startFirst of [true, false]) {
            const p = party(kind === "join" && !startFirst ? 7 : 8);
            const mutation = kind === "assign" ? assign(p) : kind === "remove" ? remove(p)
              : kind === "recovery" ? recovery(p) : kind === "join" ? join(p) : start(p.id);
            const mutationFirst = { assign: "changed", remove: "t", recovery: "recovered", join: "joined", duplicate: "started" }[kind];
            const mutationAfter = { assign: "unavailable", remove: "f", recovery: "recovered", join: "unavailable", duplicate: "already_started" }[kind];
            const startAfter = kind === "duplicate" ? "already_started" : "conflict";
            await race(p, startFirst ? start(p.id) : mutation, startFirst ? mutation : start(p.id),
              startFirst ? "started" : mutationFirst, startFirst ? mutationAfter : startAfter);
            const row = psql(`SELECT status || '|' || version || '|' || (SELECT count(*) FROM public.party_phase_events WHERE party_id='${p.id}')
              FROM public.parties WHERE id='${p.id}'`);
            assert.equal(row, startFirst
              ? `ACT_1|${kind === "recovery" ? 2 : 1}|1`
              : kind === "duplicate" ? "ACT_1|1|1" : "LOBBY|1|0");
          }
        }
        for (const joinFirst of [true, false]) {
          const p = party(7);
          const bucket = hash();
          const admission = `SELECT outcome FROM public.join_party('${guests[9]}',decode('${p.invite}','hex'),'new guest',decode('${bucket}','hex'))`;
          const issue = `SELECT public.initiate_participant_recovery('${host}','${p.id}','${p.participants[0]}',decode('${hash()}','hex'),decode('${bucket}','hex'))`;
          await race(p, joinFirst ? admission : issue, joinFirst ? issue : admission,
            joinFirst ? "joined" : "t", joinFirst ? "t" : "joined");
        }
});
