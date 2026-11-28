-- Review round 2 of the daily reconciliation (docs/decisions.md #22). 0130 to 0132 are not edited; every function below is
-- re-created from its latest definition (0130, 0131 or 0132) with the changes named.
--
--  Major 1 (USER legs inside record-backed journals): core.reconciliation_check() gains
--    JOURNALS_HAVE_ONE_RECORD     every STARTER_GRANT, RELIEF_GRANT, MEMBERSHIP, COMPANY_REGISTRATION and PURCHASE journal is
--                                 referenced by exactly one backing record (grant_record, membership, company_registration,
--                                 order_group .journal_id) and by one of the kind its event type needs;
--    JOURNAL_LEGS_MATCH_RECORDS   its USER postings are exactly that record's person and amount (the grantee's credit is the
--                                 amount, the member's debit the price, the registrant's debit what was paid); in a PURCHASE
--                                 every USER posting is the buyer's debit or carries a seller_order_id of the SAME order group;
--    and the per-seller check of 0132 now sums only inside the order group's own journal (a posting that names the seller
--    order from another journal fails).
--  Major 2 (order arithmetic, LLD 5.1): ORDER_ARITHMETIC: order_group.total = sum over its seller orders of
--    (list - seller discount - platform discount + delivery paid by the buyer); seller_order.net = list - seller discount - fee
--    - delivery paid by the seller; seller_order.list = the sum of its order lines' list prices.
--  Major 3 (fail closed on slow or failed runs): a run is now three short transactions, each its own function for app_jobs:
--    core.reconciliation_begin() writes a committed STARTED marker (and records, as FAILED/LOST, any earlier attempt that
--    started long ago and never finished: a crash or a timeout that could not record itself); core.reconciliation_step(attempt)
--    is the check and writes FINISHED; core.reconciliation_failed(attempt, code) records a FAILED attempt from a new
--    transaction when the step threw or timed out. Every failure writes an outbox alert (no person); after
--    `reconciliation_max_consecutive_failures` (default 3) failures in a row purchases are switched off exactly as for a mismatch
--    (audited; a run record RUN_FAILED so the console banner says why). core.reconciliation_stale_check() writes one
--    outbox alert per stale episode (the newest run older than reconciliation_stale_seconds); admin_status reports the status
--    so the console banner shows it. core.reconciliation_event is the append-only record of STARTED, FINISHED and FAILED.
--  Minor 4: core.purchases_switch_off is re-created without its own SET lock_timeout (the caller's timeout applies).
--  Minor 5: an overlapping run takes the turn-taking row lock with NOWAIT: if another run holds it, this one is FINISHED as
--    OVERLAP (skipped, not a failure, not counted in the failure streak).
--  Minor 8: EDITION_SUPPLY skips only an edition that was never published and has no units; a published edition with every unit
--    gone, or no supply recorded, fails.
--  Minor 9: a partial index on audit.audit_log (target_id) WHERE target_type = 'journal' for the audit-row ties.
--  Future flows that write REVERSAL, COMPENSATION, WAREHOUSE_PURCHASE or ACCOUNT_RETIREMENT journals must write an audit row
--  (target_type 'journal', target_id the journal id) in the same transaction, or UNBACKED_EVENTS fails the run.

CREATE OR REPLACE FUNCTION core.reconciliation_term_names() RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT ARRAY['JOURNALS_BALANCED', 'WALLETS_MATCH_POSTINGS', 'LEDGER_CONSERVED', 'PURCHASE_SINK', 'PLATFORM_MINT',
               'MEMBERSHIP_PRICES', 'GRANTS', 'COMPANY_REGISTRATION_RECORDS', 'UNBACKED_EVENTS',
               'JOURNALS_HAVE_ONE_RECORD', 'JOURNAL_LEGS_MATCH_RECORDS', 'PURCHASE_JOURNALS_HAVE_ORDERS',
               'ORDERS_MATCH_POSTINGS', 'ORDER_ARITHMETIC', 'STOCK_MATCHES_UNITS', 'EDITION_SUPPLY',
               'ISSUED_UNITS_MATCH_ORDERS', 'ONE_OUTCOME_PER_PAYMENT', 'ONE_JOURNAL_PER_PAYMENT', 'RUN_FAILED',
               'UNEXPLAINED']::text[]
$$;

CREATE INDEX audit_log_journal_target ON audit.audit_log (target_id) WHERE target_type = 'journal';

-- ---------------------------------------------------------------- settings (invariant 10)
CREATE FUNCTION core.reconciliation_max_failures() RETURNS int
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT GREATEST(1, LEAST(core.config_int(core.current_config_id(), ARRAY['reconciliation_max_consecutive_failures'], 3), 20))::int
$$;

-- An attempt that started this long ago and neither finished nor failed is recorded as lost (clamped 1 minute .. 1 hour).
CREATE FUNCTION core.reconciliation_attempt_timeout_seconds() RETURNS int
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT GREATEST(60, LEAST(core.config_int(core.current_config_id(), ARRAY['reconciliation_attempt_timeout_seconds'], 300), 3600))::int
$$;

-- ---------------------------------------------------------------- where the newest run stands
CREATE FUNCTION core.reconciliation_status() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_run core.reconciliation_run;
BEGIN
  SELECT * INTO v_run FROM core.reconciliation_run r ORDER BY r.ran_at DESC, r.id DESC LIMIT 1;
  RETURN jsonb_build_object(
    'lastRunAt', CASE WHEN v_run.id IS NULL THEN NULL
                      ELSE to_char(v_run.ran_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') END,
    -- fail closed: a job that stopped running is stale; a mismatch is a mismatch however old
    'status', CASE WHEN v_run.id IS NULL THEN 'never'
                   WHEN NOT v_run.ok THEN 'mismatch'
                   WHEN v_run.ran_at < clock_timestamp() - make_interval(secs => core.reconciliation_stale_seconds()) THEN 'stale'
                   ELSE 'ok' END,
    'failingTerms', COALESCE(to_jsonb(v_run.failing_terms), '[]'::jsonb),
    'purchasesEnabled', core.switch_on('purchases'));
END $$;

-- ---------------------------------------------------------------- attempts: the committed trail of every run
CREATE TABLE core.reconciliation_event (
  id      bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  attempt uuid NOT NULL,
  kind    text NOT NULL CHECK (kind IN ('STARTED', 'FINISHED', 'FAILED')),
  code    text NOT NULL,
  at      timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT reconciliation_event_codes CHECK (
    (kind = 'STARTED' AND code = 'STARTED')
    OR (kind = 'FINISHED' AND code IN ('OK', 'SKIPPED', 'OVERLAP'))
    OR (kind = 'FAILED' AND code IN ('TIMEOUT', 'ERROR', 'LOST')))
);
-- one outcome per attempt, however many runs try to record it
CREATE UNIQUE INDEX reconciliation_event_one_outcome ON core.reconciliation_event (attempt) WHERE kind IN ('FINISHED', 'FAILED');
CREATE UNIQUE INDEX reconciliation_event_one_start ON core.reconciliation_event (attempt) WHERE kind = 'STARTED';
CREATE INDEX reconciliation_event_recent ON core.reconciliation_event (kind, at DESC);
ALTER TABLE core.reconciliation_event ENABLE ROW LEVEL SECURITY;
CREATE POLICY owner_only ON core.reconciliation_event USING (false) WITH CHECK (false);
REVOKE ALL ON core.reconciliation_event FROM PUBLIC, anon, authenticated, app_web, app_pay, app_jobs, npc_worker, research_ro;
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE ON core.reconciliation_event
  FOR EACH ROW EXECUTE FUNCTION audit.forbid_change();
CREATE TRIGGER no_truncate BEFORE TRUNCATE ON core.reconciliation_event
  FOR EACH STATEMENT EXECUTE FUNCTION audit.forbid_change();

-- ---------------------------------------------------------------- the narrow switch-off (0130's, without its own lock timeout)
CREATE OR REPLACE FUNCTION core.purchases_switch_off(p_run uuid, p_terms text[]) RETURNS timestamptz
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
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
  v_records    bigint;
  v_legs       bigint;
  v_no_order   bigint;
  v_orders     bigint;
  v_arith      bigint;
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

  -- every record-backed journal is referenced by exactly one record, of the kind its event type needs
  SELECT count(*) INTO v_records FROM ledger.journal j
   WHERE j.event_type IN ('STARTER_GRANT', 'RELIEF_GRANT', 'MEMBERSHIP', 'COMPANY_REGISTRATION', 'PURCHASE')
     AND ((SELECT count(*) FROM ledger.grant_record r WHERE r.journal_id = j.id)
        + (SELECT count(*) FROM core.membership m WHERE m.journal_id = j.id)
        + (SELECT count(*) FROM core.company_registration c WHERE c.journal_id = j.id)
        + (SELECT count(*) FROM core.order_group g WHERE g.journal_id = j.id) <> 1
       OR CASE j.event_type
            WHEN 'STARTER_GRANT' THEN (SELECT count(*) FROM ledger.grant_record r WHERE r.journal_id = j.id AND r.type = 'STARTER')
            WHEN 'RELIEF_GRANT' THEN (SELECT count(*) FROM ledger.grant_record r WHERE r.journal_id = j.id AND r.type = 'RELIEF')
            WHEN 'MEMBERSHIP' THEN (SELECT count(*) FROM core.membership m WHERE m.journal_id = j.id)
            WHEN 'COMPANY_REGISTRATION' THEN (SELECT count(*) FROM core.company_registration c WHERE c.journal_id = j.id)
            ELSE (SELECT count(*) FROM core.order_group g WHERE g.journal_id = j.id)
          END <> 1);

  -- and its USER legs are exactly that record's person and amount
  SELECT count(*) INTO v_legs FROM ledger.journal j
   WHERE (j.event_type IN ('STARTER_GRANT', 'RELIEF_GRANT')
          AND NOT EXISTS (SELECT 1 FROM ledger.grant_record r WHERE r.journal_id = j.id
                            AND (SELECT count(*) FROM ledger.posting p JOIN ledger.ledger_account a ON a.id = p.account_id
                                  WHERE p.journal_id = j.id AND a.type = 'USER') = 1
                            AND EXISTS (SELECT 1 FROM ledger.posting p JOIN ledger.ledger_account a ON a.id = p.account_id
                                         WHERE p.journal_id = j.id AND a.user_id = r.user_id AND p.amount = r.amount)))
      OR (j.event_type = 'MEMBERSHIP'
          AND NOT EXISTS (SELECT 1 FROM core.membership m WHERE m.journal_id = j.id
                            AND (SELECT count(*) FROM ledger.posting p JOIN ledger.ledger_account a ON a.id = p.account_id
                                  WHERE p.journal_id = j.id AND a.type = 'USER') = 1
                            AND EXISTS (SELECT 1 FROM ledger.posting p JOIN ledger.ledger_account a ON a.id = p.account_id
                                         WHERE p.journal_id = j.id AND a.user_id = m.user_id AND p.amount = -m.price_paise)))
      OR (j.event_type = 'COMPANY_REGISTRATION'
          AND NOT EXISTS (SELECT 1 FROM core.company_registration c WHERE c.journal_id = j.id
                            AND (SELECT count(*) FROM ledger.posting p JOIN ledger.ledger_account a ON a.id = p.account_id
                                  WHERE p.journal_id = j.id AND a.type = 'USER') = CASE WHEN c.paid_paise > 0 THEN 1 ELSE 0 END
                            AND (c.paid_paise = 0
                                 OR EXISTS (SELECT 1 FROM ledger.posting p JOIN ledger.ledger_account a ON a.id = p.account_id
                                             WHERE p.journal_id = j.id AND a.user_id = c.user_id AND p.amount = -c.paid_paise))))
      OR (j.event_type = 'PURCHASE'
          AND EXISTS (SELECT 1 FROM core.order_group g JOIN ledger.posting p ON p.journal_id = j.id
                        JOIN ledger.ledger_account a ON a.id = p.account_id
                       WHERE g.journal_id = j.id AND a.type = 'USER'
                         AND NOT ((a.user_id = g.buyer_user_id AND p.seller_order_id IS NULL AND p.amount < 0)
                               OR (p.seller_order_id IS NOT NULL
                                   AND EXISTS (SELECT 1 FROM core.seller_order so WHERE so.id = p.seller_order_id AND so.order_group_id = g.id)))));

  SELECT count(*) INTO v_no_order FROM ledger.journal j
   WHERE j.event_type = 'PURCHASE' AND NOT EXISTS (SELECT 1 FROM core.order_group g WHERE g.journal_id = j.id);

  -- per order: the buyer's debit is the total; a company seller's credits are its net, on the company owner's account and
  -- inside the order group's own journal
  SELECT (SELECT count(*) FROM core.order_group g
           WHERE COALESCE((SELECT SUM(p.amount) FROM ledger.posting p JOIN ledger.ledger_account a ON a.id = p.account_id
                            WHERE p.journal_id = g.journal_id AND a.user_id = g.buyer_user_id), 0) <> -g.total_paise)
       + (SELECT count(*) FROM core.seller_order so JOIN core.order_group g ON g.id = so.order_group_id
                                                    JOIN core.company c ON c.id = so.company_id
           WHERE COALESCE((SELECT SUM(p.amount) FROM ledger.posting p WHERE p.seller_order_id = so.id AND p.journal_id = g.journal_id), 0) <> so.net_paise
              OR EXISTS (SELECT 1 FROM ledger.posting p JOIN ledger.ledger_account a ON a.id = p.account_id
                          WHERE p.seller_order_id = so.id
                            AND (p.journal_id <> g.journal_id OR a.user_id IS DISTINCT FROM c.owner_user_id)))
    INTO v_orders;

  -- order arithmetic (LLD 5.1): the total, the net and the list price each follow from their parts
  SELECT (SELECT count(*) FROM core.order_group g
           WHERE g.total_paise <> COALESCE((SELECT SUM(so.list_paise - so.seller_discount_paise - so.platform_discount_paise + so.delivery_fee_buyer_paise)
                                              FROM core.seller_order so WHERE so.order_group_id = g.id), 0))
       + (SELECT count(*) FROM core.seller_order so
           WHERE so.net_paise <> so.list_paise - so.seller_discount_paise - so.fee_paise - so.delivery_fee_seller_paise)
       + (SELECT count(*) FROM core.seller_order so
           WHERE so.list_paise <> COALESCE((SELECT SUM(l.list_paise) FROM core.order_line l WHERE l.seller_order_id = so.id), 0))
    INTO v_arith;

  -- LLD 5.9 item 4: an exclusive edition's supply is its units in every state (an edition never published and with no units is
  -- skipped; a published one with its units gone, or no supply recorded, fails); an issued unit is on an order line that names
  -- it and has an ownership; an order line's unit is issued
  SELECT count(*) INTO v_supply FROM core.product p
   WHERE p.inventory_mode = 'EXCLUSIVE'
     AND NOT (p.published_at IS NULL AND NOT EXISTS (SELECT 1 FROM core.inventory_unit u WHERE u.product_id = p.id))
     AND (p.exclusive_supply IS NULL
          OR p.exclusive_supply <> (SELECT count(*) FROM core.inventory_unit u WHERE u.product_id = p.id));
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
  IF v_records > 0 THEN v_failing := array_append(v_failing, 'JOURNALS_HAVE_ONE_RECORD'); END IF;
  IF v_legs > 0 THEN v_failing := array_append(v_failing, 'JOURNAL_LEGS_MATCH_RECORDS'); END IF;
  IF v_no_order > 0 THEN v_failing := array_append(v_failing, 'PURCHASE_JOURNALS_HAVE_ORDERS'); END IF;
  IF v_orders > 0 THEN v_failing := array_append(v_failing, 'ORDERS_MATCH_POSTINGS'); END IF;
  IF v_arith > 0 THEN v_failing := array_append(v_failing, 'ORDER_ARITHMETIC'); END IF;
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
                                         'journalsWithoutOneRecord', v_records, 'journalLegsOffTheirRecords', v_legs,
                                         'purchaseJournalsWithoutOrder', v_no_order, 'ordersOffTheirPostings', v_orders,
                                         'orderArithmeticFailures', v_arith,
                                         'editionsOffSupply', v_supply, 'unitsOffTheirOrders', v_units));
END $$;

-- ---------------------------------------------------------------- a failed attempt (internal)
-- Records the failure once (a second caller finds the outcome already recorded and does nothing), alerts, and after
-- `reconciliation_max_consecutive_failures` failures in a row switches purchases off exactly as a mismatch does.
CREATE FUNCTION core.reconciliation_register_failure(p_attempt uuid, p_code text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_rows   int;
  v_streak bigint;
  v_max    int := core.reconciliation_max_failures();
  v_off    timestamptz;
  v_run    uuid := core.uuid_v7();
BEGIN
  INSERT INTO core.reconciliation_event (attempt, kind, code) VALUES (p_attempt, 'FAILED', p_code)
    ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows = 0 THEN
    RETURN jsonb_build_object('recorded', false);
  END IF;
  -- failures in a row: since the last run that actually checked (an overlap skips nothing and counts for neither)
  SELECT count(*) INTO v_streak FROM core.reconciliation_event f
   WHERE f.kind = 'FAILED'
     AND f.at > COALESCE((SELECT max(o.at) FROM core.reconciliation_event o
                           WHERE o.kind = 'FINISHED' AND o.code IN ('OK', 'SKIPPED')), '-infinity'::timestamptz);
  IF v_streak >= v_max THEN
    BEGIN
      v_off := core.purchases_switch_off(v_run, ARRAY['RUN_FAILED']);
    EXCEPTION WHEN lock_not_available THEN
      v_off := NULL;
    END;
    IF v_off IS NOT NULL THEN
      INSERT INTO core.reconciliation_run (id, ran_at, ok, failing_terms, totals, purchases_switched_off, switch_off_at)
      VALUES (v_run, clock_timestamp(), false, ARRAY['RUN_FAILED'],
              jsonb_build_object('consecutiveFailures', v_streak), true, v_off);
    END IF;
  END IF;
  -- ids, a code and counts only (invariant 8)
  INSERT INTO audit.outbox (event_id, type, aggregate_id, payload, payload_version)
  VALUES (core.uuid_v7(), 'reconciliation_failed', p_attempt,
          jsonb_build_object('attemptId', p_attempt, 'code', p_code, 'consecutiveFailures', v_streak,
                             'purchasesSwitchedOff', v_off IS NOT NULL), 1);
  RETURN jsonb_build_object('recorded', true, 'consecutiveFailures', v_streak, 'switchedOff', v_off IS NOT NULL);
END $$;

-- ---------------------------------------------------------------- the run, in three short transactions
-- 1. a committed marker; earlier attempts that never finished are recorded as lost
CREATE FUNCTION core.reconciliation_begin() RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_id   uuid := core.uuid_v7();
  v_now  timestamptz := clock_timestamp();
  r      record;
  v_lost int := 0;
BEGIN
  PERFORM ledger.require_read_committed();
  FOR r IN
    SELECT s.attempt FROM core.reconciliation_event s
     WHERE s.kind = 'STARTED'
       AND s.at < v_now - make_interval(secs => core.reconciliation_attempt_timeout_seconds())
       AND NOT EXISTS (SELECT 1 FROM core.reconciliation_event e WHERE e.attempt = s.attempt AND e.kind IN ('FINISHED', 'FAILED'))
     ORDER BY s.at
  LOOP
    IF (core.reconciliation_register_failure(r.attempt, 'LOST') ->> 'recorded')::boolean THEN
      v_lost := v_lost + 1;
    END IF;
  END LOOP;
  INSERT INTO core.reconciliation_event (attempt, kind, code) VALUES (v_id, 'STARTED', 'STARTED');
  RETURN jsonb_build_object('attemptId', v_id, 'lost', v_lost);
END $$;

-- 2. the check (0132's step, with the turn-taking lock taken without waiting, and its attempt finished)
DROP FUNCTION core.reconciliation_step();
CREATE FUNCTION core.reconciliation_step(p_attempt uuid) RETURNS jsonb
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
  IF p_attempt IS NULL THEN
    PERFORM core.fail('VALIDATION_FAILED', 'an attempt id is needed');
  END IF;
  PERFORM ledger.require_read_committed();
  -- concurrent runs take turns WITHOUT waiting: if another run holds the turn-taking row lock this one is skipped
  INSERT INTO core.actor_lock (kind, subject) VALUES ('core.reconciliation', '00000000-0000-0000-0000-000000000000'::uuid)
    ON CONFLICT DO NOTHING;
  BEGIN
    PERFORM 1 FROM core.actor_lock al
     WHERE al.kind = 'core.reconciliation' AND al.subject = '00000000-0000-0000-0000-000000000000'::uuid FOR UPDATE NOWAIT;
  EXCEPTION WHEN lock_not_available THEN
    INSERT INTO core.reconciliation_event (attempt, kind, code) VALUES (p_attempt, 'FINISHED', 'OVERLAP') ON CONFLICT DO NOTHING;
    RETURN jsonb_build_object('skipped', true, 'overlapped', true, 'stored', false, 'ok', true, 'ranAt', clock_timestamp());
  END;
  v_now := clock_timestamp();
  SELECT * INTO v_last FROM core.reconciliation_run r ORDER BY r.ran_at DESC, r.id DESC LIMIT 1;
  IF v_last.id IS NOT NULL AND v_last.ok AND v_last.ran_at > v_now - make_interval(secs => v_every) THEN
    INSERT INTO core.reconciliation_event (attempt, kind, code) VALUES (p_attempt, 'FINISHED', 'SKIPPED') ON CONFLICT DO NOTHING;
    RETURN jsonb_build_object('skipped', true, 'overlapped', false, 'stored', false, 'ok', true, 'ranAt', v_last.ran_at);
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
    -- a row only when it is news: the first mismatch after a clean run, new terms, a switch-off or failed switch-off, or an
    -- interval has passed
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
  INSERT INTO core.reconciliation_event (attempt, kind, code) VALUES (p_attempt, 'FINISHED', 'OK') ON CONFLICT DO NOTHING;
  RETURN jsonb_build_object('skipped', false, 'overlapped', false, 'stored', v_store,
                            'runId', CASE WHEN v_store THEN v_run END,
                            'ranAt', v_now, 'ok', v_ok, 'failingTerms', to_jsonb(v_terms),
                            'switchedOff', v_off IS NOT NULL, 'switchOffFailed', v_off_failed);
END $$;

-- 3. the failure of an attempt, recorded from a new transaction when the step threw or timed out
CREATE FUNCTION core.reconciliation_failed(p_attempt uuid, p_code text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF p_attempt IS NULL OR p_code IS NULL OR p_code NOT IN ('TIMEOUT', 'ERROR') THEN
    PERFORM core.fail('VALIDATION_FAILED', 'a failure is recorded for an attempt with the code TIMEOUT or ERROR');
  END IF;
  -- only an attempt this database started, and not one that already has its outcome
  IF NOT EXISTS (SELECT 1 FROM core.reconciliation_event s WHERE s.attempt = p_attempt AND s.kind = 'STARTED') THEN
    RETURN jsonb_build_object('recorded', false);
  END IF;
  RETURN core.reconciliation_register_failure(p_attempt, p_code);
END $$;

-- ---------------------------------------------------------------- a silent job
-- One outbox alert per stale episode (the newest run is older than reconciliation_stale_seconds); no scan of the books.
CREATE FUNCTION core.reconciliation_stale_check() RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_status jsonb := core.reconciliation_status();
  v_alerted boolean := false;
BEGIN
  IF v_status ->> 'status' <> 'stale' THEN
    RETURN jsonb_build_object('stale', false, 'alerted', false);
  END IF;
  PERFORM core.lock_actor('core.reconciliation_stale', '00000000-0000-0000-0000-000000000000'::uuid);
  IF NOT EXISTS (SELECT 1 FROM audit.outbox o
                  WHERE o.type = 'reconciliation_stale' AND o.payload ->> 'lastRunAt' = v_status ->> 'lastRunAt') THEN
    INSERT INTO audit.outbox (event_id, type, aggregate_id, payload, payload_version)
    VALUES (core.uuid_v7(), 'reconciliation_stale', NULL,
            jsonb_build_object('lastRunAt', v_status ->> 'lastRunAt',
                               'staleSeconds', core.reconciliation_stale_seconds()), 1);
    v_alerted := true;
  END IF;
  RETURN jsonb_build_object('stale', true, 'alerted', v_alerted);
END $$;

-- ---------------------------------------------------------------- the console's reads
CREATE OR REPLACE FUNCTION core.admin_status() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_actor uuid := core.admin_actor();   -- FORBIDDEN for anyone else, before anything is read
  v_sw    core.system_switch;
BEGIN
  SELECT * INTO v_sw FROM core.system_switch sw WHERE sw.name = 'publication';
  RETURN jsonb_build_object(
    'publication', jsonb_build_object('enabled', COALESCE(v_sw.enabled, false), 'updatedAt', v_sw.updated_at),
    'purchases', core.purchases_switch_view(),
    'reconciliation', core.reconciliation_status(),
    'moderationOverdue', core.moderation_overdue(),
    'screeningStalled', core.moderation_screening_stalled(),
    'needsReview', (SELECT count(*) FROM core.listing_submission s WHERE s.state = 'NEEDS_REVIEW'),
    'openReportCases', (SELECT count(*) FROM core.report_case rc WHERE rc.status = 'OPEN'),
    'openAppeals', (SELECT count(*) FROM core.appeal a WHERE a.status = 'OPEN'));
END $$;

CREATE OR REPLACE FUNCTION core.admin_health() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_migration text;
BEGIN
  PERFORM core.admin_actor();   -- FORBIDDEN unless the signed-in Super Admin
  IF to_regclass('public.schema_migrations') IS NOT NULL THEN
    EXECUTE 'SELECT max(version) FROM public.schema_migrations' INTO v_migration;
  END IF;
  RETURN jsonb_build_object(
    'migrationVersion', v_migration,
    'phoneVerification', core.phone_verification_mode(),
    'sessionMaxAgeSeconds', core.session_max_age_seconds(),
    'jobsLastRunAt', (SELECT to_char(h.last_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
                        FROM core.jobs_heartbeat h WHERE h.kind = 'run'),
    'jobsRuns', (SELECT h.runs FROM core.jobs_heartbeat h WHERE h.kind = 'run'),
    'reconciliation', core.reconciliation_status());
END $$;

-- ---------------------------------------------------------------- privileges
REVOKE ALL ON FUNCTION core.reconciliation_max_failures(), core.reconciliation_attempt_timeout_seconds(),
  core.reconciliation_status(), core.reconciliation_register_failure(uuid, text), core.reconciliation_begin(),
  core.reconciliation_step(uuid), core.reconciliation_failed(uuid, text), core.reconciliation_stale_check()
  FROM PUBLIC, anon, authenticated, app_web, app_pay, app_jobs, npc_worker, research_ro;
-- the three transactions of a run and the stale check: the jobs role runs nothing else for the reconciliation
GRANT EXECUTE ON FUNCTION core.reconciliation_begin(), core.reconciliation_step(uuid), core.reconciliation_failed(uuid, text),
  core.reconciliation_stale_check() TO app_jobs;
