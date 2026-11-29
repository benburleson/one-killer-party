BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET search_path TO public, extensions;
SELECT no_plan();

INSERT INTO auth.users (id, aud, role, email, is_anonymous) VALUES
  ('00000000-0000-4000-8000-000000000801', 'authenticated', 'authenticated', 'snapshot-host@test.invalid', false),
  ('00000000-0000-4000-8000-000000000802', 'authenticated', 'authenticated', 'snapshot-guest@test.invalid', true),
  ('00000000-0000-4000-8000-000000000803', 'authenticated', 'authenticated', 'snapshot-recovered@test.invalid', true),
  ('00000000-0000-4000-8000-000000000804', 'authenticated', 'authenticated', 'snapshot-other@test.invalid', true);
INSERT INTO private_mystery.published_versions
  (mystery_id, version, schema_version, digest_sha256, object_path, rule_set_id, provenance, approved_by, approval_reference)
VALUES ('synthetic-snapshot', 'v1', 1, repeat('a',64), 'synthetic-snapshot/v1/' || repeat('a',64) || '.json',
  'eight-role-prototype-v1', 'synthetic:test', 'test-operator', 'test');
INSERT INTO public.parties (id, host_principal_id, mystery_id, mystery_version, mystery_schema_version, mystery_digest_sha256, version)
VALUES ('10000000-0000-4000-8000-000000000801', '00000000-0000-4000-8000-000000000801',
  'synthetic-snapshot', 'v1', 1, repeat('a',64), 7);
INSERT INTO public.parties (id, host_principal_id, mystery_id, mystery_version)
VALUES ('10000000-0000-4000-8000-000000000802', '00000000-0000-4000-8000-000000000801',
  'blackwood-affair', 'first-playtest-placeholder-v1');
INSERT INTO public.party_character_refs (party_id, character_id) VALUES
  ('10000000-0000-4000-8000-000000000801', 'role-1'),
  ('10000000-0000-4000-8000-000000000801', 'role-2');
INSERT INTO public.participants (id, party_id, principal_id, display_name, assigned_character_id)
VALUES ('20000000-0000-4000-8000-000000000801', '10000000-0000-4000-8000-000000000801',
  '00000000-0000-4000-8000-000000000802', 'Guest', 'role-1');

SELECT ok(has_function_privilege('service_role', 'public.get_gameplay_authorization_snapshot(uuid,uuid)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.get_gameplay_authorization_snapshot(uuid,uuid)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.get_gameplay_authorization_snapshot(uuid,uuid)', 'EXECUTE')
  AND NOT has_function_privilege('mystery_operator', 'public.get_gameplay_authorization_snapshot(uuid,uuid)', 'EXECUTE')
  AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc AS p,
    pg_catalog.aclexplode(COALESCE(p.proacl, pg_catalog.acldefault('f', p.proowner))) AS a
    WHERE p.oid = 'public.get_gameplay_authorization_snapshot(uuid,uuid)'::regprocedure
      AND a.grantee = 0 AND a.privilege_type = 'EXECUTE'),
  'only service role has runtime execute privilege, including no PUBLIC grant');
SELECT ok((SELECT prosecdef AND provolatile = 's' AND proconfig @> ARRAY['search_path=pg_catalog']
  FROM pg_catalog.pg_proc WHERE oid = 'public.get_gameplay_authorization_snapshot(uuid,uuid)'::regprocedure),
  'snapshot is stable security definer with fixed search path');
SET LOCAL ROLE authenticated;
SELECT throws_ok($$SELECT * FROM public.get_gameplay_authorization_snapshot(
  '10000000-0000-4000-8000-000000000801', '00000000-0000-4000-8000-000000000802')$$,
  '42501', NULL, 'browser cannot execute snapshot');
RESET ROLE;
SET LOCAL ROLE service_role;
SELECT is((SELECT count(*) FROM public.get_gameplay_authorization_snapshot(
  '10000000-0000-4000-8000-000000000801', '00000000-0000-4000-8000-000000000802')), 1::bigint,
  'service role can execute snapshot');
RESET ROLE;

SELECT is((SELECT to_jsonb(s) FROM public.get_gameplay_authorization_snapshot(
  '10000000-0000-4000-8000-000000000801', '00000000-0000-4000-8000-000000000802') AS s),
  jsonb_build_object('party_id', '10000000-0000-4000-8000-000000000801'::uuid, 'status', 'LOBBY',
    'party_version', 7, 'phase_started_at', NULL, 'mystery_id', 'synthetic-snapshot',
    'mystery_version', 'v1', 'schema_version', 1, 'digest_sha256', repeat('a',64),
    'host_principal_id', '00000000-0000-4000-8000-000000000801'::uuid,
    'participant_id', '20000000-0000-4000-8000-000000000801'::uuid,
    'principal_id', '00000000-0000-4000-8000-000000000802'::uuid, 'assigned_character_id', 'role-1'),
  'member snapshot has exact JSON contract and actual owner');
SELECT ok((SELECT host_principal_id = '00000000-0000-4000-8000-000000000801'::uuid
  AND participant_id IS NULL AND principal_id IS NULL AND assigned_character_id IS NULL
  FROM public.get_gameplay_authorization_snapshot('10000000-0000-4000-8000-000000000801',
    '00000000-0000-4000-8000-000000000801')), 'nonplaying owner has owner identity but no participant');
SELECT ok((SELECT host_principal_id = '00000000-0000-4000-8000-000000000801'::uuid
  AND participant_id IS NULL AND principal_id IS NULL AND assigned_character_id IS NULL
  FROM public.get_gameplay_authorization_snapshot('10000000-0000-4000-8000-000000000801',
    '00000000-0000-4000-8000-000000000804')), 'outsider gets no participant or false ownership');
SELECT ok((SELECT participant_id IS NULL AND principal_id IS NULL AND assigned_character_id IS NULL
  FROM public.get_gameplay_authorization_snapshot('10000000-0000-4000-8000-000000000801', NULL)),
  'null caller has no participant');
SELECT ok((SELECT mystery_id = 'blackwood-affair' AND mystery_version = 'first-playtest-placeholder-v1'
  AND schema_version IS NULL AND digest_sha256 IS NULL AND participant_id IS NULL
  FROM public.get_gameplay_authorization_snapshot('10000000-0000-4000-8000-000000000802',
    '00000000-0000-4000-8000-000000000802')), 'legacy pin stays null and membership is scoped to party');
SELECT is((SELECT count(*) FROM public.get_gameplay_authorization_snapshot(
  '10000000-0000-4000-8000-000000000899', '00000000-0000-4000-8000-000000000802')), 0::bigint,
  'missing party yields no row');

INSERT INTO public.participants (id, party_id, principal_id, display_name, assigned_character_id)
VALUES ('20000000-0000-4000-8000-000000000802', '10000000-0000-4000-8000-000000000801',
  '00000000-0000-4000-8000-000000000801', 'Host', 'role-2');
SELECT ok((SELECT host_principal_id = principal_id AND participant_id = '20000000-0000-4000-8000-000000000802'::uuid
  AND assigned_character_id = 'role-2' FROM public.get_gameplay_authorization_snapshot(
    '10000000-0000-4000-8000-000000000801', '00000000-0000-4000-8000-000000000801')),
  'playing host has independent owner and participant scopes');
UPDATE public.participants SET assigned_character_id = NULL WHERE id = '20000000-0000-4000-8000-000000000801';
SELECT ok((SELECT participant_id IS NOT NULL AND assigned_character_id IS NULL
  FROM public.get_gameplay_authorization_snapshot('10000000-0000-4000-8000-000000000801',
    '00000000-0000-4000-8000-000000000802')), 'unassigned member remains distinguishable from outsider');
UPDATE public.participants SET assigned_character_id = 'role-1' WHERE id = '20000000-0000-4000-8000-000000000801';

INSERT INTO public.party_phase_events (party_id, from_phase, to_phase, resulting_version, actor_principal_id, occurred_at)
VALUES ('10000000-0000-4000-8000-000000000801', 'LOBBY', 'ACT_1', 8,
  '00000000-0000-4000-8000-000000000801', '2026-11-29 12:00:00+00');
SELECT ok((SELECT s.status = 'ACT_1' AND s.party_version = 8
  AND s.phase_started_at = '2026-11-29 12:00:00+00'::timestamptz
  AND s.assigned_character_id = 'role-1' AND s.digest_sha256 = repeat('a',64)
  FROM public.get_gameplay_authorization_snapshot('10000000-0000-4000-8000-000000000801',
    '00000000-0000-4000-8000-000000000802') AS s), 'active snapshot returns phase, timestamp, version, pin and assignment');
SELECT ok(public.initiate_participant_recovery('00000000-0000-4000-8000-000000000801',
  '10000000-0000-4000-8000-000000000801', '20000000-0000-4000-8000-000000000801',
  decode(repeat('03',32),'hex'), decode(repeat('04',32),'hex')), 'recovery initiated');
SELECT is((SELECT outcome FROM public.redeem_participant_recovery('00000000-0000-4000-8000-000000000803',
  decode(repeat('03',32),'hex'), decode(repeat('05',32),'hex'))), 'recovered', 'recovery redeemed');
SELECT ok((SELECT participant_id IS NULL AND principal_id IS NULL AND assigned_character_id IS NULL
  AND party_version = 9 FROM public.get_gameplay_authorization_snapshot('10000000-0000-4000-8000-000000000801',
    '00000000-0000-4000-8000-000000000802')), 'old principal loses participant scope and sees new revision');
SELECT ok((SELECT participant_id = '20000000-0000-4000-8000-000000000801'::uuid
  AND principal_id = '00000000-0000-4000-8000-000000000803'::uuid AND assigned_character_id = 'role-1'
  AND status = 'ACT_1' AND party_version = 9 AND phase_started_at = '2026-11-29 12:00:00+00'::timestamptz
  FROM public.get_gameplay_authorization_snapshot('10000000-0000-4000-8000-000000000801',
    '00000000-0000-4000-8000-000000000803')), 'recovered principal gets same assignment and current phase context');
SELECT is((SELECT count(*) FROM public.get_dossier_authorization_snapshot(
  '10000000-0000-4000-8000-000000000801', '00000000-0000-4000-8000-000000000803')), 1::bigint,
  'existing dossier snapshot remains available');

SELECT * FROM finish();
ROLLBACK;
