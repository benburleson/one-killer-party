BEGIN;

DO $migration$
DECLARE
  signature CONSTANT text := 'publish_mystery_version(text,text,integer,text,text,text,text,text,text)';
  implementation_schema text := 'public';
BEGIN
  -- The guarded installer moves the original function, then creates a public
  -- authorization wrapper. Replace only the implementation in either layout.
  IF pg_catalog.to_regclass('private_mystery.production_publisher_install') IS NOT NULL
     OR pg_catalog.to_regprocedure('private_mystery.' || signature) IS NOT NULL THEN
    implementation_schema := 'private_mystery';
  END IF;
  IF pg_catalog.to_regprocedure('public.' || signature) IS NULL
     OR pg_catalog.to_regprocedure(implementation_schema || '.' || signature) IS NULL THEN
    RAISE EXCEPTION 'mystery publication implementation missing';
  END IF;

  EXECUTE pg_catalog.format($definition$
    CREATE OR REPLACE FUNCTION %I.publish_mystery_version(
      p_mystery_id text,
      p_version text,
      p_schema_version integer,
      p_digest_sha256 text,
      p_object_path text,
      p_rule_set_id text,
      p_provenance text,
      p_approved_by text,
      p_approval_reference text
    )
    RETURNS text
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = pg_catalog
    AS $function$
    DECLARE
      existing private_mystery.published_versions%%ROWTYPE;
      inserted_count integer;
    BEGIN
      IF p_object_path <> p_mystery_id || '/' || p_version || '/' || p_digest_sha256 || '.json'
         OR p_rule_set_id <> 'eight-role-prototype-v1'
         OR NOT EXISTS (
           SELECT 1 FROM storage.objects
           WHERE bucket_id = 'private-mystery-packages' AND name = p_object_path
         ) THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'mystery publication unavailable';
      END IF;

      INSERT INTO private_mystery.published_versions (
        mystery_id, version, schema_version, digest_sha256, object_path, rule_set_id,
        provenance, approved_by, approval_reference
      )
      VALUES (
        p_mystery_id, p_version, p_schema_version, p_digest_sha256, p_object_path, p_rule_set_id,
        p_provenance, p_approved_by, p_approval_reference
      )
      -- Both the primary key and the unique content pin used by foreign keys
      -- must arbitrate; otherwise a racing insert can fail on the second index.
      ON CONFLICT DO NOTHING;
      GET DIAGNOSTICS inserted_count = ROW_COUNT;

      SELECT * INTO existing FROM private_mystery.published_versions
      WHERE mystery_id = p_mystery_id AND version = p_version;

      IF NOT FOUND OR existing.schema_version IS DISTINCT FROM p_schema_version
         OR existing.digest_sha256 IS DISTINCT FROM p_digest_sha256
         OR existing.object_path IS DISTINCT FROM p_object_path
         OR existing.rule_set_id IS DISTINCT FROM p_rule_set_id THEN
        RAISE EXCEPTION USING ERRCODE = '23505', MESSAGE = 'mystery version conflict';
      END IF;
      RETURN CASE WHEN inserted_count = 1 THEN 'published' ELSE 'already_published' END;
    END;
    $function$;
  $definition$, implementation_schema);
END;
$migration$;

COMMIT;
