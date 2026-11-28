-- Review fixes for the username work (docs/decisions.md #25). NEW migration; 0140 and 0141 are never edited. Each function
-- below is re-created from its LATEST definition (0140 or 0141) with only the change named.
--
--  M1. core.handle_claim_lock takes advisory locks on BOTH folded keys of the handle (the ligature reading and the plain one),
--      in sorted order, because core.handle_refusal refuses on either: `c1ub` and `club` claimed at once cannot both succeed.
--  M2. One daily budget per account for everything that reveals availability: core.handle_day_charge charges `handle.check.day`
--      (configuration key handle_checks_per_day, default now 600) once per availability check, once per suggestion CANDIDATE
--      (core.filter_available_handles) and once per core.record_handle or first-time core.update_profile attempt, refused or
--      not. Beyond it: RATE_LIMITED.
--      core.record_handle RETURNS {refused: 'INVALID' | 'TAKEN'} for a refused handle instead of raising (a raise would roll the
--      charge back); packages/db recordHandle turns it into VALIDATION_FAILED / HANDLE_TAKEN.
--  m1. core.update_profile uses core.handle_format_ok (no leading, trailing or doubled hyphen), as the step does.
--  m4. core.handle_format_ok refuses the shape of the legacy random DeluluPay id (dm- and ten letters), so a username can never
--      equal one of those ids. (m6: handle_format_ok stays IMMUTABLE with no grants: it reads no table and is called only from
--      the definers above.)

CREATE FUNCTION core.handle_day_charge(p_actor uuid, p_n int) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  FOR i IN 1..GREATEST(p_n, 1) LOOP
    PERFORM core.handle_rate(p_actor, 'handle.check.day', 86400, 'handle_checks_per_day', 600);
  END LOOP;
END $$;
REVOKE ALL ON FUNCTION core.handle_day_charge(uuid, int) FROM PUBLIC;

CREATE OR REPLACE FUNCTION core.handle_claim_lock(h text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  k1 bigint := hashtextextended('core.handle:' || core.handle_fold3(h, true, true), 0);
  k2 bigint := hashtextextended('core.handle:' || core.handle_fold3(h, false, true), 0);
BEGIN
  PERFORM pg_advisory_xact_lock(LEAST(k1, k2));
  IF k1 <> k2 THEN
    PERFORM pg_advisory_xact_lock(GREATEST(k1, k2));
  END IF;
END $$;

CREATE OR REPLACE FUNCTION core.handle_format_ok(h text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT h IS NOT NULL AND h ~ '^[a-z0-9-]{3,24}$' AND h !~ '^-|-$|--' AND h !~ '^dm-[a-z]{10}$'
$$;

CREATE OR REPLACE FUNCTION core.handle_availability(p_handle text) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET lock_timeout = '2s' AS $$
DECLARE
  actor   uuid := core.actor_id();
  refusal text;
BEGIN
  IF actor IS NULL THEN
    PERFORM core.fail('FORBIDDEN', 'sign in to continue');
  END IF;
  PERFORM core.handle_rate(actor, 'handle.check.minute', 60, 'handle_checks_per_minute', 30);
  PERFORM core.handle_day_charge(actor, 1);
  IF NOT core.handle_format_ok(p_handle) THEN
    RETURN 'INVALID';
  END IF;
  refusal := core.handle_refusal(p_handle, actor);
  RETURN COALESCE(refusal, 'AVAILABLE');
END $$;

CREATE OR REPLACE FUNCTION core.filter_available_handles(candidates text[]) RETURNS text[]
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET lock_timeout = '2s' AS $$
DECLARE
  actor uuid := core.actor_id();
BEGIN
  IF actor IS NULL THEN
    PERFORM core.fail('FORBIDDEN', 'sign in to continue');
  END IF;
  IF candidates IS NULL OR array_ndims(candidates) IS DISTINCT FROM 1 OR cardinality(candidates) NOT BETWEEN 1 AND 12 THEN
    PERFORM core.fail('VALIDATION_FAILED', 'give 1 to 12 candidate handles');
  END IF;
  PERFORM core.handle_day_charge(actor, cardinality(candidates));   -- each candidate counts like one check (0142)
  PERFORM core.handle_rate(actor, 'handle.suggest.hour', 3600, 'handle_suggestion_calls_per_hour', 120);
  RETURN COALESCE((SELECT array_agg(t.c ORDER BY t.o)
                     FROM unnest(candidates) WITH ORDINALITY AS t(c, o)
                    WHERE core.handle_format_ok(t.c) AND core.handle_refusal(t.c, actor) IS NULL), ARRAY[]::text[]);
END $$;

CREATE OR REPLACE FUNCTION core.record_handle(p_handle text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET lock_timeout = '2s' AS $$
DECLARE
  actor uuid := core.actor_id();
  u     record;
BEGIN
  IF actor IS NULL THEN
    PERFORM core.fail('FORBIDDEN', 'sign in to continue');
  END IF;
  PERFORM core.handle_day_charge(actor, 1);   -- every attempt, refused or not, counts against the daily budget (0142)
  IF NOT core.handle_format_ok(p_handle) THEN
    -- returned, not raised: an error would roll the daily charge back (the TypeScript layer raises VALIDATION_FAILED)
    RETURN jsonb_build_object('refused', 'INVALID');
  END IF;
  SELECT p.handle, p.provisioned_at,
         p.phone_verified_at IS NOT NULL AND p.phone_fingerprint IS NOT NULL AS phone_ok INTO u
    FROM core.user_profile p WHERE p.id = actor FOR NO KEY UPDATE;
  IF NOT FOUND OR NOT u.phone_ok THEN
    PERFORM core.fail('PHONE_REQUIRED', 'verify your phone number first');
  END IF;
  IF u.handle IS NOT NULL AND u.handle = p_handle THEN
    RETURN core.onboarding_status_of(actor);          -- already recorded
  END IF;
  IF u.handle IS NOT NULL THEN
    PERFORM core.fail('USERNAME_LOCKED', 'your username is already chosen and cannot be changed');
  END IF;
  PERFORM core.handle_claim_lock(p_handle);
  IF core.handle_refusal(p_handle, actor) IS NOT NULL THEN
    RETURN jsonb_build_object('refused', 'TAKEN');   -- returned, not raised, so the charge stays (raised as HANDLE_TAKEN by the caller)
  END IF;
  BEGIN
    UPDATE core.user_profile p SET handle = p_handle WHERE p.id = actor;
  EXCEPTION WHEN unique_violation THEN
    RETURN jsonb_build_object('refused', 'TAKEN');   -- taken concurrently
  END;
  RETURN core.onboarding_status_of(actor);
END $$;

CREATE OR REPLACE FUNCTION core.update_profile(handle text, privacy jsonb, research_opt_out boolean) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET lock_timeout = '2s' AS $$
DECLARE
  actor uuid := core.actor_id();
  cur   text;
BEGIN
  IF actor IS NULL THEN
    PERFORM core.fail('FORBIDDEN', 'sign in to continue');
  END IF;
  IF update_profile.handle IS NOT NULL AND NOT core.handle_format_ok(update_profile.handle) THEN
    PERFORM core.fail('VALIDATION_FAILED', 'a handle is 3-24 lowercase letters, digits and single inner hyphens');
  END IF;
  IF update_profile.privacy IS NOT NULL AND (
       jsonb_typeof(update_profile.privacy) <> 'object'
       OR EXISTS (SELECT 1 FROM jsonb_each(update_profile.privacy) e
                   WHERE e.key <> ALL (core.privacy_keys()) OR jsonb_typeof(e.value) <> 'boolean')) THEN
    PERFORM core.fail('VALIDATION_FAILED',
      'privacy settings are public_shelf, show_collector_level and show_handle_on_purchases, each true or false');
  END IF;
  SELECT u.handle INTO cur FROM core.user_profile u WHERE u.id = actor FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    PERFORM core.fail('NOT_FOUND', 'finish onboarding first');
  END IF;
  IF update_profile.handle IS NOT NULL AND cur IS NOT NULL AND update_profile.handle <> cur THEN
    PERFORM core.fail('USERNAME_LOCKED', 'your username is already chosen and cannot be changed');
  END IF;
  IF update_profile.handle IS NOT NULL AND cur IS NULL THEN
    PERFORM core.handle_day_charge(actor, 1);
    PERFORM core.handle_claim_lock(update_profile.handle);
    IF core.handle_refusal(update_profile.handle, actor) IS NOT NULL THEN
      PERFORM core.fail('CONFLICT', 'this handle is not available');
    END IF;
  END IF;
  BEGIN
    UPDATE core.user_profile u
       SET handle = COALESCE(update_profile.handle, u.handle),
           privacy = CASE WHEN update_profile.privacy IS NULL THEN u.privacy ELSE u.privacy || update_profile.privacy END,
           research_opt_out = COALESCE(update_profile.research_opt_out, u.research_opt_out)
     WHERE u.id = actor;
  EXCEPTION WHEN unique_violation THEN
    PERFORM core.fail('CONFLICT', 'this handle is not available');   -- taken concurrently
  END;
  RETURN core.own_profile_json(actor);
END $$;
