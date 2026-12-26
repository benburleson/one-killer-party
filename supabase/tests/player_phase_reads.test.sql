BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET search_path TO public, extensions;
SELECT no_plan();

-- User 1 is the verified host; users 2-9 are anonymous guests; 10 is a
-- recovering browser and 11 an unrelated anonymous principal.
INSERT INTO auth.users (id, aud, role, email, is_anonymous)
SELECT ('40000000-0000-4000-8000-' || pg_catalog.lpad(n::text, 12, '0'))::uuid,
  'authenticated', 'authenticated', n || '@player-read.invalid', n > 1
FROM pg_catalog.generate_series(1, 11) AS n;
INSERT INTO private_mystery.published_versions
  (mystery_id, version, schema_version, digest_sha256, object_path, rule_set_id, provenance, approved_by, approval_reference)
VALUES ('player-fixture', 'v1', 1, repeat('b',64), 'player-fixture/v1/' || repeat('b',64) || '.json',
  'eight-role-prototype-v1', 'synthetic:test', 'test-operator', 'test');
-- Party 1 will start, party 2 stays in the lobby, party 3 is a legacy placeholder.
INSERT INTO public.parties (id, host_principal_id, mystery_id, mystery_version, mystery_schema_version, mystery_digest_sha256)
SELECT ('50000000-0000-4000-8000-00000000000' || n)::uuid, '40000000-0000-4000-8000-000000000001',
  'player-fixture', 'v1', 1, repeat('b',64) FROM pg_catalog.generate_series(1, 2) AS n;
INSERT INTO public.parties (id, host_principal_id, mystery_id, mystery_version)
VALUES ('50000000-0000-4000-8000-000000000003', '40000000-0000-4000-8000-000000000001',
  'blackwood-affair', 'first-playtest-placeholder-v1');
INSERT INTO public.party_character_refs (party_id, character_id)
SELECT ('50000000-0000-4000-8000-00000000000' || p)::uuid, 'role-' || n
FROM pg_catalog.generate_series(1, 2) AS p, pg_catalog.generate_series(1, 8) AS n;
INSERT INTO public.participants (id, party_id, principal_id, display_name, assigned_character_id)
SELECT ('60000000-0000-4000-8000-' || pg_catalog.lpad(n::text, 12, '0'))::uuid,
  '50000000-0000-4000-8000-000000000001',
  ('40000000-0000-4000-8000-' || pg_catalog.lpad((n + 1)::text, 12, '0'))::uuid, 'guest ' || n, 'role-' || n
FROM pg_catalog.generate_series(1, 7) AS n;
INSERT INTO public.participants (id, party_id, principal_id, display_name, assigned_character_id) VALUES
  ('60000000-0000-4000-8000-000000000008', '50000000-0000-4000-8000-000000000001',
    '40000000-0000-4000-8000-000000000001', 'playing host', 'role-8'),
  ('60000000-0000-4000-8000-000000000021', '50000000-0000-4000-8000-000000000002',
    '40000000-0000-4000-8000-000000000002', 'second party', NULL),
  ('60000000-0000-4000-8000-000000000031', '50000000-0000-4000-8000-000000000003',
    '40000000-0000-4000-8000-000000000003', 'legacy guest', NULL);

SELECT ok(has_function_privilege('service_role', 'public.list_guest_party_states(uuid)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.list_guest_party_states(uuid)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.list_guest_party_states(uuid)', 'EXECUTE')
  AND NOT has_function_privilege('mystery_operator', 'public.list_guest_party_states(uuid)', 'EXECUTE')
  AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc AS p,
    pg_catalog.aclexplode(COALESCE(p.proacl, pg_catalog.acldefault('f', p.proowner))) AS a
    WHERE p.oid = 'public.list_guest_party_states(uuid)'::regprocedure
      AND a.grantee = 0 AND a.privilege_type = 'EXECUTE'),
  'only the service role can execute the player read, including no PUBLIC grant');
SELECT ok((SELECT prosecdef AND provolatile = 's' AND proconfig @> ARRAY['search_path=pg_catalog']
  FROM pg_catalog.pg_proc WHERE oid = 'public.list_guest_party_states(uuid)'::regprocedure),
  'player read is a stable security definer with a fixed search path');
SET LOCAL ROLE authenticated;
SELECT throws_ok($$SELECT * FROM public.list_guest_party_states('40000000-0000-4000-8000-000000000002')$$,
  '42501', NULL, 'an ordinary JWT role cannot execute the player read');
SELECT throws_ok($$SELECT count(*) FROM public.participants$$, '42501', NULL,
  'the player read adds no browser table grant');
RESET ROLE;
SET LOCAL ROLE anon;
SELECT throws_ok($$SELECT * FROM public.list_guest_party_states('40000000-0000-4000-8000-000000000002')$$,
  '42501', NULL, 'an anonymous API role cannot execute the player read');
RESET ROLE;

SELECT is((SELECT pg_catalog.jsonb_agg(to_jsonb(s)) FROM public.list_guest_party_states(
  '40000000-0000-4000-8000-000000000003') AS s WHERE s.party_id = '50000000-0000-4000-8000-000000000001'),
  jsonb_build_array(jsonb_build_object('party_id', '50000000-0000-4000-8000-000000000001'::uuid,
    'participant_id', '60000000-0000-4000-8000-000000000002'::uuid, 'display_name', 'guest 2',
    'status', 'LOBBY', 'party_version', 0, 'phase_started_at', NULL, 'participant_count', 8,
    'assigned_character_id', 'role-2', 'mystery_id', 'player-fixture', 'mystery_version', 'v1',
    'schema_version', 1, 'digest_sha256', repeat('b',64), 'is_owner', false)),
  'lobby row has the exact contract with the immutable pin');
SELECT is((SELECT count(*)::integer FROM public.list_guest_party_states('40000000-0000-4000-8000-000000000011')), 0,
  'a nonmember enumerates no party');
SELECT is((SELECT count(*)::integer FROM public.list_guest_party_states(NULL)), 0, 'a missing principal resolves nothing');
SELECT ok((SELECT schema_version IS NULL AND digest_sha256 IS NULL AND status = 'LOBBY'
  AND mystery_version = 'first-playtest-placeholder-v1'
  FROM public.list_guest_party_states('40000000-0000-4000-8000-000000000003')
  WHERE party_id = '50000000-0000-4000-8000-000000000003'), 'legacy placeholder membership stays readable in the lobby');
SELECT is((SELECT outcome FROM public.start_party_act_1('40000000-0000-4000-8000-000000000001',
  '50000000-0000-4000-8000-000000000003', 0, 'blackwood-affair', 'first-playtest-placeholder-v1', NULL, NULL, NULL)),
  'not_ready', 'a legacy placeholder cannot start');

SELECT is((SELECT outcome FROM public.start_party_act_1('40000000-0000-4000-8000-000000000001',
  '50000000-0000-4000-8000-000000000001', 0, 'player-fixture', 'v1', 1, repeat('b',64),
  ARRAY['role-1','role-2','role-3','role-4','role-5','role-6','role-7','role-8'])), 'started', 'synthetic party starts');
SELECT is((SELECT count(*)::integer FROM pg_catalog.generate_series(1, 8) AS n
  JOIN LATERAL public.list_guest_party_states(
    ('40000000-0000-4000-8000-' || pg_catalog.lpad(n::text, 12, '0'))::uuid) AS s
    ON s.party_id = '50000000-0000-4000-8000-000000000001'
  WHERE s.status = 'ACT_1' AND s.party_version = 1 AND s.participant_count = 8
    AND s.assigned_character_id = 'role-' || (CASE WHEN n = 1 THEN 8 ELSE n - 1 END)
    AND s.phase_started_at = (SELECT e.occurred_at FROM public.party_phase_events AS e
      WHERE e.party_id = '50000000-0000-4000-8000-000000000001')
    AND s.digest_sha256 = repeat('b',64)), 8,
  'all eight memberships remain readable in ACT_1 with one authoritative timestamp, role and pin');
SELECT ok((SELECT is_owner FROM public.list_guest_party_states('40000000-0000-4000-8000-000000000001')
  WHERE party_id = '50000000-0000-4000-8000-000000000001')
  AND NOT (SELECT is_owner FROM public.list_guest_party_states('40000000-0000-4000-8000-000000000002')
  WHERE party_id = '50000000-0000-4000-8000-000000000001'), 'only the playing host is marked as owner');
SELECT results_eq($$SELECT party_id, status, party_version, assigned_character_id
  FROM public.list_guest_party_states('40000000-0000-4000-8000-000000000002') ORDER BY party_id$$,
  $$VALUES ('50000000-0000-4000-8000-000000000001'::uuid, 'ACT_1', 1, 'role-1'),
    ('50000000-0000-4000-8000-000000000002'::uuid, 'LOBBY', 0, NULL)$$,
  'separate parties keep independent phases, revisions and roles');
SELECT is((SELECT count(*)::integer FROM public.get_guest_membership('40000000-0000-4000-8000-000000000003')), 1,
  'the applied lobby-only read is unchanged and still omits started parties');
SELECT is((SELECT count(*)::integer FROM public.get_lobby_party_pin(
  '50000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000003')), 0,
  'the applied lobby-only pin read is unchanged');

SELECT ok(public.initiate_participant_recovery('40000000-0000-4000-8000-000000000001',
  '50000000-0000-4000-8000-000000000001', '60000000-0000-4000-8000-000000000001',
  decode(repeat('a1',32),'hex'), decode(repeat('a2',32),'hex')), 'recovery can be issued in ACT_1');
SELECT is((SELECT outcome FROM public.redeem_participant_recovery('40000000-0000-4000-8000-000000000010',
  decode(repeat('a1',32),'hex'), decode(repeat('a3',32),'hex'))), 'recovered', 'recovery is redeemed in ACT_1');
SELECT results_eq($$SELECT party_id, status FROM public.list_guest_party_states('40000000-0000-4000-8000-000000000002')$$,
  $$VALUES ('50000000-0000-4000-8000-000000000002'::uuid, 'LOBBY')$$,
  'the old principal loses the started party but keeps its other membership');
SELECT ok((SELECT participant_id = '60000000-0000-4000-8000-000000000001' AND assigned_character_id = 'role-1'
  AND status = 'ACT_1' AND party_version = 2 AND participant_count = 8 AND digest_sha256 = repeat('b',64)
  AND phase_started_at = (SELECT e.occurred_at FROM public.party_phase_events AS e
    WHERE e.party_id = '50000000-0000-4000-8000-000000000001')
  FROM public.list_guest_party_states('40000000-0000-4000-8000-000000000010')),
  'the new principal keeps the participant, role, pin and phase; only the revision advances');
SELECT is((SELECT outcome FROM public.redeem_participant_recovery('40000000-0000-4000-8000-000000000011',
  decode(repeat('a1',32),'hex'), decode(repeat('a4',32),'hex'))), 'unavailable', 'a consumed credential is rejected');
SELECT is((SELECT count(*)::integer FROM public.list_guest_party_states('40000000-0000-4000-8000-000000000011')), 0,
  'a rejected credential creates no membership');
SELECT is((SELECT count(*)::integer FROM public.participants WHERE party_id = '50000000-0000-4000-8000-000000000001'), 8,
  'recovery neither adds nor replaces a participant');

SELECT * FROM finish();
ROLLBACK;
