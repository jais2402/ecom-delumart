-- The daily reconciliation (execution plan step 10; PRD R16 data operations, R9; docs/decisions.md #20).
--
--  * core.reconciliation_run: one append-only row per run: when, whether the books balanced, the names of the failing
--    identities, the totals the run saw (whole-paise strings and counts, no person), whether THIS run turned the
--    purchases switch off and the switch's own updated_at at that moment (so the console can tell "off because of
--    reconciliation" from "switched off by a person"). Never updated or deleted; no application role has any
--    privilege on it (the console reads through core.admin_reconciliation(), 0131).
--  * core.reconciliation_check() judges the books in ONE statement's snapshot (a STABLE function sees the snapshot of
--    its calling statement), so a purchase committing while it runs cannot produce a false mismatch. It repeats the
--    supply identity of 0111/0112 and adds the three checks of LLD 5.9 the identity does not hold: every journal sums
--    to zero, every wallet equals its account's postings, stock equals the available units, and every successful
--    payment has exactly one outcome.
--  * core.purchases_switch_off() is the one narrow way the system turns a switch off: it can only turn the
--    `purchases` switch OFF (never on, never another switch), writes the audit row (SYSTEM, hash-chained) and returns
--    the new updated_at; nobody may execute it directly.
--  * core.reconciliation_step() (app_jobs; the daily cron's jobs run calls it) is the whole job: a clean run is
--    skipped while the last run is ok and younger than `reconciliation_min_interval_seconds` (default one hour), a
--    run after a mismatch is never skipped (so a Super Admin who turns purchases back on is checked at once by the
--    next jobs run); concurrent runs take one advisory lock in turn; a mismatch stores the run, switches purchases
--    off (once: a run that finds them already off changes nothing and writes no audit row) and, when the problem is
--    new, writes ONE outbox alert row (ids and term names only, no person).
--  * Lock order: the reconciliation advisory lock (the application-level locks that precede any row lock, as the
--    payer lock of 0102 does), then the `purchases` switch row (FOR UPDATE, only on a mismatch; the same order as
--    admin_set_switch), then the audit chain head last, as every audit append does. Purchases only ever take the
--    switch row FOR SHARE and never wait on this function while holding the audit chain.
--  * app_jobs gains EXECUTE on core.reconciliation_step() only and LOSES core.reconciliation_identity() (the step
--    reads the identity itself as the owner; the jobs role no longer needs the totals).

-- ---------------------------------------------------------------- the names (mirrors RECONCILIATION_TERMS in packages/core)
CREATE FUNCTION core.reconciliation_term_names() RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT ARRAY['JOURNALS_BALANCED', 'WALLETS_MATCH_POSTINGS', 'LEDGER_CONSERVED', 'PURCHASE_SINK', 'PLATFORM_MINT',
               'MEMBERSHIP_PRICES', 'GRANTS', 'STOCK_MATCHES_UNITS', 'ONE_OUTCOME_PER_PAYMENT', 'UNEXPLAINED']::text[]
$$;

-- ---------------------------------------------------------------- the history
CREATE TABLE core.reconciliation_run (
  id                     uuid PRIMARY KEY,
  ran_at                 timestamptz NOT NULL,
  ok                     boolean NOT NULL,
  failing_terms          text[] NOT NULL DEFAULT '{}',
  totals                 jsonb NOT NULL,
  purchases_switched_off boolean NOT NULL DEFAULT false,
  switch_off_at          timestamptz,
  CONSTRAINT reconciliation_ok_means_no_terms CHECK (ok = (cardinality(failing_terms) = 0)),
  CONSTRAINT reconciliation_known_terms CHECK (failing_terms <@ core.reconciliation_term_names()),
  CONSTRAINT reconciliation_switch_off_needs_mismatch CHECK (NOT purchases_switched_off OR NOT ok),
  CONSTRAINT reconciliation_switch_off_time CHECK (purchases_switched_off = (switch_off_at IS NOT NULL))
);
CREATE INDEX reconciliation_run_recent ON core.reconciliation_run (ran_at DESC, id DESC);
ALTER TABLE core.reconciliation_run ENABLE ROW LEVEL SECURITY;
CREATE POLICY owner_only ON core.reconciliation_run USING (false) WITH CHECK (false);
REVOKE ALL ON core.reconciliation_run FROM PUBLIC, anon, authenticated, app_web, app_pay, app_jobs, npc_worker, research_ro;
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE ON core.reconciliation_run
  FOR EACH ROW EXECUTE FUNCTION audit.forbid_change();
CREATE TRIGGER no_truncate BEFORE TRUNCATE ON core.reconciliation_run
  FOR EACH STATEMENT EXECUTE FUNCTION audit.forbid_change();

-- ---------------------------------------------------------------- the setting (invariant 10)
-- Clamped to 0 .. 1 day; 0 means "check on every call".
CREATE FUNCTION core.reconciliation_min_interval_seconds() RETURNS int
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT GREATEST(0, LEAST(core.config_int(core.current_config_id(), ARRAY['reconciliation_min_interval_seconds'], 3600), 86400))::int
$$;

-- ---------------------------------------------------------------- the judgement (one snapshot)
CREATE FUNCTION core.reconciliation_check() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_id         jsonb := core.reconciliation_identity();
  v_unbalanced bigint;
  v_wallets    bigint;
  v_stock      bigint;
  v_outcomes   bigint;
  v_failing    text[] := '{}';
  v_identity_failed boolean;
BEGIN
  SELECT count(*) INTO v_unbalanced FROM (SELECT 1 FROM ledger.posting GROUP BY journal_id HAVING SUM(amount) <> 0) x;
  SELECT count(*) INTO v_wallets
    FROM ledger.wallet w
    LEFT JOIN (SELECT account_id, SUM(amount) s FROM ledger.posting GROUP BY account_id) p USING (account_id)
   WHERE w.available_paise <> COALESCE(p.s, 0);
  SELECT (SELECT count(*) FROM core.product p
           WHERE p.inventory_mode <> 'UNLIMITED_SEED'
             AND p.available_units <> (SELECT count(*) FROM core.inventory_unit u WHERE u.product_id = p.id AND u.state = 'AVAILABLE'))
       + (SELECT count(*) FROM core.warehouse w
           WHERE w.used <> (SELECT count(*) FROM core.inventory_unit u WHERE u.warehouse_id = w.id AND u.state = 'AVAILABLE'))
    INTO v_stock;
  SELECT count(*) INTO v_outcomes FROM core.payment_attempt a
   WHERE a.state = 'SUCCEEDED'
     AND (SELECT count(*) FROM core.order_group g WHERE g.payment_attempt_id = a.id)
       + (SELECT count(*) FROM core.company_registration r WHERE r.payment_attempt_id = a.id)
       + (SELECT count(*) FROM core.membership m WHERE m.payment_attempt_id = a.id) <> 1;

  -- the names, in the order of core.reconciliation_term_names()
  IF v_unbalanced > 0 THEN v_failing := array_append(v_failing, 'JOURNALS_BALANCED'); END IF;
  IF v_wallets > 0 THEN v_failing := array_append(v_failing, 'WALLETS_MATCH_POSTINGS'); END IF;
  IF (v_id ->> 'conserved') IS DISTINCT FROM 'true' THEN v_failing := array_append(v_failing, 'LEDGER_CONSERVED'); END IF;
  IF (v_id ->> 'purchaseSinkExplained') IS DISTINCT FROM 'true' THEN v_failing := array_append(v_failing, 'PURCHASE_SINK'); END IF;
  IF (v_id ->> 'platformMintExplained') IS DISTINCT FROM 'true' THEN v_failing := array_append(v_failing, 'PLATFORM_MINT'); END IF;
  IF (v_id ->> 'membershipExplained') IS DISTINCT FROM 'true' THEN v_failing := array_append(v_failing, 'MEMBERSHIP_PRICES'); END IF;
  IF (v_id ->> 'grantsExplained') IS DISTINCT FROM 'true' THEN v_failing := array_append(v_failing, 'GRANTS'); END IF;
  IF v_stock > 0 THEN v_failing := array_append(v_failing, 'STOCK_MATCHES_UNITS'); END IF;
  IF v_outcomes > 0 THEN v_failing := array_append(v_failing, 'ONE_OUTCOME_PER_PAYMENT'); END IF;
  -- the identity says it failed but no named term did: say so rather than report a clean run
  v_identity_failed := (v_id ->> 'ok') IS DISTINCT FROM 'true';
  IF v_identity_failed AND NOT (v_failing && ARRAY['LEDGER_CONSERVED', 'PURCHASE_SINK', 'PLATFORM_MINT', 'MEMBERSHIP_PRICES', 'GRANTS']) THEN
    v_failing := array_append(v_failing, 'UNEXPLAINED');
  END IF;

  RETURN jsonb_build_object(
    'ok', cardinality(v_failing) = 0,
    'failingTerms', to_jsonb(v_failing),
    -- whole-paise strings and counts only (no person): the identity's own totals plus the three counts
    'totals', v_id || jsonb_build_object('unbalancedJournals', v_unbalanced, 'walletMismatches', v_wallets,
                                         'stockMismatches', v_stock, 'paymentsWithoutOneOutcome', v_outcomes));
END $$;

-- ---------------------------------------------------------------- the narrow switch-off
-- Turns the purchases switch OFF and nothing else. Returns the new updated_at, or NULL when it was already off (nothing
-- changes, nothing is audited). There is no way in here to turn a switch on: turning purchases back on stays the Super
-- Admin's action (core.admin_set_switch).
CREATE FUNCTION core.purchases_switch_off(p_run uuid, p_terms text[]) RETURNS timestamptz
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET lock_timeout = '2s' AS $$
DECLARE
  v_sw core.system_switch;
  v_at timestamptz;
BEGIN
  SELECT * INTO v_sw FROM core.system_switch sw WHERE sw.name = 'purchases' FOR UPDATE;
  IF NOT FOUND OR NOT v_sw.enabled THEN
    RETURN NULL;
  END IF;
  v_at := clock_timestamp();
  UPDATE core.system_switch sw SET enabled = false, updated_at = v_at WHERE sw.name = 'purchases';
  PERFORM audit.append_chained(NULL, 'SYSTEM', 'reconciliation.purchases_off', 'system_switch', 'purchases',
    'the daily reconciliation found a mismatch: ' || array_to_string(p_terms, ', '),
    jsonb_build_object('runId', p_run, 'terms', to_jsonb(p_terms), 'previous', true));
  RETURN v_at;
END $$;

-- ---------------------------------------------------------------- the job
CREATE FUNCTION core.reconciliation_step() RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET lock_timeout = '2s' AS $$
DECLARE
  v_now   timestamptz := clock_timestamp();
  v_every int := core.reconciliation_min_interval_seconds();
  v_last  core.reconciliation_run;
  v_check jsonb;
  v_ok    boolean;
  v_terms text[];
  v_run   uuid := core.uuid_v7();
  v_off   timestamptz;
  v_alert boolean := false;
BEGIN
  PERFORM ledger.require_read_committed();
  -- concurrent runs take turns (an application-level lock, before any row lock)
  PERFORM core.lock_actor('core.reconciliation', '00000000-0000-0000-0000-000000000000'::uuid);
  SELECT * INTO v_last FROM core.reconciliation_run r ORDER BY r.ran_at DESC, r.id DESC LIMIT 1;
  IF v_last.id IS NOT NULL AND v_last.ok AND v_last.ran_at > v_now - make_interval(secs => v_every) THEN
    RETURN jsonb_build_object('skipped', true, 'ok', true, 'ranAt', v_last.ran_at);
  END IF;

  v_check := core.reconciliation_check();   -- one statement, one snapshot
  v_ok := (v_check ->> 'ok')::boolean;
  v_terms := ARRAY(SELECT jsonb_array_elements_text(v_check -> 'failingTerms'));

  IF NOT v_ok THEN
    v_off := core.purchases_switch_off(v_run, v_terms);
    -- one alert per problem: a new episode, new terms, or the run that switched purchases off
    v_alert := v_off IS NOT NULL OR v_last.id IS NULL OR v_last.ok OR v_last.failing_terms IS DISTINCT FROM v_terms;
  END IF;

  INSERT INTO core.reconciliation_run (id, ran_at, ok, failing_terms, totals, purchases_switched_off, switch_off_at)
  VALUES (v_run, v_now, v_ok, v_terms, v_check -> 'totals', v_off IS NOT NULL, v_off);

  IF v_alert THEN
    -- ids and term names only (invariant 8); the relay turns it into the alert to the Super Admin
    INSERT INTO audit.outbox (event_id, type, aggregate_id, payload, payload_version)
    VALUES (core.uuid_v7(), 'reconciliation_mismatch', v_run,
            jsonb_build_object('runId', v_run, 'ranAt', v_now, 'terms', to_jsonb(v_terms),
                               'purchasesSwitchedOff', v_off IS NOT NULL), 1);
  END IF;
  RETURN jsonb_build_object('skipped', false, 'runId', v_run, 'ranAt', v_now, 'ok', v_ok,
                            'failingTerms', to_jsonb(v_terms), 'switchedOff', v_off IS NOT NULL);
END $$;

-- ---------------------------------------------------------------- privileges
REVOKE ALL ON FUNCTION core.reconciliation_term_names(), core.reconciliation_min_interval_seconds(),
  core.reconciliation_check(), core.purchases_switch_off(uuid, text[]), core.reconciliation_step()
  FROM PUBLIC, anon, authenticated, app_web, app_pay, app_jobs, npc_worker, research_ro;
-- the one function the jobs role gains; it no longer needs the identity's totals itself
GRANT EXECUTE ON FUNCTION core.reconciliation_step() TO app_jobs;
REVOKE EXECUTE ON FUNCTION core.reconciliation_identity() FROM app_jobs;
