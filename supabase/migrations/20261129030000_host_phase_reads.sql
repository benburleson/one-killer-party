CREATE FUNCTION public.list_host_party_states(p_host uuid)
RETURNS TABLE (party_id uuid, status text, version integer, phase_started_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT p.id, p.status, p.version, p.phase_started_at
  FROM public.parties AS p
  WHERE p.host_principal_id = p_host AND p.status IN ('LOBBY', 'ACT_1');
$$;

CREATE FUNCTION public.get_game_readiness_snapshot(p_host uuid, p_party_id uuid)
RETURNS TABLE (
  party_id uuid, status text, party_version integer, phase_started_at timestamptz,
  mystery_id text, mystery_version text, schema_version integer, digest_sha256 text,
  character_ids text[], roster_ready boolean, pin_published boolean
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT p.id, p.status, p.version, p.phase_started_at, p.mystery_id, p.mystery_version,
    p.mystery_schema_version, p.mystery_digest_sha256,
    ARRAY(SELECT r.character_id FROM public.party_character_refs AS r
      WHERE r.party_id = p.id ORDER BY r.character_id),
    (SELECT pg_catalog.count(*) FROM public.party_character_refs AS r WHERE r.party_id = p.id) = 8
      AND (SELECT pg_catalog.count(*) FROM public.participants AS m WHERE m.party_id = p.id) = 8
      AND (SELECT pg_catalog.count(DISTINCT m.assigned_character_id) FROM public.participants AS m
        WHERE m.party_id = p.id) = 8
      AND NOT EXISTS (SELECT 1 FROM public.participants AS m
        JOIN auth.users AS u ON u.id = m.principal_id
        WHERE m.party_id = p.id AND m.principal_id <> p.host_principal_id
          AND u.is_anonymous IS DISTINCT FROM true),
    p.mystery_schema_version IS NOT NULL AND p.mystery_digest_sha256 IS NOT NULL
      AND EXISTS (SELECT 1 FROM private_mystery.published_versions AS pv
        WHERE pv.mystery_id = p.mystery_id AND pv.version = p.mystery_version
          AND pv.schema_version = p.mystery_schema_version AND pv.digest_sha256 = p.mystery_digest_sha256)
  FROM public.parties AS p
  WHERE p.id = p_party_id AND p.host_principal_id = p_host AND p.status IN ('LOBBY', 'ACT_1');
$$;

REVOKE ALL ON FUNCTION public.list_host_party_states(uuid),
  public.get_game_readiness_snapshot(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role, mystery_operator;
GRANT EXECUTE ON FUNCTION public.list_host_party_states(uuid),
  public.get_game_readiness_snapshot(uuid, uuid) TO service_role;
