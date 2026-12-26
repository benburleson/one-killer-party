-- Additive M3.5 player read. The applied get_guest_membership and
-- get_lobby_party_pin functions stay LOBBY-only for older application
-- versions. One statement returns each of the caller's memberships with its
-- phase, revision and exact immutable pin, so they cannot be read incoherently.
-- This supplies evidence, not an authorization decision: the service must
-- verify the principal it passes.
CREATE FUNCTION public.list_guest_party_states(p_principal uuid)
RETURNS TABLE (
  party_id uuid, participant_id uuid, display_name text, status text,
  party_version integer, phase_started_at timestamptz, participant_count integer,
  assigned_character_id text, mystery_id text, mystery_version text,
  schema_version integer, digest_sha256 text, is_owner boolean
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT p.id, m.id, m.display_name, p.status, p.version, p.phase_started_at,
    (SELECT pg_catalog.count(*)::integer FROM public.participants AS a WHERE a.party_id = p.id),
    m.assigned_character_id, p.mystery_id, p.mystery_version,
    p.mystery_schema_version, p.mystery_digest_sha256, p.host_principal_id = m.principal_id
  FROM public.participants AS m
  JOIN public.parties AS p ON p.id = m.party_id
  WHERE m.principal_id = p_principal AND p.status IN ('LOBBY', 'ACT_1')
  ORDER BY p.created_at, p.id;
$$;

REVOKE ALL ON FUNCTION public.list_guest_party_states(uuid)
  FROM PUBLIC, anon, authenticated, service_role, mystery_operator;
GRANT EXECUTE ON FUNCTION public.list_guest_party_states(uuid) TO service_role;
