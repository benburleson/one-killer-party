BEGIN;

ALTER TABLE public.parties DROP CONSTRAINT parties_status_check;
ALTER TABLE public.parties
  ADD COLUMN phase_started_at timestamptz,
  ADD CONSTRAINT parties_phase_state_check CHECK (
    (status = 'LOBBY' AND phase_started_at IS NULL)
    OR (status = 'ACT_1' AND phase_started_at IS NOT NULL)
  );

-- Phase history is retained: a started party cannot be deleted while its
-- event exists. Even privileged maintenance must not silently erase history.
CREATE TABLE public.party_phase_events (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  party_id uuid NOT NULL REFERENCES public.parties(id) ON DELETE RESTRICT,
  from_phase text NOT NULL CHECK (from_phase = 'LOBBY'),
  to_phase text NOT NULL CHECK (to_phase = 'ACT_1'),
  resulting_version integer NOT NULL CHECK (resulting_version > 0),
  actor_principal_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  occurred_at timestamptz NOT NULL,
  UNIQUE (party_id, to_phase),
  UNIQUE (party_id, resulting_version)
);
ALTER TABLE public.party_phase_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.party_phase_events FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.party_phase_events FROM PUBLIC, anon, authenticated, service_role, mystery_operator;

CREATE FUNCTION public.protect_phase_event()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  RAISE EXCEPTION 'phase events are append-only' USING ERRCODE = '55000';
END;
$$;
CREATE TRIGGER phase_events_append_only BEFORE UPDATE OR DELETE ON public.party_phase_events
FOR EACH ROW EXECUTE FUNCTION public.protect_phase_event();
CREATE TRIGGER phase_events_no_truncate BEFORE TRUNCATE ON public.party_phase_events
FOR EACH STATEMENT EXECUTE FUNCTION public.protect_phase_event();
REVOKE ALL ON FUNCTION public.protect_phase_event() FROM PUBLIC, anon, authenticated, service_role, mystery_operator;

CREATE OR REPLACE FUNCTION public.enforce_party_update_invariants()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'LOBBY' OR NEW.phase_started_at IS NOT NULL THEN
      RAISE EXCEPTION 'party must begin in lobby' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.mystery_id IS DISTINCT FROM OLD.mystery_id
    OR NEW.mystery_version IS DISTINCT FROM OLD.mystery_version
    OR NEW.mystery_schema_version IS DISTINCT FROM OLD.mystery_schema_version
    OR NEW.mystery_digest_sha256 IS DISTINCT FROM OLD.mystery_digest_sha256 THEN
    RAISE EXCEPTION 'party mystery reference cannot change' USING ERRCODE = '23514';
  END IF;
  IF NEW.version < OLD.version THEN
    RAISE EXCEPTION 'party version cannot decrease' USING ERRCODE = '23514';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF OLD.status <> 'LOBBY' OR NEW.status <> 'ACT_1'
      OR NEW.version <> OLD.version + 1 OR pg_catalog.pg_trigger_depth() <> 2
      OR NOT EXISTS (
        SELECT 1 FROM public.party_phase_events AS e
        WHERE e.party_id = OLD.id AND e.from_phase = OLD.status
          AND e.to_phase = NEW.status AND e.resulting_version = NEW.version
          AND e.actor_principal_id = OLD.host_principal_id
          AND e.occurred_at = NEW.phase_started_at
      ) THEN
      RAISE EXCEPTION 'invalid phase transition' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.phase_started_at IS DISTINCT FROM OLD.phase_started_at THEN
    RAISE EXCEPTION 'phase timestamp cannot change' USING ERRCODE = '23514';
  END IF;
  NEW.updated_at := pg_catalog.clock_timestamp();
  RETURN NEW;
END;
$$;
CREATE TRIGGER parties_enforce_insert_invariants
BEFORE INSERT ON public.parties FOR EACH ROW EXECUTE FUNCTION public.enforce_party_update_invariants();

CREATE FUNCTION public.apply_phase_event()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  UPDATE public.parties AS p
  SET status = NEW.to_phase, version = NEW.resulting_version, phase_started_at = NEW.occurred_at
  WHERE p.id = NEW.party_id AND p.status = NEW.from_phase
    AND p.version = NEW.resulting_version - 1 AND p.host_principal_id = NEW.actor_principal_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'invalid phase event' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER phase_events_apply AFTER INSERT ON public.party_phase_events
FOR EACH ROW EXECUTE FUNCTION public.apply_phase_event();
REVOKE ALL ON FUNCTION public.apply_phase_event() FROM PUBLIC, anon, authenticated, service_role, mystery_operator;

CREATE FUNCTION public.get_game_start_snapshot(p_host uuid, p_party_id uuid)
RETURNS TABLE (
  party_id uuid, status text, party_version integer, phase_started_at timestamptz,
  mystery_id text, mystery_version text, schema_version integer, digest_sha256 text,
  character_ids text[]
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT p.id, p.status, p.version, p.phase_started_at, p.mystery_id, p.mystery_version,
    p.mystery_schema_version, p.mystery_digest_sha256,
    ARRAY(SELECT r.character_id FROM public.party_character_refs AS r WHERE r.party_id = p.id ORDER BY r.character_id)
  FROM public.parties AS p
  WHERE p.id = p_party_id AND p.host_principal_id = p_host AND p.status IN ('LOBBY', 'ACT_1');
$$;

CREATE FUNCTION public.start_party_act_1(
  p_host uuid, p_party_id uuid, p_expected_version integer,
  p_mystery_id text, p_mystery_version text, p_schema_version integer,
  p_digest_sha256 text, p_character_ids text[]
)
RETURNS TABLE (outcome text, party_version integer, phase_started_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  v_party public.parties%ROWTYPE;
  v_now timestamptz;
BEGIN
  SELECT p.* INTO v_party FROM public.parties AS p
  WHERE p.id = p_party_id AND p.host_principal_id = p_host FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'unavailable'::text, NULL::integer, NULL::timestamptz; RETURN;
  END IF;
  IF p_expected_version IS NULL OR p_expected_version < 0 THEN
    RETURN QUERY SELECT 'unavailable'::text, NULL::integer, NULL::timestamptz; RETURN;
  END IF;
  IF v_party.status = 'ACT_1' THEN
    RETURN QUERY SELECT 'already_started'::text, v_party.version, v_party.phase_started_at; RETURN;
  END IF;
  IF v_party.status <> 'LOBBY' THEN
    RETURN QUERY SELECT 'unavailable'::text, NULL::integer, NULL::timestamptz; RETURN;
  END IF;
  IF v_party.version <> p_expected_version THEN
    RETURN QUERY SELECT 'conflict'::text, v_party.version, NULL::timestamptz; RETURN;
  END IF;
  IF v_party.mystery_schema_version IS NULL OR v_party.mystery_digest_sha256 IS NULL
    OR v_party.mystery_id IS DISTINCT FROM p_mystery_id
    OR v_party.mystery_version IS DISTINCT FROM p_mystery_version
    OR v_party.mystery_schema_version IS DISTINCT FROM p_schema_version
    OR v_party.mystery_digest_sha256 IS DISTINCT FROM p_digest_sha256
    OR NOT EXISTS (SELECT 1 FROM private_mystery.published_versions AS pv
      WHERE pv.mystery_id = p_mystery_id AND pv.version = p_mystery_version
        AND pv.schema_version = p_schema_version AND pv.digest_sha256 = p_digest_sha256)
    OR pg_catalog.cardinality(p_character_ids) IS DISTINCT FROM 8
    OR (SELECT pg_catalog.count(DISTINCT id) FROM pg_catalog.unnest(p_character_ids) AS id) <> 8
    OR (SELECT pg_catalog.count(*) FROM public.party_character_refs AS r WHERE r.party_id = p_party_id) <> 8
    OR EXISTS (SELECT 1 FROM public.party_character_refs AS r
      WHERE r.party_id = p_party_id AND NOT (r.character_id = ANY(p_character_ids)))
    OR (SELECT pg_catalog.count(*) FROM public.participants AS m WHERE m.party_id = p_party_id) <> 8
    OR (SELECT pg_catalog.count(DISTINCT m.assigned_character_id) FROM public.participants AS m
      WHERE m.party_id = p_party_id) <> 8
    OR EXISTS (SELECT 1 FROM public.participants AS m
      JOIN auth.users AS u ON u.id = m.principal_id
      WHERE m.party_id = p_party_id
        AND m.principal_id <> v_party.host_principal_id AND u.is_anonymous IS DISTINCT FROM true) THEN
    RETURN QUERY SELECT 'not_ready'::text, v_party.version, NULL::timestamptz; RETURN;
  END IF;
  v_now := pg_catalog.clock_timestamp();
  INSERT INTO public.party_phase_events (party_id, from_phase, to_phase, resulting_version, actor_principal_id, occurred_at)
  VALUES (p_party_id, 'LOBBY', 'ACT_1', v_party.version + 1, p_host, v_now);
  UPDATE public.invitation_credentials AS i SET revoked_at = v_now
  WHERE i.party_id = p_party_id AND i.revoked_at IS NULL;
  RETURN QUERY SELECT 'started'::text, v_party.version + 1, v_now;
END;
$$;
REVOKE ALL ON FUNCTION public.get_game_start_snapshot(uuid, uuid),
  public.start_party_act_1(uuid, uuid, integer, text, text, integer, text, text[])
  FROM PUBLIC, anon, authenticated, service_role, mystery_operator;
GRANT EXECUTE ON FUNCTION public.get_game_start_snapshot(uuid, uuid),
  public.start_party_act_1(uuid, uuid, integer, text, text, integer, text, text[]) TO service_role;

CREATE OR REPLACE FUNCTION public.rotate_host_invite(
  p_host uuid, p_party_id uuid, p_verifier_hash bytea, p_expected_version integer
)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE v_party public.parties%ROWTYPE;
BEGIN
  IF p_verifier_hash IS NULL OR pg_catalog.octet_length(p_verifier_hash) <> 32 THEN
    RAISE EXCEPTION 'invalid invitation verifier' USING ERRCODE = '22023';
  END IF;
  SELECT p.* INTO v_party FROM public.parties AS p
  WHERE p.id = p_party_id AND p.host_principal_id = p_host FOR UPDATE;
  IF NOT FOUND OR v_party.status <> 'LOBBY' OR v_party.version IS DISTINCT FROM p_expected_version THEN
    RETURN false;
  END IF;
  UPDATE public.invitation_credentials AS i SET revoked_at = pg_catalog.clock_timestamp()
  WHERE i.party_id = p_party_id AND i.revoked_at IS NULL;
  INSERT INTO public.invitation_credentials (party_id, verifier_hash) VALUES (p_party_id, p_verifier_hash);
  UPDATE public.parties AS p SET version = p.version + 1 WHERE p.id = p_party_id;
  RETURN true;
END;
$$;

-- Join takes the party lock before the rate bucket. Recovery must do the same
-- for a known party, otherwise a shared bucket can invert that lock order.
CREATE OR REPLACE FUNCTION public.initiate_participant_recovery(
  p_host uuid, p_party_id uuid, p_participant_id uuid, p_verifier_hash bytea, p_rate_bucket_hash bytea
)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  v_party public.parties%ROWTYPE;
  v_principal uuid;
BEGIN
  IF p_verifier_hash IS NULL OR pg_catalog.octet_length(p_verifier_hash) <> 32
    OR p_rate_bucket_hash IS NULL OR pg_catalog.octet_length(p_rate_bucket_hash) <> 32 THEN
    RETURN false;
  END IF;
  SELECT p.* INTO v_party FROM public.parties AS p WHERE p.id = p_party_id FOR UPDATE;
  IF NOT public.consume_lobby_rate_limit(p_rate_bucket_hash, 900, 5) THEN RETURN false; END IF;
  IF v_party.id IS NULL OR v_party.host_principal_id IS DISTINCT FROM p_host
    OR v_party.status NOT IN ('LOBBY', 'ACT_1') THEN RETURN false; END IF;
  SELECT m.principal_id INTO v_principal FROM public.participants AS m
  WHERE m.id = p_participant_id AND m.party_id = p_party_id FOR UPDATE;
  IF NOT FOUND OR v_principal = p_host THEN RETURN false; END IF;
  UPDATE public.participant_recovery_tokens SET revoked_at = pg_catalog.clock_timestamp()
  WHERE participant_id = p_participant_id AND consumed_at IS NULL AND revoked_at IS NULL;
  INSERT INTO public.participant_recovery_tokens (party_id, participant_id, verifier_hash, created_by, expires_at)
  VALUES (p_party_id, p_participant_id, p_verifier_hash, p_host, pg_catalog.clock_timestamp() + interval '15 minutes');
  INSERT INTO public.participant_recovery_audit (party_id, participant_id, actor_principal_id, event, previous_principal_id)
  VALUES (p_party_id, p_participant_id, p_host, 'initiated', v_principal);
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.redeem_participant_recovery(
  p_new_principal uuid, p_verifier_hash bytea, p_rate_bucket_hash bytea
)
RETURNS TABLE (outcome text, party_id uuid, participant_id uuid, display_name text, status text, participant_count integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  v_party_id uuid;
  v_participant_id uuid;
  v_party public.parties%ROWTYPE;
  v_token public.participant_recovery_tokens%ROWTYPE;
  v_participant public.participants%ROWTYPE;
  v_is_anonymous boolean;
BEGIN
  IF p_new_principal IS NULL OR p_verifier_hash IS NULL OR pg_catalog.octet_length(p_verifier_hash) <> 32
    OR p_rate_bucket_hash IS NULL OR pg_catalog.octet_length(p_rate_bucket_hash) <> 32 THEN
    RETURN QUERY SELECT 'unavailable'::text, NULL::uuid, NULL::uuid, NULL::text, NULL::text, NULL::integer; RETURN;
  END IF;
  SELECT t.party_id, t.participant_id INTO v_party_id, v_participant_id
  FROM public.participant_recovery_tokens AS t WHERE t.verifier_hash = p_verifier_hash;
  IF v_party_id IS NOT NULL THEN
    SELECT p.* INTO v_party FROM public.parties AS p WHERE p.id = v_party_id FOR UPDATE;
  END IF;
  IF NOT public.consume_lobby_rate_limit(p_rate_bucket_hash, 900, 10)
    OR v_party.id IS NULL OR v_party.status NOT IN ('LOBBY', 'ACT_1') THEN
    RETURN QUERY SELECT 'unavailable'::text, NULL::uuid, NULL::uuid, NULL::text, NULL::text, NULL::integer; RETURN;
  END IF;
  SELECT t.* INTO v_token FROM public.participant_recovery_tokens AS t
  WHERE t.verifier_hash = p_verifier_hash AND t.party_id = v_party_id FOR UPDATE;
  IF NOT FOUND OR v_token.consumed_at IS NOT NULL OR v_token.revoked_at IS NOT NULL
    OR v_token.expires_at <= pg_catalog.clock_timestamp() THEN
    RETURN QUERY SELECT 'unavailable'::text, NULL::uuid, NULL::uuid, NULL::text, NULL::text, NULL::integer; RETURN;
  END IF;
  SELECT m.* INTO v_participant FROM public.participants AS m
  WHERE m.id = v_participant_id AND m.party_id = v_party_id FOR UPDATE;
  IF NOT FOUND OR v_participant.principal_id = p_new_principal
    OR EXISTS (SELECT 1 FROM public.participants AS m WHERE m.party_id = v_party_id AND m.principal_id = p_new_principal) THEN
    RETURN QUERY SELECT 'unavailable'::text, NULL::uuid, NULL::uuid, NULL::text, NULL::text, NULL::integer; RETURN;
  END IF;
  SELECT u.is_anonymous INTO v_is_anonymous FROM auth.users AS u WHERE u.id = p_new_principal;
  IF v_is_anonymous IS DISTINCT FROM true THEN
    RETURN QUERY SELECT 'unavailable'::text, NULL::uuid, NULL::uuid, NULL::text, NULL::text, NULL::integer; RETURN;
  END IF;
  UPDATE public.participants SET principal_id = p_new_principal WHERE id = v_participant_id;
  INSERT INTO public.removed_participants (party_id, principal_id)
  VALUES (v_party_id, v_participant.principal_id) ON CONFLICT DO NOTHING;
  UPDATE public.participant_recovery_tokens SET consumed_at = pg_catalog.clock_timestamp() WHERE id = v_token.id;
  UPDATE public.participant_recovery_tokens AS t SET revoked_at = pg_catalog.clock_timestamp()
  WHERE t.participant_id = v_participant_id AND t.id <> v_token.id AND t.consumed_at IS NULL AND t.revoked_at IS NULL;
  INSERT INTO public.participant_recovery_audit
    (party_id, participant_id, actor_principal_id, event, previous_principal_id, new_principal_id)
  VALUES (v_party_id, v_participant_id, p_new_principal, 'consumed', v_participant.principal_id, p_new_principal);
  UPDATE public.parties SET version = version + 1 WHERE id = v_party_id;
  RETURN QUERY SELECT 'recovered'::text, v_party_id, v_participant_id, v_participant.display_name,
    v_party.status, (SELECT pg_catalog.count(*)::integer FROM public.participants AS m WHERE m.party_id = v_party_id);
END;
$$;

COMMIT;
