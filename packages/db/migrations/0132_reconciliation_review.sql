-- Review round 1 of the daily reconciliation (docs/decisions.md #22). 0130 and 0131 are not edited; every function below is
-- re-created from its 0130/0131 definition with the changes named.
--
--  Major 1 (false negatives, each reproduced with a planted fault): core.reconciliation_check() gains
--    COMPANY_REGISTRATION_RECORDS  SINK and MINT of COMPANY_REGISTRATION journals equal the registration records' fees and
--                                  sponsorships (and the formation_sponsorship records);
--    UNBACKED_EVENTS               MINT only under the event types that have a record table (grants, purchases with a
--                                  platform coupon, company registrations), SINK only under purchases, memberships and
--                                  company registrations, and every COMPENSATION, REVERSAL, ACCOUNT_RETIREMENT and
--                                  WAREHOUSE_PURCHASE journal (none is built yet) is tied to an audit row that names it
--                                  (audit_log.target_type = 'journal', target_id = the journal id) or the run fails;
--    PURCHASE_JOURNALS_HAVE_ORDERS every PURCHASE journal belongs to an order group;
--    ORDERS_MATCH_POSTINGS         per order group the buyer's debit equals the order total; per company seller order the
--                                  credits attributed to it equal net_paise and sit on the company owner's account.
--  Major 2 (LLD 5.9 items 4 and 5): EDITION_SUPPLY (an exclusive edition's supply equals the count of its units in every
--    state), ISSUED_UNITS_MATCH_ORDERS (an ISSUED or REVOKED_ISSUED unit is on an order line that names it and has an
--    ownership; an AVAILABLE or RETIRED_UNSOLD unit is on none; an order line's unit is issued) and ONE_JOURNAL_PER_PAYMENT
--    (each SUCCEEDED attempt has exactly one journal of the kind its outcome needs).
--  Minor 2: core.reconciliation_step() no longer carries a fixed lock timeout of its own: the caller sets the lock and
--    statement timeouts from configuration (the web server's jobs configuration). If the lock for the switch-off times out
--    on a mismatch, the run is STILL stored with the mismatch, an alert is written, and the next run retries the
--    switch-off. core.admin_health() reports reconciliation status 'stale' when the newest run is older than
--    `reconciliation_stale_seconds` (default 25 hours); a mismatch is reported as a mismatch however old.
--  Minor 3: the run's time is taken after the turn-taking row lock (core.actor_lock, core.lock_actor) is held.
--  Minor 3b: a mismatch row is stored only when the failing term set changed, the previous run was clean, this run switched
--    purchases off, or the previous row is older than `reconciliation_min_interval_seconds`; the switch-off is attempted on
--    every run that finds a mismatch whatever is stored.
--  (The per-order check is served by the existing partial index posting_seller_order of 0006.)

CREATE OR REPLACE FUNCTION core.reconciliation_term_names() RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT ARRAY['JOURNALS_BALANCED', 'WALLETS_MATCH_POSTINGS', 'LEDGER_CONSERVED', 'PURCHASE_SINK', 'PLATFORM_MINT',
               'MEMBERSHIP_PRICES', 'GRANTS', 'COMPANY_REGISTRATION_RECORDS', 'UNBACKED_EVENTS',
               'PURCHASE_JOURNALS_HAVE_ORDERS', 'ORDERS_MATCH_POSTINGS', 'STOCK_MATCHES_UNITS', 'EDITION_SUPPLY',
               'ISSUED_UNITS_MATCH_ORDERS', 'ONE_OUTCOME_PER_PAYMENT', 'ONE_JOURNAL_PER_PAYMENT', 'UNEXPLAINED']::text[]
$$;


-- The newest run is "stale" after this many seconds (default 25 hours; clamped to 1 hour .. 30 days).
CREATE FUNCTION core.reconciliation_stale_seconds() RETURNS int
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT GREATEST(3600, LEAST(core.config_int(core.current_config_id(), ARRAY['reconciliation_stale_seconds'], 90000), 2592000))::int
$$;
REVOKE ALL ON FUNCTION core.reconciliation_stale_seconds()
  FROM PUBLIC, anon, authenticated, app_web, app_pay, app_jobs, npc_worker, research_ro;

-- ---------------------------------------------------------------- the judgement (one snapshot)
CREATE OR REPLACE FUNCTION core.reconciliation_check() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_id         jsonb := core.reconciliation_identity();
  v_mint       jsonb := v_id -> 'mintedByEvent';
  v_sink       jsonb := v_id -> 'sunkByEvent';
  v_unbalanced bigint;
  v_wallets    bigint;
  v_stock      bigint;
  v_outcomes   bigint;
  v_journals   bigint;
  v_cr_bad     boolean;
  v_unbacked   bigint;
  v_no_order   bigint;
  v_orders     bigint;
  v_supply     bigint;
  v_units      bigint;
  v_failing    text[] := '{}';
  v_identity_failed boolean;
  v_cr_fee     bigint;
  v_cr_spons   bigint;
  v_cr_rows    bigint;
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
  -- LLD 5.9 item 5: each successful payment has exactly one journal, of the kind its outcome needs
  SELECT count(*) INTO v_journals FROM core.payment_attempt a
   WHERE a.state = 'SUCCEEDED'
     AND (SELECT count(*) FROM core.order_group g JOIN ledger.journal j ON j.id = g.journal_id AND j.event_type = 'PURCHASE'
           WHERE g.payment_attempt_id = a.id)
       + (SELECT count(*) FROM core.company_registration r JOIN ledger.journal j ON j.id = r.journal_id AND j.event_type = 'COMPANY_REGISTRATION'
           WHERE r.payment_attempt_id = a.id)
       + (SELECT count(*) FROM core.membership m JOIN ledger.journal j ON j.id = m.journal_id AND j.event_type = 'MEMBERSHIP'
           WHERE m.payment_attempt_id = a.id) <> 1;

  -- company registrations: the sink is the fees, the mint is the sponsorships (records and sponsorship rows agree)
  SELECT COALESCE(SUM(r.fee_paise), 0), COALESCE(SUM(r.sponsorship_paise), 0) INTO v_cr_fee, v_cr_spons FROM core.company_registration r;
  SELECT COALESCE(SUM(f.amount_paise), 0) INTO v_cr_rows FROM core.formation_sponsorship f;
  v_cr_bad := COALESCE((v_sink ->> 'COMPANY_REGISTRATION')::bigint, 0) <> v_cr_fee
           OR COALESCE((v_mint ->> 'COMPANY_REGISTRATION')::bigint, 0) <> v_cr_spons
           OR v_cr_rows <> v_cr_spons;

  -- money that appears or disappears under an event type with no record table needs an audit row naming the journal
  SELECT count(*) INTO v_unbacked FROM ledger.journal j
   WHERE NOT EXISTS (SELECT 1 FROM audit.audit_log l WHERE l.target_type = 'journal' AND l.target_id = j.id::text)
     AND (j.event_type IN ('COMPENSATION', 'REVERSAL', 'ACCOUNT_RETIREMENT', 'WAREHOUSE_PURCHASE')
          OR EXISTS (SELECT 1 FROM ledger.posting p JOIN ledger.ledger_account a ON a.id = p.account_id
                      WHERE p.journal_id = j.id
                        AND ((a.type = 'MINT' AND j.event_type NOT IN ('STARTER_GRANT', 'RELIEF_GRANT', 'PURCHASE', 'COMPANY_REGISTRATION'))
                          OR (a.type = 'SINK' AND j.event_type NOT IN ('PURCHASE', 'COMPANY_REGISTRATION', 'MEMBERSHIP')))));

  SELECT count(*) INTO v_no_order FROM ledger.journal j
   WHERE j.event_type = 'PURCHASE' AND NOT EXISTS (SELECT 1 FROM core.order_group g WHERE g.journal_id = j.id);

  -- per order: the buyer's debit is the total; a company seller's credits are its net, on the company owner's account
  SELECT (SELECT count(*) FROM core.order_group g
           WHERE COALESCE((SELECT SUM(p.amount) FROM ledger.posting p JOIN ledger.ledger_account a ON a.id = p.account_id
                            WHERE p.journal_id = g.journal_id AND a.user_id = g.buyer_user_id), 0) <> -g.total_paise)
       + (SELECT count(*) FROM core.seller_order so JOIN core.company c ON c.id = so.company_id
           WHERE COALESCE((SELECT SUM(p.amount) FROM ledger.posting p WHERE p.seller_order_id = so.id), 0) <> so.net_paise
              OR EXISTS (SELECT 1 FROM ledger.posting p JOIN ledger.ledger_account a ON a.id = p.account_id
                          WHERE p.seller_order_id = so.id AND a.user_id IS DISTINCT FROM c.owner_user_id))
    INTO v_orders;

  -- LLD 5.9 item 4: an exclusive edition's supply is its units in every state; an issued unit is on an order line that
  -- names it and has an ownership; an order line's unit is issued
  SELECT count(*) INTO v_supply FROM core.product p
   WHERE p.inventory_mode = 'EXCLUSIVE' AND p.exclusive_supply IS NOT NULL
     AND EXISTS (SELECT 1 FROM core.inventory_unit u WHERE u.product_id = p.id)
     AND p.exclusive_supply <> (SELECT count(*) FROM core.inventory_unit u WHERE u.product_id = p.id AND u.state IN ('AVAILABLE', 'ISSUED', 'RETIRED_UNSOLD', 'REVOKED_ISSUED'));
  SELECT (SELECT count(*) FROM core.inventory_unit u
           WHERE (u.state IN ('ISSUED', 'REVOKED_ISSUED')
                  AND NOT EXISTS (SELECT 1 FROM core.order_line ol WHERE ol.id = u.order_line_id AND ol.inventory_unit_id = u.id
                                     AND ol.product_id = u.product_id))
              OR (u.state = 'ISSUED' AND NOT EXISTS (SELECT 1 FROM core.ownership o WHERE o.order_line_id = u.order_line_id))
              OR (u.state IN ('AVAILABLE', 'RETIRED_UNSOLD') AND u.order_line_id IS NOT NULL))
       + (SELECT count(*) FROM core.order_line ol
           WHERE ol.inventory_unit_id IS NOT NULL
             AND NOT EXISTS (SELECT 1 FROM core.inventory_unit u WHERE u.id = ol.inventory_unit_id
                                AND u.state IN ('ISSUED', 'REVOKED_ISSUED') AND u.order_line_id = ol.id))
    INTO v_units;

  -- the names, in the order of core.reconciliation_term_names()
  IF v_unbalanced > 0 THEN v_failing := array_append(v_failing, 'JOURNALS_BALANCED'); END IF;
  IF v_wallets > 0 THEN v_failing := array_append(v_failing, 'WALLETS_MATCH_POSTINGS'); END IF;
  IF (v_id ->> 'conserved') IS DISTINCT FROM 'true' THEN v_failing := array_append(v_failing, 'LEDGER_CONSERVED'); END IF;
  IF (v_id ->> 'purchaseSinkExplained') IS DISTINCT FROM 'true' THEN v_failing := array_append(v_failing, 'PURCHASE_SINK'); END IF;
  IF (v_id ->> 'platformMintExplained') IS DISTINCT FROM 'true' THEN v_failing := array_append(v_failing, 'PLATFORM_MINT'); END IF;
  IF (v_id ->> 'membershipExplained') IS DISTINCT FROM 'true' THEN v_failing := array_append(v_failing, 'MEMBERSHIP_PRICES'); END IF;
  IF (v_id ->> 'grantsExplained') IS DISTINCT FROM 'true' THEN v_failing := array_append(v_failing, 'GRANTS'); END IF;
  IF v_cr_bad THEN v_failing := array_append(v_failing, 'COMPANY_REGISTRATION_RECORDS'); END IF;
  IF v_unbacked > 0 THEN v_failing := array_append(v_failing, 'UNBACKED_EVENTS'); END IF;
  IF v_no_order > 0 THEN v_failing := array_append(v_failing, 'PURCHASE_JOURNALS_HAVE_ORDERS'); END IF;
  IF v_orders > 0 THEN v_failing := array_append(v_failing, 'ORDERS_MATCH_POSTINGS'); END IF;
  IF v_stock > 0 THEN v_failing := array_append(v_failing, 'STOCK_MATCHES_UNITS'); END IF;
  IF v_supply > 0 THEN v_failing := array_append(v_failing, 'EDITION_SUPPLY'); END IF;
  IF v_units > 0 THEN v_failing := array_append(v_failing, 'ISSUED_UNITS_MATCH_ORDERS'); END IF;
  IF v_outcomes > 0 THEN v_failing := array_append(v_failing, 'ONE_OUTCOME_PER_PAYMENT'); END IF;
  IF v_journals > 0 THEN v_failing := array_append(v_failing, 'ONE_JOURNAL_PER_PAYMENT'); END IF;
  -- the identity says it failed but no named term did: say so rather than report a clean run
  v_identity_failed := (v_id ->> 'ok') IS DISTINCT FROM 'true';
  IF v_identity_failed AND NOT (v_failing && ARRAY['LEDGER_CONSERVED', 'PURCHASE_SINK', 'PLATFORM_MINT', 'MEMBERSHIP_PRICES', 'GRANTS']) THEN
    v_failing := array_append(v_failing, 'UNEXPLAINED');
  END IF;

  RETURN jsonb_build_object(
    'ok', cardinality(v_failing) = 0,
    'failingTerms', to_jsonb(v_failing),
    -- whole-paise strings and counts only (no person): the identity's own totals plus the counts
    'totals', v_id || jsonb_build_object('unbalancedJournals', v_unbalanced, 'walletMismatches', v_wallets,
                                         'stockMismatches', v_stock, 'paymentsWithoutOneOutcome', v_outcomes,
                                         'paymentsWithoutOneJournal', v_journals, 'unbackedJournals', v_unbacked,
                                         'purchaseJournalsWithoutOrder', v_no_order, 'ordersOffTheirPostings', v_orders,
                                         'editionsOffSupply', v_supply, 'unitsOffTheirOrders', v_units));
END $$;

-- ---------------------------------------------------------------- the job
-- No `SET lock_timeout` of its own any more: the caller sets the lock and statement timeouts from configuration.
CREATE OR REPLACE FUNCTION core.reconciliation_step() RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_now   timestamptz;
  v_every int := core.reconciliation_min_interval_seconds();
  v_last  core.reconciliation_run;
  v_check jsonb;
  v_ok    boolean;
  v_terms text[];
  v_run   uuid := core.uuid_v7();
  v_off   timestamptz;
  v_off_failed boolean := false;
  v_alert boolean := false;
  v_store boolean := true;
BEGIN
  PERFORM ledger.require_read_committed();
  -- concurrent runs take turns (a row lock on core.actor_lock, before any other row lock)
  PERFORM core.lock_actor('core.reconciliation', '00000000-0000-0000-0000-000000000000'::uuid);
  v_now := clock_timestamp();   -- after the lock: the time this run actually judged the books
  SELECT * INTO v_last FROM core.reconciliation_run r ORDER BY r.ran_at DESC, r.id DESC LIMIT 1;
  IF v_last.id IS NOT NULL AND v_last.ok AND v_last.ran_at > v_now - make_interval(secs => v_every) THEN
    RETURN jsonb_build_object('skipped', true, 'stored', false, 'ok', true, 'ranAt', v_last.ran_at);
  END IF;

  v_check := core.reconciliation_check();   -- one statement, one snapshot
  v_ok := (v_check ->> 'ok')::boolean;
  v_terms := ARRAY(SELECT jsonb_array_elements_text(v_check -> 'failingTerms'));

  IF NOT v_ok THEN
    -- every run that finds a mismatch tries to switch purchases off; if the lock cannot be had in time the mismatch is
    -- STILL recorded below and the next run tries again (a found mismatch is never dropped)
    BEGIN
      v_off := core.purchases_switch_off(v_run, v_terms);
    EXCEPTION WHEN lock_not_available THEN
      v_off := NULL;
      v_off_failed := true;
    END;
    -- a row only when it is news: the first mismatch after a clean run, new terms, a switch-off or failed switch-off, or an interval has passed
    v_store := v_last.id IS NULL OR v_last.ok OR v_last.failing_terms IS DISTINCT FROM v_terms OR v_off IS NOT NULL
               OR v_off_failed OR v_last.ran_at <= v_now - make_interval(secs => v_every);
    -- one alert per problem (always with a stored row, which the alert names)
    v_alert := v_store AND (v_off IS NOT NULL OR v_last.id IS NULL OR v_last.ok OR v_last.failing_terms IS DISTINCT FROM v_terms);
  END IF;

  IF v_store THEN
    INSERT INTO core.reconciliation_run (id, ran_at, ok, failing_terms, totals, purchases_switched_off, switch_off_at)
    VALUES (v_run, v_now, v_ok, v_terms, v_check -> 'totals', v_off IS NOT NULL, v_off);
  END IF;

  IF v_alert THEN
    -- ids and term names only (invariant 8); the relay turns it into the alert to the Super Admin
    INSERT INTO audit.outbox (event_id, type, aggregate_id, payload, payload_version)
    VALUES (core.uuid_v7(), 'reconciliation_mismatch', v_run,
            jsonb_build_object('runId', v_run, 'ranAt', v_now, 'terms', to_jsonb(v_terms),
                               'purchasesSwitchedOff', v_off IS NOT NULL), 1);
  END IF;
  RETURN jsonb_build_object('skipped', false, 'stored', v_store, 'runId', CASE WHEN v_store THEN v_run END,
                            'ranAt', v_now, 'ok', v_ok, 'failingTerms', to_jsonb(v_terms),
                            'switchedOff', v_off IS NOT NULL, 'switchOffFailed', v_off_failed);
END $$;

-- ---------------------------------------------------------------- the console's reads
CREATE OR REPLACE FUNCTION core.admin_reconciliation(p_limit int DEFAULT 30) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_actor uuid := core.admin_actor();   -- FORBIDDEN for anyone else, before anything is read
  v_limit int := GREATEST(1, LEAST(COALESCE(p_limit, 30), 100));
BEGIN
  RETURN jsonb_build_object(
    'purchases', core.purchases_switch_view(),
    'intervalSeconds', core.reconciliation_min_interval_seconds(),
    'staleSeconds', core.reconciliation_stale_seconds(),
    'runs', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'id', r.id, 'ranAt', r.ran_at, 'ok', r.ok, 'failingTerms', to_jsonb(r.failing_terms),
               'switchedOff', r.purchases_switched_off, 'totals', r.totals) ORDER BY r.ran_at DESC, r.id DESC)
        FROM (SELECT * FROM core.reconciliation_run x ORDER BY x.ran_at DESC, x.id DESC LIMIT v_limit) r), '[]'::jsonb));
END $$;

CREATE OR REPLACE FUNCTION core.admin_health() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_migration text;
  v_run       core.reconciliation_run;
BEGIN
  PERFORM core.admin_actor();   -- FORBIDDEN unless the signed-in Super Admin
  IF to_regclass('public.schema_migrations') IS NOT NULL THEN
    EXECUTE 'SELECT max(version) FROM public.schema_migrations' INTO v_migration;
  END IF;
  SELECT * INTO v_run FROM core.reconciliation_run r ORDER BY r.ran_at DESC, r.id DESC LIMIT 1;
  RETURN jsonb_build_object(
    'migrationVersion', v_migration,
    'phoneVerification', core.phone_verification_mode(),
    'sessionMaxAgeSeconds', core.session_max_age_seconds(),
    'jobsLastRunAt', (SELECT to_char(h.last_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
                        FROM core.jobs_heartbeat h WHERE h.kind = 'run'),
    'jobsRuns', (SELECT h.runs FROM core.jobs_heartbeat h WHERE h.kind = 'run'),
    'reconciliation', jsonb_build_object(
      'lastRunAt', CASE WHEN v_run.id IS NULL THEN NULL
                        ELSE to_char(v_run.ran_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') END,
      -- fail closed: a job that stopped running is reported as stale; a mismatch is a mismatch however old
      'status', CASE WHEN v_run.id IS NULL THEN 'never'
                     WHEN NOT v_run.ok THEN 'mismatch'
                     WHEN v_run.ran_at < clock_timestamp() - make_interval(secs => core.reconciliation_stale_seconds()) THEN 'stale'
                     ELSE 'ok' END,
      'failingTerms', COALESCE(to_jsonb(v_run.failing_terms), '[]'::jsonb),
      'purchasesEnabled', core.switch_on('purchases')));
END $$;
