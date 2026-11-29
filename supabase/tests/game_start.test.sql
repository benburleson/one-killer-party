BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET search_path TO public, extensions;
SELECT no_plan();

INSERT INTO auth.users (id, aud, role, email, is_anonymous)
SELECT ('00000000-0000-4000-8000-' || pg_catalog.lpad(n::text, 12, '0'))::uuid,
  'authenticated', 'authenticated', n || '@test.invalid', n > 1
FROM pg_catalog.generate_series(1, 12) AS n;
INSERT INTO private_mystery.published_versions
  (mystery_id, version, schema_version, digest_sha256, object_path, rule_set_id, provenance, approved_by, approval_reference)
VALUES ('synthetic-start', 'v1', 1, repeat('a',64), 'synthetic-start/v1/' || repeat('a',64) || '.json',
  'eight-role-prototype-v1', 'synthetic:test', 'test-operator', 'test');
INSERT INTO public.parties (id, host_principal_id, mystery_id, mystery_version, mystery_schema_version, mystery_digest_sha256)
VALUES ('10000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001',
  'synthetic-start', 'v1', 1, repeat('a',64));
INSERT INTO public.party_character_refs (party_id, character_id)
SELECT '10000000-0000-4000-8000-000000000001', 'role-' || n FROM pg_catalog.generate_series(1,8) AS n;
INSERT INTO public.participants (id, party_id, principal_id, display_name, assigned_character_id)
SELECT ('20000000-0000-4000-8000-' || pg_catalog.lpad(n::text,12,'0'))::uuid,
  '10000000-0000-4000-8000-000000000001',
  ('00000000-0000-4000-8000-' || pg_catalog.lpad((n+1)::text,12,'0'))::uuid, 'guest', 'role-' || n
FROM pg_catalog.generate_series(1,8) AS n;
INSERT INTO public.invitation_credentials (party_id, verifier_hash)
VALUES ('10000000-0000-4000-8000-000000000001', decode(repeat('01',32),'hex'));

SELECT ok(NOT has_table_privilege('service_role', 'public.party_phase_events', 'SELECT')
  AND NOT has_table_privilege('service_role', 'public.party_phase_events', 'INSERT')
  AND NOT has_table_privilege('service_role', 'public.party_phase_events', 'UPDATE')
  AND NOT has_table_privilege('service_role', 'public.party_phase_events', 'DELETE')
  AND NOT has_table_privilege('service_role', 'public.party_phase_events', 'TRUNCATE')
  AND NOT has_table_privilege('authenticated', 'public.party_phase_events', 'SELECT')
  AND NOT has_table_privilege('mystery_operator', 'public.party_phase_events', 'INSERT'),
  'phase event table inaccessible to runtime, browser and operator');
SELECT ok((SELECT relrowsecurity AND relforcerowsecurity FROM pg_catalog.pg_class WHERE oid = 'public.party_phase_events'::regclass),
  'phase event table has forced RLS');
SELECT ok(has_function_privilege('service_role', 'public.start_party_act_1(uuid,uuid,integer,text,text,integer,text,text[])', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.start_party_act_1(uuid,uuid,integer,text,text,integer,text,text[])', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.start_party_act_1(uuid,uuid,integer,text,text,integer,text,text[])', 'EXECUTE')
  AND NOT has_function_privilege('mystery_operator', 'public.start_party_act_1(uuid,uuid,integer,text,text,integer,text,text[])', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.get_game_start_snapshot(uuid,uuid)', 'EXECUTE')
  AND NOT has_function_privilege('mystery_operator', 'public.get_game_start_snapshot(uuid,uuid)', 'EXECUTE'),
  'only service can invoke game commands');
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000000001","role":"service_role"}', true);
SELECT throws_ok($$SELECT * FROM public.start_party_act_1(
  '00000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001',
  0, 'synthetic-start', 'v1', 1, repeat('a',64), ARRAY['role-1','role-2','role-3','role-4','role-5','role-6','role-7','role-8'])$$,
  '42501', NULL, 'authenticated browser cannot start even with a forged service-role claim');
RESET ROLE;
SELECT ok((SELECT proconfig @> ARRAY['search_path=pg_catalog'] FROM pg_catalog.pg_proc
  WHERE oid = 'public.start_party_act_1(uuid,uuid,integer,text,text,integer,text,text[])'::regprocedure),
  'start RPC has pinned search path');
SELECT is((SELECT count(*)::integer FROM public.get_game_start_snapshot(
  '00000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000001')), 0, 'non-owner has no start snapshot');
SELECT is((SELECT cardinality(character_ids) FROM public.get_game_start_snapshot(
  '00000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001')), 8, 'owner snapshot includes registered refs');
SELECT throws_ok($$INSERT INTO public.parties (host_principal_id, mystery_id, mystery_version, status, phase_started_at)
  VALUES ('00000000-0000-4000-8000-000000000001', 'blackwood-affair', 'first-playtest-placeholder-v1', 'ACT_1', now())$$,
  '23514', NULL, 'direct insertion into ACT_1 denied');
SELECT set_config('app.phase_transition', 'true', true);
SELECT throws_ok($$UPDATE public.parties SET status='ACT_1', phase_started_at=now(), version=version+1
  WHERE id='10000000-0000-4000-8000-000000000001'$$, '23514', NULL, 'set_config cannot forge transition');
SELECT is((SELECT outcome FROM public.start_party_act_1('00000000-0000-4000-8000-000000000002',
  '10000000-0000-4000-8000-000000000001',0,'synthetic-start','v1',1,repeat('a',64),
  ARRAY['role-1','role-2','role-3','role-4','role-5','role-6','role-7','role-8'])), 'unavailable', 'non-owner denied');
SELECT is((SELECT outcome FROM public.start_party_act_1('00000000-0000-4000-8000-000000000001',
  '10000000-0000-4000-8000-000000000001',1,'synthetic-start','v1',1,repeat('a',64),
  ARRAY['role-1','role-2','role-3','role-4','role-5','role-6','role-7','role-8'])), 'conflict', 'stale version denied');
SELECT is((SELECT outcome FROM public.start_party_act_1('00000000-0000-4000-8000-000000000001',
  '10000000-0000-4000-8000-000000000001',NULL,NULL,NULL,NULL,NULL,NULL)), 'unavailable', 'null version denied in lobby');
SELECT is((SELECT outcome FROM public.start_party_act_1('00000000-0000-4000-8000-000000000001',
  '10000000-0000-4000-8000-000000000001',-1,NULL,NULL,NULL,NULL,NULL)), 'unavailable', 'negative version denied in lobby');
SELECT is((SELECT outcome FROM public.start_party_act_1('00000000-0000-4000-8000-000000000001',
  '10000000-0000-4000-8000-000000000001',0,'synthetic-start','v1',1,repeat('b',64),
  ARRAY['role-1','role-2','role-3','role-4','role-5','role-6','role-7','role-8'])), 'not_ready', 'wrong pin denied');
SELECT is((SELECT outcome FROM public.start_party_act_1('00000000-0000-4000-8000-000000000001',
  '10000000-0000-4000-8000-000000000001',0,'synthetic-start','v1',1,repeat('a',64),
  ARRAY['role-1','role-2','role-3','role-4','role-5','role-6','role-7','role-9'])), 'not_ready', 'wrong roster refs denied');
UPDATE auth.users SET is_anonymous = false WHERE id='00000000-0000-4000-8000-000000000003';
SELECT is((SELECT outcome FROM public.start_party_act_1('00000000-0000-4000-8000-000000000001',
  '10000000-0000-4000-8000-000000000001',0,'synthetic-start','v1',1,repeat('a',64),
  ARRAY['role-1','role-2','role-3','role-4','role-5','role-6','role-7','role-8'])), 'not_ready', 'non-host non-anonymous participant denied');
UPDATE auth.users SET is_anonymous = true WHERE id='00000000-0000-4000-8000-000000000003';
INSERT INTO public.parties (id, host_principal_id, mystery_id, mystery_version)
VALUES ('10000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000001',
  'blackwood-affair', 'first-playtest-placeholder-v1');
SELECT is((SELECT outcome FROM public.start_party_act_1('00000000-0000-4000-8000-000000000001',
  '10000000-0000-4000-8000-000000000002',0,NULL,NULL,NULL,NULL,NULL)), 'not_ready', 'legacy party cannot start');
UPDATE public.participants SET assigned_character_id = NULL WHERE id='20000000-0000-4000-8000-000000000001';
SELECT is((SELECT outcome FROM public.start_party_act_1('00000000-0000-4000-8000-000000000001',
  '10000000-0000-4000-8000-000000000001',0,'synthetic-start','v1',1,repeat('a',64),
  ARRAY['role-1','role-2','role-3','role-4','role-5','role-6','role-7','role-8'])), 'not_ready', 'unassigned participant denied');
UPDATE public.participants SET assigned_character_id = 'role-1' WHERE id='20000000-0000-4000-8000-000000000001';
-- A redeemed recovery may legitimately restore a previously tombstoned
-- principal; the tombstone only blocks invitation-based readmission.
INSERT INTO public.removed_participants (party_id, principal_id)
VALUES ('10000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000003');

CREATE FUNCTION public.test_reject_phase_event() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'synthetic event failure' USING ERRCODE = 'P0001'; END;
$$;
CREATE TRIGGER test_reject_phase_event BEFORE INSERT ON public.party_phase_events
FOR EACH ROW EXECUTE FUNCTION public.test_reject_phase_event();
SELECT throws_ok($$SELECT * FROM public.start_party_act_1('00000000-0000-4000-8000-000000000001',
  '10000000-0000-4000-8000-000000000001',0,'synthetic-start','v1',1,repeat('a',64),
  ARRAY['role-1','role-2','role-3','role-4','role-5','role-6','role-7','role-8'])$$,
  'P0001', 'synthetic event failure', 'event failure aborts start');
DROP TRIGGER test_reject_phase_event ON public.party_phase_events;
SELECT ok((SELECT status='LOBBY' AND version=0 AND phase_started_at IS NULL FROM public.parties
  WHERE id='10000000-0000-4000-8000-000000000001')
  AND (SELECT revoked_at IS NULL FROM public.invitation_credentials WHERE party_id='10000000-0000-4000-8000-000000000001')
  AND NOT EXISTS (SELECT 1 FROM public.party_phase_events), 'failed start leaves state, invite and history unchanged');
CREATE FUNCTION public.test_reject_invite_revoke() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'synthetic invite failure' USING ERRCODE = 'P0001'; END;
$$;
CREATE TRIGGER test_reject_invite_revoke BEFORE UPDATE ON public.invitation_credentials
FOR EACH ROW EXECUTE FUNCTION public.test_reject_invite_revoke();
SELECT throws_ok($$SELECT * FROM public.start_party_act_1('00000000-0000-4000-8000-000000000001',
  '10000000-0000-4000-8000-000000000001',0,'synthetic-start','v1',1,repeat('a',64),
  ARRAY['role-1','role-2','role-3','role-4','role-5','role-6','role-7','role-8'])$$,
  'P0001', 'synthetic invite failure', 'failure after event insertion aborts start');
DROP TRIGGER test_reject_invite_revoke ON public.invitation_credentials;
SELECT ok((SELECT status='LOBBY' AND version=0 AND phase_started_at IS NULL FROM public.parties
  WHERE id='10000000-0000-4000-8000-000000000001')
  AND (SELECT revoked_at IS NULL FROM public.invitation_credentials WHERE party_id='10000000-0000-4000-8000-000000000001')
  AND NOT EXISTS (SELECT 1 FROM public.party_phase_events), 'later failure rolls back inserted event and phase');
SELECT is((SELECT outcome FROM public.start_party_act_1('00000000-0000-4000-8000-000000000001',
  '10000000-0000-4000-8000-000000000001',0,'synthetic-start','v1',1,repeat('a',64),
  ARRAY['role-1','role-2','role-3','role-4','role-5','role-6','role-7','role-8'])), 'started', 'ready roster starts');
SELECT ok((SELECT p.status='ACT_1' AND p.version=1 AND p.phase_started_at=e.occurred_at
  AND e.resulting_version=p.version FROM public.parties AS p JOIN public.party_phase_events AS e ON e.party_id=p.id
  WHERE p.id='10000000-0000-4000-8000-000000000001')
  AND (SELECT revoked_at IS NOT NULL FROM public.invitation_credentials WHERE party_id='10000000-0000-4000-8000-000000000001'),
  'state, event and invite transition atomically');
SELECT is((SELECT outcome FROM public.start_party_act_1('00000000-0000-4000-8000-000000000001',
  '10000000-0000-4000-8000-000000000001',0,NULL,NULL,NULL,NULL,NULL)), 'already_started', 'owner retry does not need storage preflight');
SELECT is((SELECT outcome FROM public.start_party_act_1('00000000-0000-4000-8000-000000000001',
  '10000000-0000-4000-8000-000000000001',NULL,NULL,NULL,NULL,NULL,NULL)), 'unavailable', 'null version denied after start');
SELECT is((SELECT outcome FROM public.start_party_act_1('00000000-0000-4000-8000-000000000001',
  '10000000-0000-4000-8000-000000000001',-1,NULL,NULL,NULL,NULL,NULL)), 'unavailable', 'negative version denied after start');
SELECT is((SELECT count(*)::integer FROM public.party_phase_events), 1, 'retry creates no event');
SELECT throws_ok($$UPDATE public.party_phase_events SET occurred_at=now()$$, '55000', NULL, 'events cannot be updated');
SELECT throws_ok($$DELETE FROM public.party_phase_events$$, '55000', NULL, 'events cannot be deleted');
SELECT throws_ok($$TRUNCATE public.party_phase_events$$, '55000', NULL, 'events cannot be truncated');
SELECT throws_ok($$DELETE FROM public.parties WHERE id='10000000-0000-4000-8000-000000000001'$$,
  '23503', NULL, 'started parties cannot be deleted and erase audit history');
SELECT throws_ok($$UPDATE public.parties SET phase_started_at=now() WHERE id='10000000-0000-4000-8000-000000000001'$$,
  '23514', NULL, 'phase timestamp immutable');
SELECT is(public.rotate_host_invite('00000000-0000-4000-8000-000000000001',
  '10000000-0000-4000-8000-000000000001',decode(repeat('02',32),'hex'),1), false, 'invite rotation denied');
SELECT is((SELECT outcome FROM public.join_party('00000000-0000-4000-8000-000000000011',
  decode(repeat('01',32),'hex'),'guest',decode(repeat('06',32),'hex'))), 'unavailable', 'invitation cannot admit after start');
SELECT is((SELECT outcome FROM public.assign_public_character('00000000-0000-4000-8000-000000000001',
  '10000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001',NULL,1,true)),
  'unavailable', 'assignment denied after start');
SELECT ok(public.initiate_participant_recovery('00000000-0000-4000-8000-000000000001',
  '10000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001',
  decode(repeat('03',32),'hex'),decode(repeat('04',32),'hex')), 'recovery issue works in ACT_1');
SELECT is((SELECT outcome FROM public.redeem_participant_recovery('00000000-0000-4000-8000-000000000010',
  decode(repeat('03',32),'hex'),decode(repeat('05',32),'hex'))), 'recovered', 'recovery works in ACT_1');
SELECT is((SELECT count(*)::integer FROM public.get_dossier_authorization_snapshot(
  '10000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002')), 0,
  'old principal loses snapshot authorization');
SELECT is((SELECT status FROM public.get_dossier_authorization_snapshot(
  '10000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000010')), 'ACT_1',
  'new principal retains active snapshot authorization');
SELECT is((SELECT count(*)::integer FROM public.get_guest_membership('00000000-0000-4000-8000-000000000010')), 0,
  'legacy lobby membership remains lobby-only');
SELECT ok((SELECT p.version=2 AND p.phase_started_at=e.occurred_at FROM public.parties p JOIN public.party_phase_events e ON e.party_id=p.id
  WHERE p.id='10000000-0000-4000-8000-000000000001'), 'recovery increments version without resetting phase');
SELECT is((SELECT party_version FROM public.start_party_act_1('00000000-0000-4000-8000-000000000001',
  '10000000-0000-4000-8000-000000000001',0,NULL,NULL,NULL,NULL,NULL)), 2, 'retry returns current canonical version after recovery');
SELECT * FROM finish();
ROLLBACK;
