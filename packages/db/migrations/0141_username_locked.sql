-- A username is chosen once (owner requirement, docs/decisions.md #20). NEW migration; core.update_profile is re-created from
-- its LATEST definition (0056) with only these changes:
--   * a handle that is already set cannot be changed: USERNAME_LOCKED (the same value is a no-op); an account with no handle may
--     set it once, as before;
--   * the "not available" test is core.handle_refusal (0140): reserved name, look-alike, or held by another account ignoring
--     case and confusable-folded; the claim is serialised by core.handle_claim_lock.
-- The format check, privacy and research opt-out are unchanged.

CREATE OR REPLACE FUNCTION core.update_profile(handle text, privacy jsonb, research_opt_out boolean) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET lock_timeout = '2s' AS $$
DECLARE
  actor uuid := core.actor_id();
  cur   text;
BEGIN
  IF actor IS NULL THEN
    PERFORM core.fail('FORBIDDEN', 'sign in to continue');
  END IF;
  IF update_profile.handle IS NOT NULL AND update_profile.handle !~ '^[a-z0-9-]{3,24}$' THEN
    PERFORM core.fail('VALIDATION_FAILED', 'a handle is 3-24 lowercase letters, digits or hyphens');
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
