-- Review fixes, round two (docs/decisions.md #25). NEW migration; 0140 to 0142 are never edited.
--
--  1. core.update_profile (from 0142) refuses ANY handle argument (VALIDATION_FAILED): a username is set only by core.record_handle,
--     so the daily budget charged there cannot be rolled back by a refusal raised elsewhere, and a direct call cannot set or
--     probe a handle. Privacy and research opt-out are unchanged. (This supersedes the 0141/0142 notes about update_profile
--     setting a first username.)
--  2. core.provision_account (from 0140) answers DELULUPAY_ID_TAKEN when the DeluluPay id presented is already held, before any
--     insert; a lock timeout or a race on the unique index stays BUSY. The caller falls back to a random id only for the former.

CREATE OR REPLACE FUNCTION core.update_profile(handle text, privacy jsonb, research_opt_out boolean) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET lock_timeout = '2s' AS $$
DECLARE
  actor uuid := core.actor_id();
BEGIN
  IF actor IS NULL THEN
    PERFORM core.fail('FORBIDDEN', 'sign in to continue');
  END IF;
  IF update_profile.handle IS NOT NULL THEN
    -- a username is set only by core.record_handle (0140): that is where it is charged against the daily budget
    PERFORM core.fail('VALIDATION_FAILED', 'choose your username in the username step');
  END IF;
  IF update_profile.privacy IS NOT NULL AND (
       jsonb_typeof(update_profile.privacy) <> 'object'
       OR EXISTS (SELECT 1 FROM jsonb_each(update_profile.privacy) e
                   WHERE e.key <> ALL (core.privacy_keys()) OR jsonb_typeof(e.value) <> 'boolean')) THEN
    PERFORM core.fail('VALIDATION_FAILED',
      'privacy settings are public_shelf, show_collector_level and show_handle_on_purchases, each true or false');
  END IF;
  PERFORM 1 FROM core.user_profile u WHERE u.id = actor FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    PERFORM core.fail('NOT_FOUND', 'finish onboarding first');
  END IF;
  BEGIN
    UPDATE core.user_profile u
       SET privacy = CASE WHEN update_profile.privacy IS NULL THEN u.privacy ELSE u.privacy || update_profile.privacy END,
           research_opt_out = COALESCE(update_profile.research_opt_out, u.research_opt_out)
     WHERE u.id = actor;
  END;
  RETURN core.own_profile_json(actor);
END $$;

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

  -- the DeluluPay id presented is already held (a distinct answer, so the caller can fall back to a random id;
  -- a lock timeout or a race stays BUSY)
  IF EXISTS (SELECT 1 FROM core.bank_account ba WHERE ba.upi_style_id = provision_account.upi_style_id) THEN
    PERFORM core.fail('DELULUPAY_ID_TAKEN', 'that DeluluPay id is already held');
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
