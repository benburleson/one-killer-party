-- This service-only snapshot supplies evidence, not an authorization decision:
-- the caller must verify its principal and compare ownership or membership.
CREATE FUNCTION public.get_gameplay_authorization_snapshot(p_party_id uuid, p_principal_id uuid)
RETURNS TABLE (
  party_id uuid, status text, party_version integer, phase_started_at timestamptz,
  mystery_id text, mystery_version text, schema_version integer, digest_sha256 text,
  host_principal_id uuid, participant_id uuid, principal_id uuid, assigned_character_id text
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT p.id, p.status, p.version, p.phase_started_at,
    p.mystery_id, p.mystery_version, p.mystery_schema_version, p.mystery_digest_sha256,
    p.host_principal_id, m.id, m.principal_id, m.assigned_character_id
  FROM public.parties AS p
  LEFT JOIN public.participants AS m
    ON m.party_id = p.id AND m.principal_id = p_principal_id
  WHERE p.id = p_party_id;
$$;

REVOKE ALL ON FUNCTION public.get_gameplay_authorization_snapshot(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role, mystery_operator;
GRANT EXECUTE ON FUNCTION public.get_gameplay_authorization_snapshot(uuid, uuid) TO service_role;
