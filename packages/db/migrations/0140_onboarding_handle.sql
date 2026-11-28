-- A handle in onboarding (owner: "Get the handle name in the onboarding"; docs/decisions.md #20).
-- NEW migration: nothing earlier is edited. Every function below that already existed is re-created from its
-- LATEST definition (core.onboarding_status_of and core.onboarding_status from 0075, core.provision_account from 0024)
-- with only the change named here.
--
--  1. The step. A player chooses a public handle (shown to players as their USERNAME) right after the phone step and
--     before the birthdate (the profile row that holds it exists from the phone step on; the account opens straight
--     after the birthdate, so it is chosen before anything of value exists). core.record_handle(handle) (app_pay, like
--     the other onboarding steps) stores it on the profile of the actor ONCE: any later change, by this function or by
--     core.update_profile (0141), is refused with USERNAME_LOCKED. An account that finished onboarding without one may
--     set it once the same way. Clearing or changing a username later is an owner/Super Admin action, not built (follow-up).
--  2. Rules. One set of rules for the read-only check, the step and the profile edit: the format of core.update_profile
--     (3 to 24 lower-case letters, digits and hyphens) with no leading, trailing or doubled hyphen (as for store handles,
--     packages/core validateHandle); a reserved name or look-alike (core.reserved_handles, core.handle_lookalike, 0056
--     and 0063) is NOT_ALLOWED; a handle another account holds, ignoring case and confusable-folded, is TAKEN. The web route also screens the
--     text (screenText) before it asks. core.handle_refusal is the single definition for the new functions;
--     core.update_profile keeps its own copy of the same two conditions (it is not touched here) and a test keeps the
--     two in agreement.
--  3. Availability check, read-only: core.handle_availability(handle) answers one of AVAILABLE, INVALID, NOT_ALLOWED or
--     TAKEN and nothing else (no holder, no id, no time). Per account, `handle_checks_per_minute` (30) and
--     `handle_checks_per_day` (300), both configuration with those defaults; beyond either it raises RATE_LIMITED, so a
--     script cannot walk the handle space with one account.
--  4. Suggestions: core.filter_available_handles(candidates) returns the candidates that are available, at most 12
--     candidates a call and `handle_suggestion_calls_per_hour` (120) calls an hour per account. The candidates are made by
--     the web server from a configured word list and a random number; nothing about the player goes in.
--  5. Status: core.onboarding_status_of and core.onboarding_status gain `hasHandle` and `handleRequired`. handleRequired
--     is true only while the account has no handle AND is not provisioned. EXISTING ACCOUNTS THAT FINISHED ONBOARDING
--     WITHOUT A HANDLE ARE NOT BLOCKED, NOT PROMPTED AND NOT CHANGED: for them the step counts as complete (handleRequired
--     false), they keep shopping, and they can still choose a handle from their profile (core.update_profile). No banner:
--     a handle is optional for them, and a prompt on every page is the more disruptive choice.
--  6. core.provision_account refuses an account that has no handle (VALIDATION_FAILED 'choose your handle first'), after
--     the phone, birthdate and adult checks and AFTER the early return for an account that already exists, so a provisioned
--     account is answered exactly as before.

-- ---------------------------------------------------------------- 2. one definition of "refused"
-- NULL when the handle may be used by `actor`; 'NOT_ALLOWED' for a reserved name or look-alike; 'TAKEN' for a handle
-- another account holds (ignoring case). The format is checked by the callers. Executable by no application role.
CREATE FUNCTION core.handle_refusal(h text, actor uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT CASE
    WHEN h = ANY (core.reserved_handles()) OR core.handle_lookalike(h) THEN 'NOT_ALLOWED'
    -- unique ignoring case AND confusable-folded (0 for o, 1 and i for l, rn for m, hyphens ignored, ...: the same
    -- folds the reserved-word rules use, both readings), so `l1ly` cannot be taken beside `lily`
    WHEN EXISTS (SELECT 1 FROM core.user_profile u
                  WHERE u.handle IS NOT NULL AND u.id IS DISTINCT FROM actor
                    AND (lower(u.handle) = lower(h)
                      OR core.handle_fold3(u.handle, true, true) = core.handle_fold3(h, true, true)
                      OR core.handle_fold3(u.handle, false, true) = core.handle_fold3(h, false, true)))
      THEN 'TAKEN'
  END
$$;

-- lookups by folded form stay an index scan
CREATE INDEX user_profile_handle_fold_lig ON core.user_profile (core.handle_fold3(handle, true, true))
  WHERE handle IS NOT NULL;
CREATE INDEX user_profile_handle_fold_plain ON core.user_profile (core.handle_fold3(handle, false, true))
  WHERE handle IS NOT NULL;

-- Serialises two people choosing look-alike handles at once (the unique index only catches identical ones).
-- Taken after the caller's own profile row lock; one advisory lock per call, so no order to get wrong.
CREATE FUNCTION core.handle_claim_lock(h text) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT pg_advisory_xact_lock(hashtextextended('core.handle:' || core.handle_fold3(h, true, true), 0))
$$;

CREATE FUNCTION core.handle_format_ok(h text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT h IS NOT NULL AND h ~ '^[a-z0-9-]{3,24}$' AND h !~ '^-|-$|--'
$$;

-- A per-account counter, committed with the call. The scope and window are fixed by the caller; the limit is configuration.
CREATE FUNCTION core.handle_rate(p_actor uuid, p_scope text, p_window int, p_key text, p_default int) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NOT core.rate_hit(p_scope, sha256(convert_to(p_scope || ':' || p_actor::text, 'UTF8')), p_window,
                       GREATEST(core.config_int(core.current_config_id(), ARRAY[p_key], p_default), 1)::int) THEN
    PERFORM core.fail('RATE_LIMITED', 'too many handle checks; wait a moment and try again');
  END IF;
END $$;

-- ---------------------------------------------------------------- 3. availability
CREATE FUNCTION core.handle_availability(p_handle text) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET lock_timeout = '2s' AS $$
DECLARE
  actor   uuid := core.actor_id();
  refusal text;
BEGIN
  IF actor IS NULL THEN
    PERFORM core.fail('FORBIDDEN', 'sign in to continue');
  END IF;
  PERFORM core.handle_rate(actor, 'handle.check.minute', 60, 'handle_checks_per_minute', 30);
  PERFORM core.handle_rate(actor, 'handle.check.day', 86400, 'handle_checks_per_day', 300);
  IF NOT core.handle_format_ok(p_handle) THEN
    RETURN 'INVALID';
  END IF;
  refusal := core.handle_refusal(p_handle, actor);
  RETURN COALESCE(refusal, 'AVAILABLE');
END $$;

-- ---------------------------------------------------------------- 4. suggestions
CREATE FUNCTION core.filter_available_handles(candidates text[]) RETURNS text[]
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
  PERFORM core.handle_rate(actor, 'handle.suggest.hour', 3600, 'handle_suggestion_calls_per_hour', 120);
  RETURN COALESCE((SELECT array_agg(t.c ORDER BY t.o)
                     FROM unnest(candidates) WITH ORDINALITY AS t(c, o)
                    WHERE core.handle_format_ok(t.c) AND core.handle_refusal(t.c, actor) IS NULL), ARRAY[]::text[]);
END $$;

-- ---------------------------------------------------------------- 1. the step
CREATE FUNCTION core.record_handle(p_handle text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET lock_timeout = '2s' AS $$
DECLARE
  actor uuid := core.actor_id();
  u     record;
BEGIN
  IF actor IS NULL THEN
    PERFORM core.fail('FORBIDDEN', 'sign in to continue');
  END IF;
  IF NOT core.handle_format_ok(p_handle) THEN
    PERFORM core.fail('VALIDATION_FAILED', 'a handle is 3 to 24 lowercase letters, digits and single inner hyphens');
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
    PERFORM core.fail('HANDLE_TAKEN', 'this handle is not available');
  END IF;
  BEGIN
    UPDATE core.user_profile p SET handle = p_handle WHERE p.id = actor;
  EXCEPTION WHEN unique_violation THEN
    PERFORM core.fail('HANDLE_TAKEN', 'this handle is not available');   -- taken concurrently
  END;
  RETURN core.onboarding_status_of(actor);
END $$;

-- ---------------------------------------------------------------- 5. status
CREATE OR REPLACE FUNCTION core.onboarding_status_of(actor uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT jsonb_build_object(
    'hasProfile', u.id IS NOT NULL,
    'phoneRecorded', COALESCE(u.phone_verified_at IS NOT NULL AND u.phone_fingerprint IS NOT NULL, false),
    'phoneVerified', COALESCE(u.phone_verified_at IS NOT NULL AND u.phone_fingerprint IS NOT NULL
                              AND u.phone_verified IS TRUE, false),
    'phoneReverifyRequired', COALESCE(u.phone_reverify_required, false),
    'hasHandle', COALESCE(u.handle IS NOT NULL, false),
    'handleRequired', COALESCE(u.id IS NOT NULL AND u.handle IS NULL AND u.provisioned_at IS NULL, false),
    'hasBirthdate', EXISTS (SELECT 1 FROM private.user_secret s WHERE s.user_id = actor),
    'isAdult', COALESCE(u.is_adult, false),
    'provisioned', COALESCE(u.provisioned_at IS NOT NULL, false),
    'pinSet', EXISTS (SELECT 1 FROM core.virtual_card vc
                       WHERE vc.user_id = actor AND vc.status IN ('ACTIVE', 'FROZEN') AND vc.pin_hash IS NOT NULL))
    FROM (SELECT actor AS id) a LEFT JOIN core.user_profile u ON u.id = a.id
$$;

DROP FUNCTION core.onboarding_status();
CREATE FUNCTION core.onboarding_status()
RETURNS TABLE (has_profile boolean, phone_verified boolean, has_birthdate boolean, is_adult boolean,
               provisioned boolean, pin_set boolean, phone_recorded boolean, phone_reverify_required boolean,
               has_handle boolean, handle_required boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  actor uuid := core.actor_id();
  s     jsonb;
BEGIN
  IF actor IS NULL THEN
    PERFORM core.fail('FORBIDDEN', 'sign in to continue');
  END IF;
  s := core.onboarding_status_of(actor);
  RETURN QUERY SELECT (s ->> 'hasProfile')::boolean, (s ->> 'phoneVerified')::boolean,
                      (s ->> 'hasBirthdate')::boolean, (s ->> 'isAdult')::boolean,
                      (s ->> 'provisioned')::boolean, (s ->> 'pinSet')::boolean,
                      (s ->> 'phoneRecorded')::boolean, (s ->> 'phoneReverifyRequired')::boolean,
                      (s ->> 'hasHandle')::boolean, (s ->> 'handleRequired')::boolean;
END $$;

-- ---------------------------------------------------------------- 6. provisioning (0024), with the handle required
CREATE OR REPLACE FUNCTION core.provision_account(email_fingerprint bytea, phone_fingerprint bytea, card_numbers text[],
                                                  alias text, upi_style_id text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET lock_timeout = '2s' AS $$
DECLARE
  actor      uuid := core.actor_id();
  prof       record;
  tombstoned boolean;
  existing   record;
  acct       uuid := core.uuid_v7();
  bank       uuid := core.uuid_v7();
  card       uuid := core.uuid_v7();
  chosen     text;
  candidate  text;
  journal    uuid;
  grant_id   uuid;
  cfg        int;
  amount     bigint := 0;
  conflict_msg constant text := 'This phone number or email already belongs to another account.';
BEGIN
  IF actor IS NULL THEN
    PERFORM core.fail('FORBIDDEN', 'sign in to continue');
  END IF;
  PERFORM ledger.require_read_committed();
  IF email_fingerprint IS NULL OR octet_length(email_fingerprint) <> 32
     OR (phone_fingerprint IS NOT NULL AND octet_length(phone_fingerprint) <> 32) THEN
    PERFORM core.fail('VALIDATION_FAILED', 'fingerprints are 32-byte HMACs');
  END IF;
  IF card_numbers IS NULL OR cardinality(card_numbers) NOT BETWEEN 1 AND 5
     OR array_ndims(card_numbers) <> 1
     OR EXISTS (SELECT 1 FROM unnest(card_numbers) n WHERE NOT core.is_delulu_card_number(n)) THEN
    PERFORM core.fail('VALIDATION_FAILED', 'give 1-5 candidate DeluluMart card numbers');
  END IF;
  IF alias IS NULL OR char_length(alias) NOT BETWEEN 3 AND 64
     OR upi_style_id IS NULL OR char_length(upi_style_id) NOT BETWEEN 3 AND 64 THEN
    PERFORM core.fail('VALIDATION_FAILED', 'alias and DeluluPay id are 3-64 characters');
  END IF;

  -- a presented fingerprint held by another account: one answer, whichever it is
  IF EXISTS (SELECT 1 FROM core.user_profile u
              WHERE u.id <> actor
                AND (u.email_fingerprint = provision_account.email_fingerprint
                  OR u.phone_fingerprint = provision_account.phone_fingerprint)) THEN
    PERFORM core.fail('CONFLICT', conflict_msg);
  END IF;
  -- the tombstone rule applies to the fingerprints stored on the profile AND to the ones
  -- presented now: a profile that somehow carries other fingerprints earns no grant for an
  -- identity that is tombstoned
  SELECT u.phone_verified_at IS NOT NULL AND u.phone_fingerprint IS NOT NULL AS phone_ok, u.is_adult, u.handle,
         EXISTS (SELECT 1 FROM private.user_secret s WHERE s.user_id = u.id) AS has_birthdate,
         core.identity_is_tombstoned(u.email_fingerprint, u.phone_fingerprint)
         OR core.identity_is_tombstoned(provision_account.email_fingerprint, provision_account.phone_fingerprint)
           AS tombstoned
    INTO prof
    FROM core.user_profile u WHERE u.id = actor FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM core.fail('PHONE_REQUIRED', 'verify your phone number first');
  END IF;
  tombstoned := prof.tombstoned;

  SELECT la.id AS ledger_account_id, ba.id AS bank_account_id, vc.id AS card_id, vc.card_number,
         w.available_paise, gr.journal_id, gr.id AS grant_id
    INTO existing
    FROM ledger.ledger_account la
    JOIN core.bank_account ba ON ba.ledger_account_id = la.id
    JOIN ledger.wallet w ON w.account_id = la.id
    JOIN core.virtual_card vc ON vc.bank_account_id = ba.id AND vc.status IN ('ACTIVE', 'FROZEN')
    LEFT JOIN ledger.grant_record gr ON gr.user_id = la.user_id AND gr.type = 'STARTER'
   WHERE la.user_id = actor;
  IF FOUND THEN
    RETURN jsonb_build_object('created', false, 'userId', actor, 'ledgerAccountId', existing.ledger_account_id,
      'bankAccountId', existing.bank_account_id, 'cardId', existing.card_id, 'cardNumber', existing.card_number,
      'walletPaise', existing.available_paise::text, 'starterJournalId', existing.journal_id,
      'grantRecordId', existing.grant_id);
  END IF;
  IF NOT prof.phone_ok THEN
    PERFORM core.fail('PHONE_REQUIRED', 'verify your phone number first');
  END IF;
  IF NOT prof.has_birthdate THEN
    PERFORM core.fail('VALIDATION_FAILED', 'record your birthdate first');
  END IF;
  IF NOT prof.is_adult THEN
    PERFORM core.fail('UNDERAGE', 'DeluluMart accounts are for adults');
  END IF;
  IF prof.handle IS NULL THEN
    PERFORM core.fail('VALIDATION_FAILED', 'choose your handle first');   -- 0140: a handle is required to finish onboarding
  END IF;

  SET CONSTRAINTS ALL DEFERRED;   -- whatever mode the caller left: the checks run below, synchronously
  INSERT INTO ledger.ledger_account (id, type, user_id) VALUES (acct, 'USER', actor);
  BEGIN
    INSERT INTO core.bank_account (id, user_id, ledger_account_id, alias, upi_style_id)
    VALUES (bank, actor, acct, alias, upi_style_id);
  EXCEPTION WHEN unique_violation THEN
    PERFORM core.fail('BUSY', 'could not open the account just now; try again');
  END;
  IF NOT tombstoned THEN
    cfg := core.current_config_id();
    IF cfg IS NULL THEN
      PERFORM core.fail('MAINTENANCE', 'no effective configuration version');
    END IF;
    amount := ledger.starter_grant_paise();   -- a product rule, never configuration
    journal := core.uuid_v7();
    grant_id := core.uuid_v7();
    INSERT INTO ledger.journal (id, event_type, config_version, funding_bank_account_id)
    VALUES (journal, 'STARTER_GRANT', cfg, bank);
    INSERT INTO ledger.posting (journal_id, account_id, amount, memo) VALUES
      (journal, '00000000-0000-7000-8000-000000000001', -amount, 'Starting grant'),
      (journal, acct, amount, 'Starting grant');
    INSERT INTO ledger.grant_record (id, user_id, journal_id, type, amount, utc_day)
    VALUES (grant_id, actor, journal, 'STARTER', amount, (now() AT TIME ZONE 'UTC')::date);
  END IF;
  INSERT INTO ledger.wallet (account_id, available_paise) VALUES (acct, amount);
  -- the first candidate nobody holds; a concurrent sign-up taking the same number moves us on
  FOREACH candidate IN ARRAY card_numbers LOOP
    CONTINUE WHEN EXISTS (SELECT 1 FROM core.virtual_card vc WHERE vc.card_number = candidate);
    BEGIN
      INSERT INTO core.virtual_card (id, user_id, bank_account_id, sequence, card_number, status)
      VALUES (card, actor, bank, 1, candidate, 'ACTIVE');
      chosen := candidate;
      EXIT;
    EXCEPTION WHEN unique_violation THEN
      NULL;
    END;
  END LOOP;
  IF chosen IS NULL THEN
    PERFORM core.fail('BUSY', 'could not open the account just now; try again');
  END IF;
  UPDATE core.user_profile SET provisioned_at = now() WHERE id = actor;

  SET CONSTRAINTS ALL IMMEDIATE;   -- every structural check, now (R9 seals the grant journal)
  SET CONSTRAINTS ALL DEFERRED;    -- back to the declared mode for the rest of the caller's transaction
  RETURN jsonb_build_object('created', true, 'userId', actor, 'ledgerAccountId', acct, 'bankAccountId', bank,
    'cardId', card, 'cardNumber', chosen, 'walletPaise', amount::text, 'starterJournalId', journal,
    'grantRecordId', grant_id);
END $$;

-- ---------------------------------------------------------------- grants
REVOKE ALL ON FUNCTION core.handle_claim_lock(text), core.handle_refusal(text, uuid), core.handle_format_ok(text),
  core.handle_rate(uuid, text, int, text, int), core.handle_availability(text),
  core.filter_available_handles(text[]), core.record_handle(text), core.onboarding_status() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.onboarding_status(), core.record_handle(text) TO app_pay;
GRANT EXECUTE ON FUNCTION core.handle_availability(text), core.filter_available_handles(text[]) TO app_web;
