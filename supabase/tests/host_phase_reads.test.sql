BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET search_path TO public, extensions;
SELECT no_plan();

INSERT INTO auth.users (id, aud, role, email, is_anonymous)
SELECT ('10000000-0000-4000-8000-' || pg_catalog.lpad(n::text, 12, '0'))::uuid,
  'authenticated', 'authenticated', n || '@host-read.invalid', n > 1
FROM pg_catalog.generate_series(1, 10) AS n;
INSERT INTO private_mystery.published_versions
  (mystery_id, version, schema_version, digest_sha256, object_path, rule_set_id, provenance, approved_by, approval_reference)
VALUES ('read-fixture', 'v1', 1, repeat('a',64), 'read-fixture/v1/' || repeat('a',64) || '.json',
  'eight-role-prototype-v1', 'synthetic:test', 'test-operator', 'test');
INSERT INTO public.parties (id, host_principal_id, mystery_id, mystery_version, mystery_schema_version, mystery_digest_sha256)
VALUES ('20000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001',
  'read-fixture', 'v1', 1, repeat('a',64));
INSERT INTO public.parties (id, host_principal_id, mystery_id, mystery_version)
VALUES ('20000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000001',
  'blackwood-affair', 'first-playtest-placeholder-v1');
INSERT INTO public.party_character_refs (party_id, character_id)
SELECT '20000000-0000-4000-8000-000000000001', 'role-' || n FROM pg_catalog.generate_series(1,8) AS n;

SELECT ok(has_function_privilege('service_role', 'public.list_host_party_states(uuid)', 'EXECUTE')
  AND has_function_privilege('service_role', 'public.get_game_readiness_snapshot(uuid,uuid)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.list_host_party_states(uuid)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.list_host_party_states(uuid)', 'EXECUTE')
  AND NOT has_function_privilege('mystery_operator', 'public.list_host_party_states(uuid)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.get_game_readiness_snapshot(uuid,uuid)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.get_game_readiness_snapshot(uuid,uuid)', 'EXECUTE')
  AND NOT has_function_privilege('mystery_operator', 'public.get_game_readiness_snapshot(uuid,uuid)', 'EXECUTE'),
  'phase reads are service-only');
SELECT ok((SELECT proconfig @> ARRAY['search_path=pg_catalog'] FROM pg_catalog.pg_proc
  WHERE oid = 'public.get_game_readiness_snapshot(uuid,uuid)'::regprocedure)
  AND (SELECT proconfig @> ARRAY['search_path=pg_catalog'] FROM pg_catalog.pg_proc
  WHERE oid = 'public.list_host_party_states(uuid)'::regprocedure), 'read search paths pinned');
SELECT is((SELECT count(*)::integer FROM public.list_host_party_states('10000000-0000-4000-8000-000000000002')), 0,
  'foreign host cannot list');
SELECT is((SELECT count(*)::integer FROM public.get_game_readiness_snapshot(
  '10000000-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000001')), 0, 'foreign host cannot inspect readiness');
SELECT ok((SELECT status = 'LOBBY' AND phase_started_at IS NULL AND NOT roster_ready AND pin_published
  FROM public.get_game_readiness_snapshot('10000000-0000-4000-8000-000000000001',
    '20000000-0000-4000-8000-000000000001')), 'empty roster is not ready but exact pin is published');
SELECT ok((SELECT NOT pin_published FROM public.get_game_readiness_snapshot(
  '10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000002')), 'legacy pin unpublished');
INSERT INTO public.participants (id, party_id, principal_id, display_name, assigned_character_id)
SELECT ('30000000-0000-4000-8000-' || pg_catalog.lpad(n::text,12,'0'))::uuid,
  '20000000-0000-4000-8000-000000000001',
  ('10000000-0000-4000-8000-' || pg_catalog.lpad((n+1)::text,12,'0'))::uuid, 'guest', 'role-' || n
FROM pg_catalog.generate_series(1,7) AS n;
SELECT ok((SELECT NOT roster_ready FROM public.get_game_readiness_snapshot(
  '10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001')), 'seven roles incomplete');
INSERT INTO public.participants (id, party_id, principal_id, display_name, assigned_character_id)
VALUES ('30000000-0000-4000-8000-000000000008', '20000000-0000-4000-8000-000000000001',
  '10000000-0000-4000-8000-000000000001', 'host', 'role-8');
SELECT ok((SELECT roster_ready AND pin_published AND cardinality(character_ids) = 8
  FROM public.get_game_readiness_snapshot('10000000-0000-4000-8000-000000000001',
    '20000000-0000-4000-8000-000000000001')), 'playing host fills eighth slot');
UPDATE public.participants SET assigned_character_id = NULL WHERE id = '30000000-0000-4000-8000-000000000008';
SELECT ok((SELECT NOT roster_ready FROM public.get_game_readiness_snapshot(
  '10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001')), 'unassigned role incomplete');
UPDATE public.participants SET assigned_character_id = 'role-8' WHERE id = '30000000-0000-4000-8000-000000000008';
UPDATE auth.users SET is_anonymous = false WHERE id = '10000000-0000-4000-8000-000000000002';
SELECT ok((SELECT NOT roster_ready FROM public.get_game_readiness_snapshot(
  '10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001')), 'nonanonymous guest ineligible');
UPDATE auth.users SET is_anonymous = true WHERE id = '10000000-0000-4000-8000-000000000002';
SELECT is((SELECT outcome FROM public.start_party_act_1('10000000-0000-4000-8000-000000000001',
  '20000000-0000-4000-8000-000000000001', 0, 'read-fixture', 'v1', 1, repeat('a',64),
  ARRAY['role-1','role-2','role-3','role-4','role-5','role-6','role-7','role-8'])), 'started', 'trusted fixture starts');
SELECT ok((SELECT status = 'ACT_1' AND phase_started_at IS NOT NULL AND version = 1
  FROM public.list_host_party_states('10000000-0000-4000-8000-000000000001')
  WHERE party_id = '20000000-0000-4000-8000-000000000001'), 'list reports committed phase and time');
SELECT ok((SELECT status = 'ACT_1' AND phase_started_at IS NOT NULL AND party_version = 1 AND roster_ready
  FROM public.get_game_readiness_snapshot('10000000-0000-4000-8000-000000000001',
    '20000000-0000-4000-8000-000000000001')), 'readiness snapshot reports committed phase and roster');

SELECT * FROM finish();
ROLLBACK;
