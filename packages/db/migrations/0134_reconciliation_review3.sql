-- Review round 3 of the daily reconciliation (docs/decisions.md #22). 0130 to 0133 are not edited; every function below is
-- re-created from its latest definition (0131 to 0133) with the changes named.
--
--  Blocker 1 (scaling): the per-journal scalar subqueries of 0132 and 0133 were quadratic (30,000 grant journals took 32 s,
--    because ledger.grant_record had no index on journal_id). The index is added and EVERY check of
--    core.reconciliation_check() is now a grouped join per record table (each table and the postings are read once), so the
--    cost grows with the size of the books, not with its square. A test checks 50,000 planted journals in a few seconds.
--  Major 3 (`never` fails open): core.reconciliation_install holds the time this migration was applied; a database that has
--    never recorded a run is `never` only until reconciliation_stale_seconds after that, and `stale` afterwards (with the
--    same alert and banner). A deployment whose cron never runs is therefore reported, not trusted.
--  Minor 4: a failure streak switches purchases off only when it has `reconciliation_failure_min_span_seconds` (default 6
--    hours, clamped 0 to 7 days) between its first and its latest failure, as well as the count, so three failures in a
--    minute (a deploy, a database restart) do not.
--  Minor 5: a LOST attempt is counted at the time it STARTED (core.reconciliation_event.occurred_at), not at the time a later
--    run noticed it, so it cannot reach back across a run that checked.
--  Minor 6: a partial index serves the search for attempts that never finished; the stale episode is a row of
--    core.reconciliation_marker (one alert per episode) instead of a scan of audit.outbox.
--  Minor 8: core.purchases_switch_view reports WHY purchases are off (MISMATCH or RUN_FAILED) so the banner can say it.
--  Minor 9: ORDER_PRICING: each order line's list price is its product version's price and its fee follows the fee rule of the
--    order's configuration version (seed lines pay none); each seller order's discounts and fee are the sums of its lines; its
--    seller discount equals the merchant coupon redemption of that company's coupon (0 when none); and each order group's
--    platform discounts equal its platform coupon redemption. These are the rules core.assert_order_group (0111) applies at
--    commit, re-checked over everything that was ever written.

CREATE INDEX grant_record_journal ON ledger.grant_record (journal_id);
-- the attempts that started and never finished (core.reconciliation_begin looks for them, oldest first)
CREATE INDEX reconciliation_event_started ON core.reconciliation_event (at) WHERE kind = 'STARTED';

CREATE OR REPLACE FUNCTION core.reconciliation_term_names() RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT ARRAY['JOURNALS_BALANCED', 'WALLETS_MATCH_POSTINGS', 'LEDGER_CONSERVED', 'PURCHASE_SINK', 'PLATFORM_MINT',
               'MEMBERSHIP_PRICES', 'GRANTS', 'COMPANY_REGISTRATION_RECORDS', 'UNBACKED_EVENTS',
               'JOURNALS_HAVE_ONE_RECORD', 'JOURNAL_LEGS_MATCH_RECORDS', 'PURCHASE_JOURNALS_HAVE_ORDERS',
               'ORDERS_MATCH_POSTINGS', 'ORDER_ARITHMETIC', 'ORDER_PRICING', 'STOCK_MATCHES_UNITS', 'EDITION_SUPPLY',
               'ISSUED_UNITS_MATCH_ORDERS', 'ONE_OUTCOME_PER_PAYMENT', 'ONE_JOURNAL_PER_PAYMENT', 'RUN_FAILED',
               'UNEXPLAINED']::text[]
$$;

-- ---------------------------------------------------------------- when the reconciliation was installed
CREATE TABLE core.reconciliation_install (
  only_row     boolean PRIMARY KEY DEFAULT true CHECK (only_row),
  installed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
INSERT INTO core.reconciliation_install (only_row) VALUES (true);
ALTER TABLE core.reconciliation_install ENABLE ROW LEVEL SECURITY;
CREATE POLICY owner_only ON core.reconciliation_install USING (false) WITH CHECK (false);
REVOKE ALL ON core.reconciliation_install FROM PUBLIC, anon, authenticated, app_web, app_pay, app_jobs, npc_worker, research_ro;
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE ON core.reconciliation_install
  FOR EACH ROW EXECUTE FUNCTION audit.forbid_change();
CREATE TRIGGER no_truncate BEFORE TRUNCATE ON core.reconciliation_install
  FOR EACH STATEMENT EXECUTE FUNCTION audit.forbid_change();

-- ---------------------------------------------------------------- small markers (written only by the owner's functions)
CREATE TABLE core.reconciliation_marker (
  name  text PRIMARY KEY CHECK (name IN ('stale_alert')),
  value text NOT NULL,
  at    timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE core.reconciliation_marker ENABLE ROW LEVEL SECURITY;
CREATE POLICY owner_only ON core.reconciliation_marker USING (false) WITH CHECK (false);
REVOKE ALL ON core.reconciliation_marker FROM PUBLIC, anon, authenticated, app_web, app_pay, app_jobs, npc_worker, research_ro;

-- ---------------------------------------------------------------- the failure streak: its own span, and when a failure happened
ALTER TABLE core.reconciliation_event ADD COLUMN occurred_at timestamptz NOT NULL DEFAULT clock_timestamp();
-- (rows of 0133 get the time of this migration: that deployment had not been in service)

CREATE FUNCTION core.reconciliation_failure_min_span_seconds() RETURNS int
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT GREATEST(0, LEAST(core.config_int(core.current_config_id(), ARRAY['reconciliation_failure_min_span_seconds'], 21600), 604800))::int
$$;
REVOKE ALL ON FUNCTION core.reconciliation_failure_min_span_seconds()
  FROM PUBLIC, anon, authenticated, app_web, app_pay, app_jobs, npc_worker, research_ro;

-- ---------------------------------------------------------------- where the newest run stands
CREATE OR REPLACE FUNCTION core.reconciliation_status() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_run       core.reconciliation_run;
  v_installed timestamptz := (SELECT i.installed_at FROM core.reconciliation_install i);
  v_stale     interval := make_interval(secs => core.reconciliation_stale_seconds());
BEGIN
  SELECT * INTO v_run FROM core.reconciliation_run r ORDER BY r.ran_at DESC, r.id DESC LIMIT 1;
  RETURN jsonb_build_object(
    'lastRunAt', CASE WHEN v_run.id IS NULL THEN NULL
                      ELSE to_char(v_run.ran_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') END,
    -- fail closed: a job that stopped running is stale (and so is one that never ran for as long as that since installation);
    -- a mismatch is a mismatch however old
    'status', CASE WHEN v_run.id IS NULL THEN CASE WHEN COALESCE(v_installed, clock_timestamp()) < clock_timestamp() - v_stale
                                                   THEN 'stale' ELSE 'never' END
                   WHEN NOT v_run.ok THEN 'mismatch'
                   WHEN v_run.ran_at < clock_timestamp() - v_stale THEN 'stale'
                   ELSE 'ok' END,
    'failingTerms', COALESCE(to_jsonb(v_run.failing_terms), '[]'::jsonb),
    'purchasesEnabled', core.switch_on('purchases'));
END $$;

-- ---------------------------------------------------------------- why purchases are off
CREATE OR REPLACE FUNCTION core.purchases_switch_view() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT jsonb_build_object(
    'enabled', COALESCE(sw.enabled, false),
    'updatedAt', sw.updated_at,
    'offByReconciliation', COALESCE(NOT sw.enabled, false)
      AND EXISTS (SELECT 1 FROM core.reconciliation_run r WHERE r.purchases_switched_off AND r.switch_off_at = sw.updated_at),
    -- MISMATCH: the books did not balance; RUN_FAILED: the reconciliation itself failed several times in a row
    'offReason', CASE WHEN COALESCE(NOT sw.enabled, false) THEN
        (SELECT CASE WHEN 'RUN_FAILED' = ANY (r.failing_terms) THEN 'RUN_FAILED' ELSE 'MISMATCH' END
           FROM core.reconciliation_run r WHERE r.purchases_switched_off AND r.switch_off_at = sw.updated_at LIMIT 1) END)
    FROM (SELECT 1) one LEFT JOIN core.system_switch sw ON sw.name = 'purchases'
$$;

-- ---------------------------------------------------------------- the judgement (one snapshot, one pass per table)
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
  v_pricing    bigint;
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
            LEFT JOIN (SELECT u.product_id, count(*) AS n FROM core.inventory_unit u WHERE u.state = 'AVAILABLE' GROUP BY u.product_id) a
              ON a.product_id = p.id
           WHERE p.inventory_mode <> 'UNLIMITED_SEED' AND p.available_units <> COALESCE(a.n, 0))
       + (SELECT count(*) FROM core.warehouse w
            LEFT JOIN (SELECT u.warehouse_id, count(*) AS n FROM core.inventory_unit u WHERE u.state = 'AVAILABLE' GROUP BY u.warehouse_id) a
              ON a.warehouse_id = w.id
           WHERE w.used <> COALESCE(a.n, 0))
    INTO v_stock;
  -- LLD 5.9 item 5: each successful payment has exactly one outcome, and one journal of the kind that outcome needs
  SELECT count(*) INTO v_outcomes FROM core.payment_attempt a
    LEFT JOIN (SELECT o.attempt AS id, count(*) AS n
                 FROM (SELECT payment_attempt_id AS attempt FROM core.order_group
                       UNION ALL SELECT payment_attempt_id FROM core.company_registration
                       UNION ALL SELECT payment_attempt_id FROM core.membership) o
                GROUP BY o.attempt) x ON x.id = a.id
   WHERE a.state = 'SUCCEEDED' AND COALESCE(x.n, 0) <> 1;
  SELECT count(*) INTO v_journals FROM core.payment_attempt a
    LEFT JOIN (SELECT o.attempt AS id, count(*) AS n
                 FROM (SELECT g.payment_attempt_id AS attempt FROM core.order_group g
                         JOIN ledger.journal j ON j.id = g.journal_id AND j.event_type = 'PURCHASE'
                       UNION ALL SELECT r.payment_attempt_id FROM core.company_registration r
                         JOIN ledger.journal j ON j.id = r.journal_id AND j.event_type = 'COMPANY_REGISTRATION'
                       UNION ALL SELECT m.payment_attempt_id FROM core.membership m
                         JOIN ledger.journal j ON j.id = m.journal_id AND j.event_type = 'MEMBERSHIP') o
                GROUP BY o.attempt) x ON x.id = a.id
   WHERE a.state = 'SUCCEEDED' AND COALESCE(x.n, 0) <> 1;

  -- company registrations: the sink is the fees, the mint is the sponsorships (records and sponsorship rows agree)
  SELECT COALESCE(SUM(r.fee_paise), 0), COALESCE(SUM(r.sponsorship_paise), 0) INTO v_cr_fee, v_cr_spons FROM core.company_registration r;
  SELECT COALESCE(SUM(f.amount_paise), 0) INTO v_cr_rows FROM core.formation_sponsorship f;
  v_cr_bad := COALESCE((v_sink ->> 'COMPANY_REGISTRATION')::bigint, 0) <> v_cr_fee
           OR COALESCE((v_mint ->> 'COMPANY_REGISTRATION')::bigint, 0) <> v_cr_spons
           OR v_cr_rows <> v_cr_spons;

  -- money that appears or disappears under an event type with no record table needs an audit row naming the journal
  SELECT count(*) INTO v_unbacked FROM (
    SELECT j.id FROM ledger.journal j WHERE j.event_type IN ('COMPENSATION', 'REVERSAL', 'ACCOUNT_RETIREMENT', 'WAREHOUSE_PURCHASE')
    UNION
    SELECT p.journal_id FROM ledger.posting p
      JOIN ledger.ledger_account a ON a.id = p.account_id AND a.type IN ('MINT', 'SINK')
      JOIN ledger.journal j ON j.id = p.journal_id
     WHERE (a.type = 'MINT' AND j.event_type NOT IN ('STARTER_GRANT', 'RELIEF_GRANT', 'PURCHASE', 'COMPANY_REGISTRATION'))
        OR (a.type = 'SINK' AND j.event_type NOT IN ('PURCHASE', 'COMPANY_REGISTRATION', 'MEMBERSHIP'))
  ) u
  WHERE NOT EXISTS (SELECT 1 FROM audit.audit_log l WHERE l.target_type = 'journal' AND l.target_id = u.id::text);

  -- every record-backed journal is referenced by exactly one record, of the kind its event type needs
  SELECT count(*) INTO v_records FROM ledger.journal j
    LEFT JOIN (SELECT refs.journal_id, count(*) AS n
                 FROM (SELECT journal_id FROM ledger.grant_record UNION ALL SELECT journal_id FROM core.membership
                       UNION ALL SELECT journal_id FROM core.company_registration UNION ALL SELECT journal_id FROM core.order_group) refs
                GROUP BY refs.journal_id) t ON t.journal_id = j.id
    LEFT JOIN (SELECT kinds.journal_id, kinds.kind, count(*) AS n
                 FROM (SELECT journal_id, CASE type WHEN 'STARTER' THEN 'STARTER_GRANT' WHEN 'RELIEF' THEN 'RELIEF_GRANT' ELSE 'OTHER' END AS kind
                         FROM ledger.grant_record
                       UNION ALL SELECT journal_id, 'MEMBERSHIP' FROM core.membership
                       UNION ALL SELECT journal_id, 'COMPANY_REGISTRATION' FROM core.company_registration
                       UNION ALL SELECT journal_id, 'PURCHASE' FROM core.order_group) kinds
                GROUP BY kinds.journal_id, kinds.kind) s ON s.journal_id = j.id AND s.kind = j.event_type
   WHERE j.event_type IN ('STARTER_GRANT', 'RELIEF_GRANT', 'MEMBERSHIP', 'COMPANY_REGISTRATION', 'PURCHASE')
     AND (COALESCE(t.n, 0) <> 1 OR COALESCE(s.n, 0) <> 1);

  -- and its USER legs are exactly that record's person and amount: the record-backed journals less the ones whose legs are right
  SELECT (SELECT count(*) FROM (
            SELECT j.id FROM ledger.journal j WHERE j.event_type IN ('STARTER_GRANT', 'RELIEF_GRANT', 'MEMBERSHIP', 'COMPANY_REGISTRATION')
            EXCEPT
            (WITH ul AS (SELECT p.journal_id, count(*) AS n FROM ledger.posting p
                           JOIN ledger.ledger_account a ON a.id = p.account_id AND a.type = 'USER' GROUP BY p.journal_id)
             SELECT r.journal_id FROM ledger.grant_record r
               JOIN ledger.journal j ON j.id = r.journal_id
                AND j.event_type = CASE r.type WHEN 'STARTER' THEN 'STARTER_GRANT' WHEN 'RELIEF' THEN 'RELIEF_GRANT' END
               JOIN ul ON ul.journal_id = r.journal_id AND ul.n = 1
               JOIN ledger.ledger_account a ON a.user_id = r.user_id
               JOIN ledger.posting p ON p.journal_id = r.journal_id AND p.account_id = a.id AND p.amount = r.amount
             UNION ALL
             SELECT m.journal_id FROM core.membership m
               JOIN ledger.journal j ON j.id = m.journal_id AND j.event_type = 'MEMBERSHIP'
               JOIN ul ON ul.journal_id = m.journal_id AND ul.n = 1
               JOIN ledger.ledger_account a ON a.user_id = m.user_id
               JOIN ledger.posting p ON p.journal_id = m.journal_id AND p.account_id = a.id AND p.amount = -m.price_paise
             UNION ALL
             SELECT c.journal_id FROM core.company_registration c
               JOIN ledger.journal j ON j.id = c.journal_id AND j.event_type = 'COMPANY_REGISTRATION'
               LEFT JOIN ul ON ul.journal_id = c.journal_id
               LEFT JOIN ledger.ledger_account a ON a.user_id = c.user_id
               LEFT JOIN ledger.posting p ON p.journal_id = c.journal_id AND p.account_id = a.id AND p.amount = -c.paid_paise
              WHERE (c.paid_paise = 0 AND ul.journal_id IS NULL) OR (c.paid_paise > 0 AND ul.n = 1 AND p.journal_id IS NOT NULL))
          ) bad)
       + (SELECT count(DISTINCT p.journal_id) FROM core.order_group g
            JOIN ledger.posting p ON p.journal_id = g.journal_id
            JOIN ledger.ledger_account a ON a.id = p.account_id AND a.type = 'USER'
            LEFT JOIN core.seller_order so ON so.id = p.seller_order_id AND so.order_group_id = g.id
           WHERE NOT (a.user_id = g.buyer_user_id AND p.seller_order_id IS NULL AND p.amount < 0) AND so.id IS NULL)
    INTO v_legs;

  SELECT count(*) INTO v_no_order FROM ledger.journal j
    LEFT JOIN core.order_group g ON g.journal_id = j.id
   WHERE j.event_type = 'PURCHASE' AND g.id IS NULL;

  -- per order: the buyer's debit is the total; a company seller's credits are its net, on the company owner's account and
  -- inside the order group's own journal
  SELECT (SELECT count(*) FROM core.order_group g
            LEFT JOIN (SELECT p.journal_id, a.user_id, SUM(p.amount) AS s FROM ledger.posting p
                         JOIN ledger.ledger_account a ON a.id = p.account_id AND a.type = 'USER'
                        GROUP BY p.journal_id, a.user_id) b ON b.journal_id = g.journal_id AND b.user_id = g.buyer_user_id
           WHERE COALESCE(b.s, 0) <> -g.total_paise)
       + (SELECT count(*) FROM (
            SELECT so.id FROM core.seller_order so
              JOIN core.order_group g ON g.id = so.order_group_id
              JOIN core.company c ON c.id = so.company_id
              LEFT JOIN (SELECT p.seller_order_id, p.journal_id, a.user_id, SUM(p.amount) AS s FROM ledger.posting p
                           JOIN ledger.ledger_account a ON a.id = p.account_id
                          WHERE p.seller_order_id IS NOT NULL GROUP BY p.seller_order_id, p.journal_id, a.user_id) sp
                ON sp.seller_order_id = so.id AND sp.journal_id = g.journal_id AND sp.user_id = c.owner_user_id
             GROUP BY so.id, so.net_paise HAVING COALESCE(SUM(sp.s), 0) <> so.net_paise
            UNION
            SELECT so.id FROM core.seller_order so
              JOIN core.order_group g ON g.id = so.order_group_id
              JOIN core.company c ON c.id = so.company_id
              JOIN (SELECT DISTINCT p.seller_order_id, p.journal_id, a.user_id FROM ledger.posting p
                      JOIN ledger.ledger_account a ON a.id = p.account_id WHERE p.seller_order_id IS NOT NULL) sp ON sp.seller_order_id = so.id
             WHERE sp.journal_id <> g.journal_id OR sp.user_id IS DISTINCT FROM c.owner_user_id
          ) bad)
    INTO v_orders;

  -- order arithmetic (LLD 5.1): the total, the net and the list price each follow from their parts
  SELECT (SELECT count(*) FROM core.order_group g
            LEFT JOIN (SELECT so.order_group_id, SUM(so.list_paise - so.seller_discount_paise - so.platform_discount_paise + so.delivery_fee_buyer_paise) AS s
                         FROM core.seller_order so GROUP BY so.order_group_id) o ON o.order_group_id = g.id
           WHERE g.total_paise <> COALESCE(o.s, 0))
       + (SELECT count(*) FROM core.seller_order so
           WHERE so.net_paise <> so.list_paise - so.seller_discount_paise - so.fee_paise - so.delivery_fee_seller_paise)
       + (SELECT count(*) FROM core.seller_order so
            LEFT JOIN (SELECT l.seller_order_id, SUM(l.list_paise) AS s FROM core.order_line l GROUP BY l.seller_order_id) x
              ON x.seller_order_id = so.id
           WHERE so.list_paise <> COALESCE(x.s, 0))
    INTO v_arith;

  -- order pricing: the rules core.assert_order_group applies at commit, re-checked over everything ever written
  SELECT (SELECT count(*) FROM core.order_line l
            JOIN core.seller_order so ON so.id = l.seller_order_id
            JOIN core.order_group g ON g.id = so.order_group_id
            LEFT JOIN core.product_version v ON v.id = l.product_version_id
            LEFT JOIN (SELECT cv.id, core.config_int(cv.id, ARRAY['fee_percent'], 5) AS pct FROM core.config_version cv) fp ON fp.id = g.config_version
           WHERE v.id IS NULL OR v.product_id <> l.product_id OR l.list_paise <> v.price_paise
              OR l.fee_paise <> CASE WHEN so.seller_type = 'SEED' THEN 0
                                     ELSE (l.list_paise - l.seller_discount_paise) * COALESCE(fp.pct, 5) / 100 END)
       + (SELECT count(*) FROM core.seller_order so
            LEFT JOIN (SELECT l.seller_order_id, SUM(l.seller_discount_paise) AS sd, SUM(l.platform_discount_paise) AS pd, SUM(l.fee_paise) AS fee
                         FROM core.order_line l GROUP BY l.seller_order_id) x ON x.seller_order_id = so.id
           WHERE so.seller_discount_paise <> COALESCE(x.sd, 0) OR so.platform_discount_paise <> COALESCE(x.pd, 0)
              OR so.fee_paise <> COALESCE(x.fee, 0))
       + (SELECT count(*) FROM core.seller_order so
            LEFT JOIN (SELECT cr.order_group_id, c.company_id, SUM(cr.discount_paise) AS d FROM core.coupon_redemption cr
                         JOIN core.coupon c ON c.id = cr.coupon_id AND c.scope = 'MERCHANT'
                        GROUP BY cr.order_group_id, c.company_id) m ON m.order_group_id = so.order_group_id AND m.company_id = so.company_id
           WHERE so.seller_discount_paise <> COALESCE(m.d, 0))
       + (SELECT count(*) FROM core.order_group g
            LEFT JOIN (SELECT so.order_group_id, SUM(so.platform_discount_paise) AS pd FROM core.seller_order so GROUP BY so.order_group_id) o
              ON o.order_group_id = g.id
            LEFT JOIN (SELECT cr.order_group_id, SUM(cr.discount_paise) AS d FROM core.coupon_redemption cr
                         JOIN core.coupon c ON c.id = cr.coupon_id AND c.scope = 'PLATFORM' GROUP BY cr.order_group_id) r
              ON r.order_group_id = g.id
           WHERE COALESCE(o.pd, 0) <> COALESCE(r.d, 0))
    INTO v_pricing;

  -- LLD 5.9 item 4: an exclusive edition's supply is its units in every state (an edition never published and with no units is
  -- skipped; a published one with its units gone, or no supply recorded, fails); an issued unit is on an order line that names
  -- it and has an ownership; an order line's unit is issued
  SELECT count(*) INTO v_supply FROM core.product p
    LEFT JOIN (SELECT u.product_id, count(*) AS n FROM core.inventory_unit u GROUP BY u.product_id) x ON x.product_id = p.id
   WHERE p.inventory_mode = 'EXCLUSIVE'
     AND NOT (p.published_at IS NULL AND x.n IS NULL)
     AND (p.exclusive_supply IS NULL OR p.exclusive_supply <> COALESCE(x.n, 0));
  SELECT (SELECT count(*) FROM core.inventory_unit u
            LEFT JOIN core.order_line ol ON ol.id = u.order_line_id AND ol.inventory_unit_id = u.id AND ol.product_id = u.product_id
            LEFT JOIN core.ownership o ON o.order_line_id = u.order_line_id
           WHERE (u.state IN ('ISSUED', 'REVOKED_ISSUED') AND ol.id IS NULL)
              OR (u.state = 'ISSUED' AND o.id IS NULL)
              OR (u.state IN ('AVAILABLE', 'RETIRED_UNSOLD') AND u.order_line_id IS NOT NULL))
       + (SELECT count(*) FROM core.order_line ol
            LEFT JOIN core.inventory_unit u ON u.id = ol.inventory_unit_id AND u.state IN ('ISSUED', 'REVOKED_ISSUED') AND u.order_line_id = ol.id
           WHERE ol.inventory_unit_id IS NOT NULL AND u.id IS NULL)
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
  IF v_pricing > 0 THEN v_failing := array_append(v_failing, 'ORDER_PRICING'); END IF;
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
                                         'orderArithmeticFailures', v_arith, 'orderPricingFailures', v_pricing,
                                         'editionsOffSupply', v_supply, 'unitsOffTheirOrders', v_units));
END $$;

-- ---------------------------------------------------------------- a failed attempt (internal)
-- Records the failure once, alerts, and switches purchases off after `reconciliation_max_consecutive_failures` failures in a row
-- that span at least `reconciliation_failure_min_span_seconds` from the first to the latest (a lost attempt counts at the time
-- it started).
CREATE OR REPLACE FUNCTION core.reconciliation_register_failure(p_attempt uuid, p_code text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_rows   int;
  v_streak bigint;
  v_first  timestamptz;
  v_latest timestamptz;
  v_max    int := core.reconciliation_max_failures();
  v_span   int := core.reconciliation_failure_min_span_seconds();
  v_off    timestamptz;
  v_run    uuid := core.uuid_v7();
BEGIN
  INSERT INTO core.reconciliation_event (attempt, kind, code, occurred_at)
  VALUES (p_attempt, 'FAILED', p_code,
          CASE WHEN p_code = 'LOST'
               THEN COALESCE((SELECT s.at FROM core.reconciliation_event s WHERE s.attempt = p_attempt AND s.kind = 'STARTED'), clock_timestamp())
               ELSE clock_timestamp() END)
    ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows = 0 THEN
    RETURN jsonb_build_object('recorded', false);
  END IF;
  -- failures in a row: since the last run that actually checked (an overlap skips nothing and counts for neither)
  SELECT count(*), min(f.occurred_at), max(f.occurred_at) INTO v_streak, v_first, v_latest
    FROM core.reconciliation_event f
   WHERE f.kind = 'FAILED'
     AND f.occurred_at > COALESCE((SELECT max(o.at) FROM core.reconciliation_event o
                                    WHERE o.kind = 'FINISHED' AND o.code IN ('OK', 'SKIPPED')), '-infinity'::timestamptz);
  IF v_streak >= v_max AND v_latest - v_first >= make_interval(secs => v_span) THEN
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

-- ---------------------------------------------------------------- a silent job
-- One outbox alert per stale episode: the episode is named by the newest run's time (or `install` when none ever ran) and kept
-- in a marker row, so no scan of audit.outbox is needed. Two small reads and, at most once per episode, one write.
CREATE OR REPLACE FUNCTION core.reconciliation_stale_check() RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_status  jsonb := core.reconciliation_status();
  v_episode text;
  v_seen    text;
BEGIN
  IF v_status ->> 'status' <> 'stale' THEN
    RETURN jsonb_build_object('stale', false, 'alerted', false);
  END IF;
  v_episode := COALESCE(v_status ->> 'lastRunAt', 'install');
  PERFORM core.lock_actor('core.reconciliation_stale', '00000000-0000-0000-0000-000000000000'::uuid);
  SELECT m.value INTO v_seen FROM core.reconciliation_marker m WHERE m.name = 'stale_alert';
  IF v_seen IS NOT DISTINCT FROM v_episode THEN
    RETURN jsonb_build_object('stale', true, 'alerted', false);
  END IF;
  INSERT INTO audit.outbox (event_id, type, aggregate_id, payload, payload_version)
  VALUES (core.uuid_v7(), 'reconciliation_stale', NULL,
          jsonb_build_object('lastRunAt', v_status ->> 'lastRunAt', 'staleSeconds', core.reconciliation_stale_seconds()), 1);
  INSERT INTO core.reconciliation_marker (name, value) VALUES ('stale_alert', v_episode)
    ON CONFLICT (name) DO UPDATE SET value = EXCLUDED.value, at = clock_timestamp();
  RETURN jsonb_build_object('stale', true, 'alerted', true);
END $$;
