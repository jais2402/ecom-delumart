-- Delulu Plus membership (PRD R5.5, R6.6, R9, R10, R13; US-40; docs/decisions.md #18).
--
--  * The price (₹2 lakh) and the period (30 days) are CONFIGURATION: config keys `membership_price_paise` and
--    `membership_period_days`, added to the allow-list of the Super Admin's delayed queue (core.config_key_registry,
--    0090), so they change only through the 24-hour cancellable queue and only for quotes made after the change.
--    The other tunables (renewal window, notice days, quote lifetime) are configuration keys with defaults and
--    clamps (core.membership_setting), mirrored by MEMBERSHIP_RULES in packages/core/src/membership.
--  * MEMBERSHIP_PURCHASE is paid through the normal payment attempt and the normal pay gate: core.membership_quote
--    makes the checkout session, core.start_payment_attempt (0101, re-created below with ONE change: the two
--    challenge methods are also offered for this session type) makes the attempt, core.commit_membership pays it.
--    The pay path is core.commit_company_registration's shape: idempotent, gated by the method's availability
--    and limits (0102), a business refusal records the attempt FAILED and leaves no row and no debit.
--  * The money: one MEMBERSHIP journal, buyer -price, SINK +price. Never GMV, never seller revenue, never a
--    creator-unlock route (no order group, so no creator_entitlement and no creator_route_evidence can follow:
--    both need an order group of the same transaction, 0016). core.membership rows are records of money: a
--    constraint trigger (core.assert_membership) accepts a row only inside the transaction that created its
--    MEMBERSHIP journal, for the acting user, for exactly the configured price and period, with the user's
--    SUCCEEDED session and attempt. Rows never change and are never deleted (expiry is the passing of time).
--    A MEMBERSHIP journal on its own (the owner acting for a user, as the existing tests do) stays what it was:
--    the user's own balance burned into SINK; the free-benefit direction is what the record rule closes.
--  * One membership at a time (MEMBERSHIP_ACTIVE): nothing running or waiting -> the period starts now; one
--    running, none waiting and its end within `membership_renewal_window_days` (3) -> the renewal starts exactly
--    when it ends; anything else is refused. TypeScript: purchaseWindow(); a database test checks they agree.
--  * Benefits are applied by the one pricing function only while the membership is running at quote AND at
--    commit (core.resolve_cart and core.purchase_write read it with clock_timestamp()); a membership that
--    expires between the two changes the total, so pay fails with CART_CHANGED and nothing is debited.
--  * Expiry: a time check at every read; core.membership_expiry_step (app_jobs) writes the in-app notice records
--    (EXPIRING, EXPIRED; RENEWED for a period a renewal took over), an outbox row and, for EXPIRED, the
--    membership_expired analytics event (a DATABASE-ONLY event: analytics.record_event refuses it from callers).
--  * Analytics allow-lists: membership_purchased, membership_expired, coupon_applied, coupon_rejected and
--    coupon_redeemed (0111 records the coupon ones); the coupon events carry one prop, `scope`, never a code.

-- ---------------------------------------------------------------- settings (invariant 10)
CREATE FUNCTION core.membership_setting_defaults() RETURNS TABLE (key text, dflt int, lo int, hi int)
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT d.key, d.dflt, d.lo, d.hi
    FROM (VALUES ('membership_period_days', 30, 1, 365),
                 ('membership_renewal_window_days', 3, 0, 30),
                 ('membership_notice_days', 3, 1, 30),
                 ('membership_quote_ttl_seconds', 300, 60, 3600)) AS d(key, dflt, lo, hi)
$$;

CREATE FUNCTION core.membership_setting_at(p_cfg int, p_key text) RETURNS int
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT GREATEST(d.lo, LEAST(core.config_int(p_cfg, ARRAY[d.key], d.dflt), d.hi))::int
    FROM core.membership_setting_defaults() d
   WHERE d.key = p_key
$$;

CREATE FUNCTION core.membership_setting(p_key text) RETURNS int
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT core.membership_setting_at(core.current_config_id(), p_key)
$$;

-- The price under a configuration version, clamped to the bounds the console key has.
CREATE FUNCTION core.membership_price_at(p_cfg int) RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT GREATEST(10000::bigint, LEAST(core.config_paise(p_cfg, ARRAY['membership_price_paise'], 20000000), 1000000000::bigint))
$$;

-- The defaults as MEMBERSHIP_RULES names them; for a drift test.
CREATE FUNCTION core.membership_rules() RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT jsonb_build_object(
    'pricePaise', '20000000', 'priceMinPaise', '10000', 'priceMaxPaise', '1000000000',
    'periodDays', (SELECT d.dflt FROM core.membership_setting_defaults() d WHERE d.key = 'membership_period_days'),
    'periodMinDays', (SELECT d.lo FROM core.membership_setting_defaults() d WHERE d.key = 'membership_period_days'),
    'periodMaxDays', (SELECT d.hi FROM core.membership_setting_defaults() d WHERE d.key = 'membership_period_days'),
    'renewalWindowDays', (SELECT d.dflt FROM core.membership_setting_defaults() d WHERE d.key = 'membership_renewal_window_days'),
    'renewalWindowMaxDays', (SELECT d.hi FROM core.membership_setting_defaults() d WHERE d.key = 'membership_renewal_window_days'),
    'noticeDays', (SELECT d.dflt FROM core.membership_setting_defaults() d WHERE d.key = 'membership_notice_days'),
    'noticeMaxDays', (SELECT d.hi FROM core.membership_setting_defaults() d WHERE d.key = 'membership_notice_days'),
    'quoteTtlSeconds', (SELECT d.dflt FROM core.membership_setting_defaults() d WHERE d.key = 'membership_quote_ttl_seconds'),
    'quoteTtlMinSeconds', (SELECT d.lo FROM core.membership_setting_defaults() d WHERE d.key = 'membership_quote_ttl_seconds'),
    'quoteTtlMaxSeconds', (SELECT d.hi FROM core.membership_setting_defaults() d WHERE d.key = 'membership_quote_ttl_seconds'))
$$;

-- ---------------------------------------------------------------- the delayed queue: two more configuration keys
-- 0090's registry with the price and the period. Mirrors CONFIG_KEYS in packages/core/src/console-config.
CREATE OR REPLACE FUNCTION core.config_key_registry()
RETURNS TABLE (key text, path text[], kind text, min_value bigint, max_value bigint, default_value bigint, ord int)
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT v.key, v.path, v.kind, v.min_value, v.max_value, v.default_value, v.ord
    FROM (VALUES
      ('fee_percent',                ARRAY['fee_percent'],                    'percent', 0::bigint, 20::bigint,       5::bigint,       1),
      ('delivery_fee_paise.STANDARD', ARRAY['delivery_fee_paise', 'STANDARD'], 'paise',   0::bigint, 10000000::bigint, 100000::bigint,  2),
      ('delivery_fee_paise.EXPRESS',  ARRAY['delivery_fee_paise', 'EXPRESS'],  'paise',   0::bigint, 10000000::bigint, 1000000::bigint, 3),
      ('delivery_fee_paise.ZAP',      ARRAY['delivery_fee_paise', 'ZAP'],      'paise',   0::bigint, 10000000::bigint, 5000000::bigint, 4),
      ('membership_price_paise',      ARRAY['membership_price_paise'],         'paise',   10000::bigint, 1000000000::bigint, 20000000::bigint, 5),
      ('membership_period_days',      ARRAY['membership_period_days'],         'days',    1::bigint, 365::bigint,      30::bigint,      6)
    ) AS v(key, path, kind, min_value, max_value, default_value, ord)
$$;

-- ---------------------------------------------------------------- the record of a purchase
ALTER TABLE core.membership
  ADD COLUMN session_id         uuid UNIQUE REFERENCES core.checkout_session (id),
  ADD COLUMN payment_attempt_id uuid UNIQUE REFERENCES core.payment_attempt (id),
  ADD COLUMN price_paise        bigint CHECK (price_paise > 0),
  ADD COLUMN config_version     int REFERENCES core.config_version (id),
  ADD COLUMN created_at         timestamptz NOT NULL DEFAULT clock_timestamp(),
  ADD COLUMN created_txid       bigint NOT NULL DEFAULT txid_current();
-- (the new columns are nullable only so that rows written by a raw writer in tests stay insertable; the
--  constraint trigger below refuses any membership row without them)
CREATE TRIGGER stamp_txid BEFORE INSERT ON core.membership
  FOR EACH ROW EXECUTE FUNCTION ledger.stamp_journal_txid();

CREATE FUNCTION core.guard_membership() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF TG_OP IN ('DELETE', 'TRUNCATE') THEN
    RAISE EXCEPTION 'core.membership rows are never deleted (records of money)' USING ERRCODE = 'restrict_violation';
  END IF;
  RAISE EXCEPTION 'membership % never changes; its period ends by the passing of time', OLD.id
    USING ERRCODE = 'check_violation';
END $$;
CREATE TRIGGER guard BEFORE UPDATE OR DELETE ON core.membership
  FOR EACH ROW EXECUTE FUNCTION core.guard_membership();
CREATE TRIGGER no_truncate BEFORE TRUNCATE ON core.membership
  FOR EACH STATEMENT EXECUTE FUNCTION core.guard_membership();

-- The in-app notices of a membership's life; written by the expiry step only. Never changed or deleted.
CREATE TABLE core.membership_notice (
  id            uuid PRIMARY KEY,
  membership_id uuid NOT NULL REFERENCES core.membership (id),
  user_id       uuid NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('EXPIRING', 'EXPIRED', 'RENEWED')),
  created_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (membership_id, kind)
);
CREATE INDEX membership_notice_user ON core.membership_notice (user_id, created_at DESC);
ALTER TABLE core.membership_notice ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON core.membership_notice FROM PUBLIC, anon, authenticated, app_web, app_pay, app_jobs, npc_worker, research_ro;
GRANT SELECT ON core.membership_notice TO app_web, app_pay;
CREATE POLICY own_rows ON core.membership_notice FOR SELECT TO app_web, app_pay USING (user_id = core.actor_id());
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE ON core.membership_notice
  FOR EACH ROW EXECUTE FUNCTION audit.forbid_change();
CREATE TRIGGER no_truncate BEFORE TRUNCATE ON core.membership_notice
  FOR EACH STATEMENT EXECUTE FUNCTION audit.forbid_change();

-- ---------------------------------------------------------------- who may buy, and the period (mirrors purchaseWindow)
CREATE FUNCTION core.membership_window(p_actor uuid, p_now timestamptz, p_period_days int, p_window_days int)
RETURNS TABLE (allowed boolean, renewal boolean, starts_at timestamptz, ends_at timestamptz, opens_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_span    interval := make_interval(secs => p_period_days::bigint * 86400);   -- a fixed length, never calendar days
  v_latest  timestamptz;
  v_waiting boolean;
BEGIN
  SELECT max(m.ends_at), COALESCE(bool_or(m.starts_at > p_now), false) INTO v_latest, v_waiting
    FROM core.membership m WHERE m.user_id = p_actor AND m.ends_at > p_now;
  IF v_latest IS NULL THEN
    RETURN QUERY SELECT true, false, p_now, p_now + v_span, NULL::timestamptz;
    RETURN;
  END IF;
  opens_at := v_latest - make_interval(secs => p_window_days::bigint * 86400);
  IF v_waiting OR p_now < opens_at THEN
    RETURN QUERY SELECT false, false, NULL::timestamptz, NULL::timestamptz, opens_at;
    RETURN;
  END IF;
  RETURN QUERY SELECT true, true, v_latest, v_latest + v_span, NULL::timestamptz;
END $$;

-- ---------------------------------------------------------------- the structural rule of a membership row
CREATE FUNCTION core.assert_membership() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  actor      uuid := core.actor_id();
  ses        record;
  j          record;
  actor_acct uuid;
  price      bigint;
  period     int;
  win        int;
  ttl        int;
  n_post     int;
  buyer_dr   bigint;
  sink_cr    bigint;
BEGIN
  PERFORM ledger.require_read_committed();
  IF NEW.user_id IS DISTINCT FROM actor THEN
    RAISE EXCEPTION 'membership %: only the acting user buys their own membership', NEW.id USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.session_id IS NULL OR NEW.payment_attempt_id IS NULL OR NEW.price_paise IS NULL OR NEW.config_version IS NULL THEN
    RAISE EXCEPTION 'membership %: needs its checkout session, payment attempt, price and configuration version', NEW.id
      USING ERRCODE = 'check_violation';
  END IF;
  SELECT jr.id, jr.created_at INTO j FROM ledger.journal jr
   WHERE jr.id = NEW.journal_id AND jr.event_type = 'MEMBERSHIP' AND jr.created_txid = txid_current()
     AND jr.config_version = NEW.config_version;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'membership %: needs a MEMBERSHIP journal of this transaction', NEW.id USING ERRCODE = 'check_violation';
  END IF;
  SELECT la.id INTO actor_acct FROM ledger.ledger_account la WHERE la.user_id = actor AND la.type = 'USER';
  SELECT count(*), COALESCE(-SUM(p.amount) FILTER (WHERE p.account_id = actor_acct), 0),
         COALESCE(SUM(p.amount) FILTER (WHERE p.account_id = '00000000-0000-7000-8000-000000000002'::uuid), 0)
    INTO n_post, buyer_dr, sink_cr
    FROM ledger.posting p WHERE p.journal_id = NEW.journal_id;
  IF n_post <> 2 OR buyer_dr <> NEW.price_paise OR sink_cr <> NEW.price_paise THEN
    RAISE EXCEPTION 'membership %: its journal is the buyer paying exactly the price to SINK, nothing else', NEW.id
      USING ERRCODE = 'check_violation';
  END IF;
  price := core.membership_price_at(NEW.config_version);
  period := core.membership_setting_at(NEW.config_version, 'membership_period_days');
  win := core.membership_setting_at(NEW.config_version, 'membership_renewal_window_days');
  ttl := core.membership_setting_at(NEW.config_version, 'membership_quote_ttl_seconds');
  IF NEW.price_paise <> price THEN
    RAISE EXCEPTION 'membership %: the price is not the configured price', NEW.id USING ERRCODE = 'check_violation';
  END IF;
  IF extract(epoch FROM NEW.ends_at - NEW.starts_at) <> period::numeric * 86400 THEN
    RAISE EXCEPTION 'membership %: the period is not the configured number of days', NEW.id USING ERRCODE = 'check_violation';
  END IF;
  -- the period starts now (within clock skew of the journal), or is the renewal that starts exactly when
  -- another of the user's periods ends, no further out than the renewal window
  IF NOT (NEW.starts_at BETWEEN j.created_at - interval '2 seconds' AND j.created_at + interval '1 second')
     AND NOT (NEW.starts_at > j.created_at
              AND NEW.starts_at <= j.created_at + make_interval(secs => win::bigint * 86400)
              AND EXISTS (SELECT 1 FROM core.membership o WHERE o.user_id = NEW.user_id AND o.id <> NEW.id
                             AND o.ends_at = NEW.starts_at)) THEN
    RAISE EXCEPTION 'membership %: a period starts now or when the running one ends (inside the renewal window)', NEW.id
      USING ERRCODE = 'check_violation';
  END IF;
  SELECT cs.* INTO ses FROM core.checkout_session cs WHERE cs.id = NEW.session_id;
  IF NOT FOUND OR ses.user_id IS DISTINCT FROM NEW.user_id OR ses.type <> 'MEMBERSHIP_PURCHASE' OR ses.state <> 'SUCCEEDED'
     OR ses.total_paise <> NEW.price_paise OR ses.config_version <> NEW.config_version
     OR ses.expires_at > ses.created_at + make_interval(secs => ttl)
     OR ses.config_version IS DISTINCT FROM (SELECT cv.id FROM core.config_version cv
                                              WHERE cv.effective_from <= ses.created_at ORDER BY cv.id DESC LIMIT 1) THEN
    RAISE EXCEPTION 'membership %: needs the buyer''s SUCCEEDED MEMBERSHIP_PURCHASE session for this price and configuration', NEW.id
      USING ERRCODE = 'check_violation';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM core.payment_attempt pa
                  WHERE pa.id = NEW.payment_attempt_id AND pa.session_id = NEW.session_id AND pa.user_id = NEW.user_id
                    AND pa.state = 'SUCCEEDED' AND pa.authenticated_at IS NOT NULL) THEN
    RAISE EXCEPTION 'membership %: needs an authenticated, SUCCEEDED attempt on its session', NEW.id USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM core.order_group g WHERE g.session_id = NEW.session_id OR g.payment_attempt_id = NEW.payment_attempt_id)
     OR EXISTS (SELECT 1 FROM core.company_registration r
                 WHERE r.session_id = NEW.session_id OR r.payment_attempt_id = NEW.payment_attempt_id) THEN
    RAISE EXCEPTION 'membership %: a membership is not a product order or a registration', NEW.id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER membership_consistent AFTER INSERT ON core.membership
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION core.assert_membership();

-- 0034's rule (a SUCCEEDED session or attempt needs what it paid for) with the membership branch.
CREATE OR REPLACE FUNCTION core.assert_succeeded_has_order() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  kind text;
BEGIN
  PERFORM ledger.require_read_committed();
  IF NEW.state <> 'SUCCEEDED' THEN
    RETURN NULL;
  END IF;
  IF TG_TABLE_NAME = 'payment_attempt' THEN
    SELECT cs.type INTO kind FROM core.checkout_session cs WHERE cs.id = NEW.session_id;
  ELSE
    kind := NEW.type;
  END IF;
  IF kind = 'COMPANY_REGISTRATION' THEN
    IF NOT EXISTS (SELECT 1 FROM core.company_registration r
                    WHERE CASE TG_TABLE_NAME WHEN 'payment_attempt' THEN r.payment_attempt_id ELSE r.session_id END = NEW.id) THEN
      RAISE EXCEPTION '% % is SUCCEEDED without a company registration', TG_TABLE_NAME, NEW.id
        USING ERRCODE = 'check_violation';
    END IF;
  ELSIF kind = 'MEMBERSHIP_PURCHASE' THEN
    IF NOT EXISTS (SELECT 1 FROM core.membership m
                    WHERE CASE TG_TABLE_NAME WHEN 'payment_attempt' THEN m.payment_attempt_id ELSE m.session_id END = NEW.id) THEN
      RAISE EXCEPTION '% % is SUCCEEDED without a membership', TG_TABLE_NAME, NEW.id USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NOT EXISTS (
       SELECT 1 FROM core.order_group g
        WHERE CASE TG_TABLE_NAME WHEN 'payment_attempt' THEN g.payment_attempt_id ELSE g.session_id END = NEW.id) THEN
    RAISE EXCEPTION '% % is SUCCEEDED without an order group', TG_TABLE_NAME, NEW.id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;

-- ---------------------------------------------------------------- the payment attempt (0101) offers every method
-- core.start_payment_attempt exactly as 0101 defines it, except that DELULUPAY_ID and NET_BANKING are refused only
-- for a session that is neither a PRODUCT_PURCHASE nor a MEMBERSHIP_PURCHASE (a company registration still takes
-- BALANCE or CARD).
CREATE OR REPLACE FUNCTION core.start_payment_attempt(p_session_id uuid, p_method text, p_card_id uuid,
                                           p_delulupay_id text, p_scenario text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET lock_timeout = '2s' AS $$
DECLARE
  actor    uuid := core.actor_id();
  s        record;
  c        record;
  aid      uuid := core.uuid_v7();
  ref      text := 'DLP-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 20));
  v_id     text;
  v_own    text;
  v_scenario text := p_scenario;
BEGIN
  IF actor IS NULL THEN
    PERFORM core.fail('FORBIDDEN', 'sign in to continue');
  END IF;
  PERFORM ledger.require_read_committed();
  IF p_method IS NULL OR p_method <> ALL (core.payment_method_names()) THEN
    PERFORM core.fail('VALIDATION_FAILED', 'unsupported payment method');
  END IF;
  -- at most `payment_attempts_per_minute` (10) attempts per actor in any rolling minute
  PERFORM core.lock_actor('core.payment_attempt', actor);
  IF (SELECT count(*) FROM core.payment_attempt pa
       WHERE pa.user_id = actor AND pa.created_at > clock_timestamp() - interval '1 minute')
     >= core.config_int(core.current_config_id(), ARRAY['payment_attempts_per_minute'], 10) THEN
    PERFORM core.fail('RATE_LIMITED', 'too many payment attempts; try again in a minute');
  END IF;
  IF p_method = 'CARD' AND p_card_id IS NULL THEN
    PERFORM core.fail('VALIDATION_FAILED', 'cardId must be a uuid');
  END IF;
  IF p_method <> 'CARD' AND p_card_id IS NOT NULL THEN
    PERFORM core.fail('VALIDATION_FAILED', 'a card is only given for CARD payments');
  END IF;
  IF p_method = 'DELULUPAY_ID' AND (p_delulupay_id IS NULL OR char_length(p_delulupay_id) > 80) THEN
    PERFORM core.fail('VALIDATION_FAILED', 'give your DeluluPay ID');
  END IF;
  IF p_method <> 'DELULUPAY_ID' AND p_delulupay_id IS NOT NULL THEN
    PERFORM core.fail('VALIDATION_FAILED', 'a DeluluPay ID is only given for DELULUPAY_ID payments');
  END IF;
  SELECT cs.state, cs.type, cs.total_paise, cs.expires_at <= clock_timestamp() AS expired INTO s
    FROM core.checkout_session cs WHERE cs.id = p_session_id AND cs.user_id = actor;
  IF NOT FOUND THEN
    PERFORM core.fail('NOT_FOUND', 'checkout session not found');
  END IF;
  IF s.state <> 'OPEN' THEN
    PERFORM core.fail('CONFLICT', 'checkout session is no longer open');
  END IF;
  IF s.expired THEN
    PERFORM core.fail('CHECKOUT_EXPIRED', 'checkout session has expired');
  END IF;
  IF p_method IN ('DELULUPAY_ID', 'NET_BANKING') AND s.type NOT IN ('PRODUCT_PURCHASE', 'MEMBERSHIP_PURCHASE') THEN
    PERFORM core.fail('METHOD_UNAVAILABLE', 'That payment method is not available for this payment. No fictional money moved.');
  END IF;

  -- the typed DeluluPay ID: the payer's own, or (staff and staging only) a reserved test ID
  IF p_method = 'DELULUPAY_ID' THEN
    v_id := lower(btrim(p_delulupay_id));
    IF v_id !~ '^[a-z0-9][a-z0-9._-]{1,40}@delulu$' THEN
      PERFORM core.fail('VALIDATION_FAILED', 'DeluluPay IDs end in @delulu');
    END IF;
    SELECT lower(ba.upi_style_id) INTO v_own FROM core.bank_account ba WHERE ba.user_id = actor;
    IF v_id LIKE 'testpay.%' THEN
      IF NOT core.payment_scenarios_allowed(actor) OR core.payment_scenario_of_test_id(v_id) IS NULL
         OR (v_scenario IS NOT NULL AND v_scenario <> core.payment_scenario_of_test_id(v_id)) THEN
        PERFORM core.fail('VALIDATION_FAILED', 'enter your own DeluluPay ID');
      END IF;
      v_scenario := core.payment_scenario_of_test_id(v_id);
    ELSIF v_own IS DISTINCT FROM v_id THEN
      PERFORM core.fail('VALIDATION_FAILED', 'enter your own DeluluPay ID');
    END IF;
  END IF;
  IF v_scenario IS NOT NULL
     AND (v_scenario <> ALL (core.payment_scenario_names()) OR NOT core.payment_scenarios_allowed(actor)) THEN
    PERFORM core.fail('VALIDATION_FAILED', 'unknown scenario');
  END IF;

  -- availability and limits (PRD R4.2, R7): off, in maintenance, over a limit
  PERFORM core.payment_method_gate(actor, p_method, s.total_paise);

  IF p_method = 'CARD' THEN
    SELECT vc.status, vc.merchant_scope INTO c FROM core.virtual_card vc
     WHERE vc.id = p_card_id AND vc.user_id = actor;
    IF NOT FOUND THEN
      PERFORM core.fail('CARD_NOT_OWNED', 'card not found for this user');
    ELSIF c.status = 'FROZEN' THEN
      PERFORM core.fail('CARD_FROZEN', 'card is frozen');
    ELSIF c.status <> 'ACTIVE' THEN
      PERFORM core.fail('CARD_REPLACED', 'card has been replaced');
    ELSIF c.merchant_scope <> 'DELULUMART' THEN
      PERFORM core.fail('MERCHANT_NOT_ALLOWED', 'card cannot be used here');
    END IF;
  END IF;
  INSERT INTO core.payment_attempt (id, session_id, user_id, method, card_id, reference, scenario)
  VALUES (aid, p_session_id, actor, p_method, p_card_id, ref, v_scenario);
  SET CONSTRAINTS ALL IMMEDIATE;
  SET CONSTRAINTS ALL DEFERRED;
  RETURN jsonb_build_object('attemptId', aid, 'reference', ref, 'method', p_method,
                            'authenticated', p_method = 'BALANCE');
END $$;

-- 0104's per-day total, now also counting a captured membership payment on the day it was paid.
CREATE OR REPLACE FUNCTION core.payment_method_used_today(p_actor uuid, p_method text) RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT COALESCE(sum(cs.total_paise), 0)::bigint
    FROM core.payment_attempt pa
    JOIN core.checkout_session cs ON cs.id = pa.session_id
    LEFT JOIN core.order_group g ON g.payment_attempt_id = pa.id
    LEFT JOIN core.company_registration cr ON cr.payment_attempt_id = pa.id
    LEFT JOIN core.membership mb ON mb.payment_attempt_id = pa.id
   WHERE pa.user_id = p_actor AND pa.method = p_method AND pa.state = 'SUCCEEDED'
     AND COALESCE(g.created_at, cr.created_at, mb.created_at, pa.created_at)
         >= (date_trunc('day', clock_timestamp() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')
$$;

-- ---------------------------------------------------------------- quote
-- {sessionId, expiresAt, pricePaise, periodDays, startsAt, endsAt, renewal, balancePaise, balanceAfterPaise (null
-- when the balance does not cover it), sufficient}. Refusals: FORBIDDEN, ONBOARDING_REQUIRED, MEMBERSHIP_ACTIVE
-- (with the time the renewal opens in the message), MAINTENANCE. A person holds one live quote: earlier open
-- membership quotes expire.
CREATE FUNCTION core.membership_quote() RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET lock_timeout = '2s' AS $$
DECLARE
  actor   uuid := core.actor_id();
  cfg     int := core.current_config_id();
  acct    uuid;
  price   bigint;
  period  int;
  win     record;
  balance bigint;
  sid     uuid := core.uuid_v7();
  expires timestamptz;
  quote   jsonb;
BEGIN
  IF actor IS NULL THEN
    PERFORM core.fail('FORBIDDEN', 'sign in to continue');
  END IF;
  PERFORM ledger.require_read_committed();
  IF cfg IS NULL THEN
    PERFORM core.fail('MAINTENANCE', 'no effective configuration version');
  END IF;
  SELECT la.id INTO acct FROM ledger.ledger_account la WHERE la.user_id = actor AND la.type = 'USER';
  IF acct IS NULL THEN
    PERFORM core.fail('ONBOARDING_REQUIRED', 'finish onboarding first');
  END IF;
  PERFORM core.lock_actor('core.membership', actor);
  price := core.membership_price_at(cfg);
  period := core.membership_setting_at(cfg, 'membership_period_days');
  SELECT * INTO win FROM core.membership_window(actor, clock_timestamp(), period,
                                                core.membership_setting_at(cfg, 'membership_renewal_window_days'));
  IF NOT win.allowed THEN
    PERFORM core.fail('MEMBERSHIP_ACTIVE', 'you already have Delulu Plus; renewal opens ' || to_char(win.opens_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'));
  END IF;
  UPDATE core.checkout_session cs SET state = 'EXPIRED'
   WHERE cs.user_id = actor AND cs.type = 'MEMBERSHIP_PURCHASE' AND cs.state = 'OPEN';
  quote := jsonb_build_object('version', 1, 'kind', 'MEMBERSHIP_PURCHASE', 'pricePaise', price::text,
                              'periodDays', period, 'configVersion', cfg);
  INSERT INTO core.checkout_session (id, user_id, type, quote, total_paise, config_version, expires_at)
  VALUES (sid, actor, 'MEMBERSHIP_PURCHASE', quote, price, cfg,
          now() + make_interval(secs => core.membership_setting_at(cfg, 'membership_quote_ttl_seconds')))
  RETURNING expires_at INTO expires;
  SELECT w.available_paise INTO balance FROM ledger.wallet w WHERE w.account_id = acct;
  RETURN jsonb_build_object(
    'sessionId', sid, 'expiresAt', expires, 'pricePaise', price::text, 'periodDays', period,
    'startsAt', win.starts_at, 'endsAt', win.ends_at, 'renewal', win.renewal,
    'balancePaise', COALESCE(balance, 0)::text,
    'balanceAfterPaise', CASE WHEN COALESCE(balance, 0) >= price THEN (balance - price)::text END,
    'sufficient', COALESCE(balance, 0) >= price);
END $$;

-- ---------------------------------------------------------------- the purchase transaction
-- The locked part, run inside commit_membership's exception block: a business refusal (DM001) rolls back everything
-- it did. Lock order (LLD §4): the actor's advisory locks, #1 the session, #3 the buyer's memberships, #8 the card,
-- #9 the wallet.
CREATE FUNCTION core.membership_write(actor uuid, p_session_id uuid, p_attempt_id uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET lock_timeout = '2s' AS $$
DECLARE
  ses       record;
  att       record;
  card      record;
  price     bigint;
  period    int;
  win       record;
  acct      uuid;
  balance   bigint;
  bal_after bigint;
  j_created timestamptz;
  starts    timestamptz;
  m_id      uuid := core.uuid_v7();
  journal_id uuid := core.uuid_v7();
BEGIN
  IF core.actor_id() IS DISTINCT FROM actor THEN
    PERFORM core.fail('FORBIDDEN', 'sign in to continue');
  END IF;
  PERFORM core.lock_actor('core.membership', actor);
  -- #1 checkout session (the actor's own MEMBERSHIP_PURCHASE one)
  SELECT cs.*, cs.expires_at <= clock_timestamp() AS expired INTO ses
    FROM core.checkout_session cs
   WHERE cs.id = p_session_id AND cs.user_id = actor AND cs.type = 'MEMBERSHIP_PURCHASE'
   FOR NO KEY UPDATE;
  IF NOT FOUND THEN PERFORM core.fail('NOT_FOUND', 'membership quote not found'); END IF;
  IF ses.state <> 'OPEN' THEN PERFORM core.fail('CONFLICT', 'this membership quote is no longer open'); END IF;
  IF ses.expired THEN PERFORM core.fail('CHECKOUT_EXPIRED', 'this membership quote has expired; ask for a new one'); END IF;

  SELECT pa.*, pa.authenticated_at IS NOT NULL AS authenticated INTO att
    FROM core.payment_attempt pa WHERE pa.id = p_attempt_id AND pa.user_id = actor;
  IF NOT FOUND THEN PERFORM core.fail('NOT_FOUND', 'payment attempt not found'); END IF;
  IF att.session_id <> p_session_id THEN PERFORM core.fail('VALIDATION_FAILED', 'attempt belongs to another session'); END IF;
  IF att.state <> 'PENDING' THEN PERFORM core.fail('CONFLICT', 'payment attempt is no longer pending'); END IF;
  IF NOT att.authenticated THEN
    PERFORM core.fail('PAYMENT_PENDING', 'payment is awaiting authentication');
  END IF;
  IF att.method <> ALL (core.payment_method_names()) THEN PERFORM core.fail('METHOD_UNAVAILABLE', 'method not offered'); END IF;
  IF core.payment_method_switch(att.method) IS NOT NULL AND NOT core.switch_on(core.payment_method_switch(att.method)) THEN
    PERFORM core.fail('METHOD_UNAVAILABLE', 'That payment method is switched off right now. No fictional money moved.');
  END IF;

  -- the price and the period of the configuration the quote was made under
  price := core.membership_price_at(ses.config_version);
  period := core.membership_setting_at(ses.config_version, 'membership_period_days');
  IF price <> ses.total_paise THEN PERFORM core.fail('PRICE_CHANGED', 'the price changed since the quote'); END IF;

  -- #3 the buyer's memberships (locked, then the rule is judged on what is committed)
  PERFORM 1 FROM core.membership m WHERE m.user_id = actor ORDER BY m.id FOR UPDATE;
  SELECT * INTO win FROM core.membership_window(actor, clock_timestamp(), period,
                                                core.membership_setting_at(ses.config_version, 'membership_renewal_window_days'));
  IF NOT win.allowed THEN
    PERFORM core.fail('MEMBERSHIP_ACTIVE', 'you already have Delulu Plus');
  END IF;

  -- #8 card: the actor's own
  IF att.method = 'CARD' THEN
    SELECT vc.status, vc.merchant_scope INTO card FROM core.virtual_card vc
     WHERE vc.id = att.card_id AND vc.user_id = actor FOR NO KEY UPDATE;
    IF NOT FOUND THEN PERFORM core.fail('CARD_NOT_OWNED', 'card not found for this user');
    ELSIF card.status = 'FROZEN' THEN PERFORM core.fail('CARD_FROZEN', 'card is frozen');
    ELSIF card.status <> 'ACTIVE' THEN PERFORM core.fail('CARD_REPLACED', 'card has been replaced');
    ELSIF card.merchant_scope <> 'DELULUMART' THEN PERFORM core.fail('MERCHANT_NOT_ALLOWED', 'card cannot be used here');
    END IF;
  END IF;
  -- #9 the wallet (ledger.sync_wallets locks it, waiting at most 2 s)
  SELECT la.id INTO acct FROM ledger.ledger_account la WHERE la.user_id = actor AND la.type = 'USER';
  IF acct IS NULL THEN PERFORM core.fail('ONBOARDING_REQUIRED', 'finish onboarding first'); END IF;
  PERFORM ledger.sync_wallets(ARRAY[acct]);
  SELECT w.available_paise INTO balance FROM ledger.wallet w WHERE w.account_id = acct;
  IF COALESCE(balance, 0) < price THEN PERFORM core.fail('INSUFFICIENT_FUNDS', 'not enough fictional balance'); END IF;

  -- ------------------------------------------------ writes
  SET CONSTRAINTS ALL DEFERRED;   -- whatever mode the caller left: the checks run below, synchronously
  INSERT INTO ledger.journal (id, event_type, config_version, idempotency_ref)
  VALUES (journal_id, 'MEMBERSHIP', ses.config_version, p_attempt_id);
  INSERT INTO ledger.posting (journal_id, account_id, amount, memo)
  VALUES (journal_id, acct, -price, 'Delulu Plus membership'),
         (journal_id, '00000000-0000-7000-8000-000000000002'::uuid, price, 'Delulu Plus membership');
  SELECT jr.created_at INTO j_created FROM ledger.journal jr WHERE jr.id = journal_id;
  starts := CASE WHEN win.renewal THEN win.starts_at ELSE j_created END;
  INSERT INTO core.membership (id, user_id, starts_at, ends_at, journal_id, session_id, payment_attempt_id, price_paise,
                               config_version)
  VALUES (m_id, actor, starts, starts + make_interval(secs => period::bigint * 86400), journal_id, p_session_id,
          p_attempt_id, price, ses.config_version);
  PERFORM ledger.sync_wallets(ARRAY[acct]);
  SELECT w.available_paise INTO bal_after FROM ledger.wallet w WHERE w.account_id = acct;
  IF bal_after IS DISTINCT FROM balance - price THEN
    RAISE EXCEPTION 'membership: the wallet did not follow the postings' USING ERRCODE = 'internal_error';
  END IF;
  UPDATE core.payment_attempt SET state = 'SUCCEEDED' WHERE id = p_attempt_id;
  UPDATE core.checkout_session SET state = 'SUCCEEDED' WHERE id = p_session_id;
  -- ids and amounts only: no personal data (invariant 8)
  INSERT INTO audit.outbox (event_id, type, aggregate_id, payload, payload_version)
  VALUES (core.uuid_v7(), 'membership_purchased', m_id, jsonb_build_object(
    'membershipId', m_id, 'journalId', journal_id, 'checkoutSessionId', p_session_id, 'paymentAttemptId', p_attempt_id,
    'userId', actor, 'configVersion', ses.config_version, 'pricePaise', price::text, 'renewal', win.renewal), 1);

  -- every structural check now; this seals the journal (R9)
  SET CONSTRAINTS ALL IMMEDIATE;
  SET CONSTRAINTS ALL DEFERRED;

  RETURN jsonb_build_object('membershipId', m_id, 'startsAt', starts,
    'endsAt', starts + make_interval(secs => period::bigint * 86400), 'pricePaise', price::text, 'periodDays', period,
    'renewal', win.renewal, 'balanceAfterPaise', bal_after::text, 'paymentReference', att.reference);
END $$;

-- The pay transaction of a membership, like core.commit_company_registration (0104): {status: 'SUCCEEDED', receipt,
-- replayed} or {status: 'FAILED', error, replayed}.
CREATE FUNCTION core.commit_membership(session_id uuid, attempt_id uuid, idempotency_key text, request_hash bytea) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET lock_timeout = '2s' AS $$
DECLARE
  actor   uuid := core.actor_id();
  rec     core.idempotency_record;
  receipt jsonb;
  code    text;
  msg     text;
BEGIN
  IF actor IS NULL THEN
    PERFORM core.fail('FORBIDDEN', 'sign in to continue');
  END IF;
  PERFORM ledger.require_read_committed();
  IF session_id IS NULL OR attempt_id IS NULL OR request_hash IS NULL THEN
    PERFORM core.fail('VALIDATION_FAILED', 'session, attempt and request hash are required');
  END IF;
  rec := core.idem_begin(actor, 'membership.buy', idempotency_key, request_hash);
  IF rec.status = 200 THEN
    RETURN jsonb_build_object('status', 'SUCCEEDED', 'replayed', true, 'receipt', rec.response);
  ELSIF rec.status IS NOT NULL THEN
    RETURN jsonb_build_object('status', 'FAILED', 'replayed', true, 'error', rec.response -> 'error');
  END IF;
  IF NOT core.switch_on('purchases') THEN
    PERFORM core.fail('MAINTENANCE', 'payments are switched off');
  END IF;
  BEGIN
    -- the method's availability and limits, as at the pay step of a purchase (0102)
    PERFORM core.payment_method_gate_for_pay(actor, commit_membership.session_id, commit_membership.attempt_id);
    receipt := core.membership_write(actor, commit_membership.session_id, commit_membership.attempt_id);
    UPDATE core.idempotency_record r SET status = 200, response = receipt
     WHERE r.user_id = actor AND r.command = 'membership.buy' AND r.key = idempotency_key;
    RETURN jsonb_build_object('status', 'SUCCEEDED', 'replayed', false, 'receipt', receipt);
  EXCEPTION WHEN SQLSTATE 'DM001' THEN
    GET STACKED DIAGNOSTICS msg = MESSAGE_TEXT, code = PG_EXCEPTION_HINT;
    IF code = 'PAYMENT_PENDING' THEN
      RAISE;   -- retryable once the challenge is complete
    END IF;
  END;
  UPDATE core.idempotency_record r
     SET status = 422, response = jsonb_build_object('error', jsonb_build_object('code', code, 'message', msg))
   WHERE r.user_id = actor AND r.command = 'membership.buy' AND r.key = idempotency_key;
  UPDATE core.payment_attempt pa SET state = 'FAILED', failure_code = code
   WHERE pa.id = commit_membership.attempt_id AND pa.session_id = commit_membership.session_id
     AND pa.user_id = actor AND pa.state = 'PENDING';
  SET CONSTRAINTS ALL IMMEDIATE;
  SET CONSTRAINTS ALL DEFERRED;
  RETURN jsonb_build_object('status', 'FAILED', 'replayed', false,
                            'error', jsonb_build_object('code', code, 'message', msg));
END $$;

-- ---------------------------------------------------------------- reads
-- The actor's own status (private). The state is judged by the clock at the read, whether or not the jobs step ran.
CREATE FUNCTION core.my_membership() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  actor   uuid := core.actor_id();
  cfg     int := core.current_config_id();
  v_now   timestamptz := clock_timestamp();
  run     record;
  nxt     record;
  former  boolean;
  period  int := core.membership_setting_at(cfg, 'membership_period_days');
  win     record;
  notice  int := core.membership_setting_at(cfg, 'membership_notice_days');
  v_state text;
BEGIN
  IF actor IS NULL THEN
    PERFORM core.fail('FORBIDDEN', 'sign in to continue');
  END IF;
  SELECT m.starts_at, m.ends_at INTO run FROM core.membership m
   WHERE m.user_id = actor AND m.starts_at <= v_now AND m.ends_at > v_now;
  SELECT m.starts_at, m.ends_at INTO nxt FROM core.membership m
   WHERE m.user_id = actor AND m.starts_at > v_now ORDER BY m.starts_at LIMIT 1;
  former := EXISTS (SELECT 1 FROM core.membership m WHERE m.user_id = actor AND m.ends_at <= v_now);
  v_state := CASE WHEN run.ends_at IS NULL THEN CASE WHEN former THEN 'EXPIRED' ELSE 'NONE' END
                  WHEN nxt.starts_at IS NULL AND run.ends_at - v_now <= make_interval(secs => notice::bigint * 86400) THEN 'EXPIRING_SOON'
                  ELSE 'ACTIVE' END;
  SELECT * INTO win FROM core.membership_window(actor, v_now, period,
                                                core.membership_setting_at(cfg, 'membership_renewal_window_days'));
  RETURN jsonb_build_object(
    'state', v_state,
    'active', run.ends_at IS NOT NULL,
    'current', CASE WHEN run.ends_at IS NOT NULL THEN jsonb_build_object(
                 'startsAt', run.starts_at, 'endsAt', run.ends_at,
                 'daysLeft', GREATEST(0, ceil(extract(epoch FROM run.ends_at - v_now) / 86400))::int) END,
    'next', CASE WHEN nxt.starts_at IS NOT NULL THEN jsonb_build_object('startsAt', nxt.starts_at, 'endsAt', nxt.ends_at) END,
    'canBuy', win.allowed,
    'renewal', COALESCE(win.renewal, false),
    'opensAt', win.opens_at,
    'pricePaise', core.membership_price_at(cfg)::text,
    'periodDays', period,
    'notices', COALESCE((SELECT jsonb_agg(jsonb_build_object('kind', n.kind, 'at', n.created_at) ORDER BY n.created_at DESC, n.id DESC)
                           FROM (SELECT * FROM core.membership_notice mn
                                  WHERE mn.user_id = actor AND mn.kind IN ('EXPIRING', 'EXPIRED')
                                    AND mn.created_at > v_now - interval '60 days'
                                  ORDER BY mn.created_at DESC, mn.id DESC LIMIT 5) n), '[]'::jsonb),
    'serverNow', v_now);
END $$;

-- The public plan: what Delulu Plus costs and gives. No person, no status.
CREATE FUNCTION core.membership_plan() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT jsonb_build_object(
    'pricePaise', core.membership_price_at(c.id)::text,
    'periodDays', core.membership_setting_at(c.id, 'membership_period_days'),
    'renewalWindowDays', core.membership_setting_at(c.id, 'membership_renewal_window_days'),
    'standardFeePaise', core.delivery_fee_paise(c.id, 'STANDARD', false)::text,
    'expressFeePaise', core.delivery_fee_paise(c.id, 'EXPRESS', false)::text,
    'zapFeePaise', core.delivery_fee_paise(c.id, 'ZAP', false)::text,
    'zapMemberFeePaise', core.delivery_fee_paise(c.id, 'ZAP', true)::text)
    FROM (SELECT core.current_config_id() AS id) c
$$;

-- ---------------------------------------------------------------- expiry notices (app_jobs)
-- Idempotent: each (membership, kind) is written once. EXPIRING: a running period with no renewal waiting whose end is
-- within the notice window. EXPIRED: a period that ended with no renewal after it (an outbox row and the database-only
-- membership_expired event). RENEWED: a period that ended with a renewal following it (bookkeeping, no event).
CREATE FUNCTION core.membership_expiry_step(p_limit int DEFAULT 200) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET lock_timeout = '2s' AS $$
DECLARE
  v_limit    int := LEAST(GREATEST(COALESCE(p_limit, 200), 1), 1000);
  v_now      timestamptz := clock_timestamp();
  v_notice   int := core.membership_setting('membership_notice_days');
  r          record;
  v_expiring int := 0;
  v_expired  int := 0;
  v_renewed  int := 0;
BEGIN
  FOR r IN
    SELECT m.id, m.user_id, m.ends_at,
           EXISTS (SELECT 1 FROM core.membership o WHERE o.user_id = m.user_id AND o.starts_at >= m.ends_at) AS renewed
      FROM core.membership m
     WHERE m.ends_at <= v_now
       AND NOT EXISTS (SELECT 1 FROM core.membership_notice n WHERE n.membership_id = m.id AND n.kind IN ('EXPIRED', 'RENEWED'))
     ORDER BY m.ends_at, m.id LIMIT v_limit
  LOOP
    IF r.renewed THEN
      INSERT INTO core.membership_notice (id, membership_id, user_id, kind) VALUES (core.uuid_v7(), r.id, r.user_id, 'RENEWED')
        ON CONFLICT DO NOTHING;
      v_renewed := v_renewed + 1;
    ELSE
      INSERT INTO core.membership_notice (id, membership_id, user_id, kind) VALUES (core.uuid_v7(), r.id, r.user_id, 'EXPIRED')
        ON CONFLICT DO NOTHING;
      -- ids only (invariant 8); the relay turns it into the in-app and email notice
      INSERT INTO audit.outbox (event_id, type, aggregate_id, payload, payload_version)
      VALUES (core.uuid_v7(), 'membership_expired', r.id,
              jsonb_build_object('membershipId', r.id, 'userId', r.user_id, 'endedAt', r.ends_at), 1);
      BEGIN
        -- no user id, no visitor, no props; a database-only server event (analytics.record_event refuses it)
        INSERT INTO analytics.event (occurred_at, day, name, surface, visitor_key, signed_in, country, region, city,
                                     device_class, props)
        VALUES (date_trunc('hour', v_now AT TIME ZONE 'UTC') AT TIME ZONE 'UTC', (v_now AT TIME ZONE 'UTC')::date,
                'membership_expired', 'account', NULL, true, 'ZZ', NULL, NULL, 'unknown', '{}'::jsonb);
      EXCEPTION WHEN OTHERS THEN
        NULL;   -- analytics never blocks the step
      END;
      v_expired := v_expired + 1;
    END IF;
  END LOOP;
  FOR r IN
    SELECT m.id, m.user_id, m.ends_at FROM core.membership m
     WHERE m.starts_at <= v_now AND m.ends_at > v_now AND m.ends_at <= v_now + make_interval(secs => v_notice::bigint * 86400)
       AND NOT EXISTS (SELECT 1 FROM core.membership o WHERE o.user_id = m.user_id AND o.starts_at >= m.ends_at)
       AND NOT EXISTS (SELECT 1 FROM core.membership_notice n WHERE n.membership_id = m.id AND n.kind = 'EXPIRING')
     ORDER BY m.ends_at, m.id LIMIT v_limit
  LOOP
    INSERT INTO core.membership_notice (id, membership_id, user_id, kind) VALUES (core.uuid_v7(), r.id, r.user_id, 'EXPIRING')
      ON CONFLICT DO NOTHING;
    INSERT INTO audit.outbox (event_id, type, aggregate_id, payload, payload_version)
    VALUES (core.uuid_v7(), 'membership_expiring', r.id,
            jsonb_build_object('membershipId', r.id, 'userId', r.user_id, 'endsAt', r.ends_at), 1);
    v_expiring := v_expiring + 1;
  END LOOP;
  RETURN jsonb_build_object('expiring', v_expiring, 'expired', v_expired, 'renewed', v_renewed);
END $$;

-- ---------------------------------------------------------------- analytics allow-lists (0103)
CREATE OR REPLACE FUNCTION analytics.event_names() RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT ARRAY['page_view', 'search', 'product_view', 'cart_add', 'checkout_start',
               'purchase', 'sign_up', 'creator_unlock', 'shop_registered', 'listing_published',
               'review_submitted', 'review_hidden', 'console_config_changed',
               'payment_method_selected', 'payment_challenge_issued', 'payment_challenge_passed',
               'payment_challenge_failed',
               'membership_purchased', 'membership_expired', 'coupon_applied', 'coupon_rejected', 'coupon_redeemed']
$$;

CREATE OR REPLACE FUNCTION analytics.server_event_names() RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT ARRAY['purchase', 'sign_up', 'creator_unlock', 'shop_registered', 'listing_published',
               'review_submitted', 'review_hidden', 'console_config_changed',
               'payment_method_selected', 'payment_challenge_issued', 'payment_challenge_passed',
               'payment_challenge_failed',
               'membership_purchased', 'membership_expired', 'coupon_applied', 'coupon_rejected', 'coupon_redeemed']
$$;

-- props_valid as of 0103, plus the one `scope` prop of the three coupon events (MERCHANT or PLATFORM; never a code)
CREATE OR REPLACE FUNCTION analytics.props_valid(p_name text, p_props jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT p_props IS NOT NULL AND jsonb_typeof(p_props) = 'object' AND octet_length(p_props::text) <= 256
     AND NOT EXISTS (
       SELECT 1 FROM jsonb_each(p_props) e
        WHERE e.key <> ALL (CASE p_name
                WHEN 'search'            THEN ARRAY['result_count_bucket', 'query_length_bucket']
                WHEN 'product_view'      THEN ARRAY['product_id', 'category', 'company_id']
                WHEN 'cart_add'          THEN ARRAY['product_id', 'category', 'company_id']
                WHEN 'listing_published' THEN ARRAY['category']
                WHEN 'checkout_start'    THEN ARRAY['item_count', 'amount_bucket']
                WHEN 'purchase'          THEN ARRAY['amount_bucket']
                WHEN 'payment_method_selected'  THEN ARRAY['method']
                WHEN 'payment_challenge_issued' THEN ARRAY['method']
                WHEN 'payment_challenge_passed' THEN ARRAY['method']
                WHEN 'payment_challenge_failed' THEN ARRAY['method']
                WHEN 'coupon_applied'    THEN ARRAY['scope']
                WHEN 'coupon_rejected'   THEN ARRAY['scope']
                WHEN 'coupon_redeemed'   THEN ARRAY['scope']
                ELSE ARRAY[]::text[] END)
           OR NOT CASE e.key
                WHEN 'product_id' THEN jsonb_typeof(e.value) = 'string'
                  AND (e.value #>> '{}') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                WHEN 'company_id' THEN jsonb_typeof(e.value) = 'string'
                  AND (e.value #>> '{}') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                WHEN 'category' THEN jsonb_typeof(e.value) = 'string' AND (e.value #>> '{}') ~ '^[a-z0-9-]{1,40}$'
                WHEN 'result_count_bucket' THEN jsonb_typeof(e.value) = 'string'
                  AND (e.value #>> '{}') IN ('0', '1-5', '6-20', '21+')
                WHEN 'query_length_bucket' THEN jsonb_typeof(e.value) = 'string'
                  AND (e.value #>> '{}') IN ('0', '1-3', '4-10', '11-30', '31+')
                WHEN 'amount_bucket' THEN jsonb_typeof(e.value) = 'string'
                  AND (e.value #>> '{}') IN ('lt_1k', '1k_10k', '10k_1l', '1l_10l', '10l_1cr', '1cr_plus')
                WHEN 'method' THEN jsonb_typeof(e.value) = 'string'
                  AND (e.value #>> '{}') IN ('CARD', 'DELULUPAY_ID', 'NET_BANKING', 'BALANCE')
                WHEN 'scope' THEN jsonb_typeof(e.value) = 'string' AND (e.value #>> '{}') IN ('MERCHANT', 'PLATFORM')
                WHEN 'item_count' THEN jsonb_typeof(e.value) = 'number'
                  AND (e.value #>> '{}') ~ '^[0-9]{1,3}$' AND (e.value #>> '{}')::int BETWEEN 1 AND 100
                ELSE false END)
$$;

-- record_event as of 0090, refusing membership_expired from any caller too (only the expiry step writes it)
CREATE OR REPLACE FUNCTION analytics.record_event(p_name text, p_surface text, p_visitor_key bytea, p_place_key bytea,
                                       p_country text, p_region text, p_city text, p_device_class text,
                                       p_props jsonb)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET lock_timeout = '2s' AS $$
DECLARE
  v_actor   uuid := core.actor_id();
  v_server  boolean := p_name = ANY (analytics.server_event_names());
  v_now     timestamptz;
  v_props   jsonb := COALESCE(p_props, '{}'::jsonb);
  v_product record;
BEGIN
  IF p_name IS NULL OR p_name <> ALL (analytics.event_names())
     OR p_name IN ('listing_published', 'console_config_changed', 'membership_expired') THEN
    PERFORM core.fail('VALIDATION_FAILED', 'unknown event name');
  END IF;
  IF v_server AND v_actor IS NULL THEN
    PERFORM core.fail('VALIDATION_FAILED', 'a server event needs a signed-in actor');
  END IF;
  IF p_surface IS NULL OR p_surface NOT IN ('shop', 'account', 'checkout', 'studio', 'console') THEN
    PERFORM core.fail('VALIDATION_FAILED', 'unknown surface');
  END IF;
  IF v_server AND (p_visitor_key IS NOT NULL OR p_place_key IS NOT NULL) THEN
    PERFORM core.fail('VALIDATION_FAILED', 'a server event carries no visitor or place key');
  END IF;
  IF NOT v_server AND (p_visitor_key IS NULL OR octet_length(p_visitor_key) <> 16
                       OR p_place_key IS NULL OR octet_length(p_place_key) <> 8) THEN
    PERFORM core.fail('VALIDATION_FAILED', 'the visitor key is 16 bytes and the place key 8');
  END IF;
  IF p_country IS NULL OR p_country !~ '^[A-Z]{2}$'
     OR (p_region IS NOT NULL AND NOT analytics.region_ok(p_region))
     OR (p_city IS NOT NULL AND NOT analytics.city_ok(p_city))
     OR (p_country = 'ZZ' AND (p_region IS NOT NULL OR p_city IS NOT NULL)) THEN
    PERFORM core.fail('VALIDATION_FAILED', 'the place is not valid');
  END IF;
  IF p_device_class IS NULL OR p_device_class NOT IN ('mobile', 'tablet', 'desktop', 'unknown') THEN
    PERFORM core.fail('VALIDATION_FAILED', 'unknown device class');
  END IF;
  IF NOT analytics.props_valid(p_name, v_props) THEN
    PERFORM core.fail('VALIDATION_FAILED', 'the props are not allowed for this event');
  END IF;
  IF v_props ? 'category' AND analytics.known_category(v_props ->> 'category') IS NULL
     AND p_name NOT IN ('product_view', 'cart_add') THEN
    PERFORM core.fail('VALIDATION_FAILED', 'the category is not a catalog category');
  END IF;

  -- research opt-out (R15.2) and test accounts (R16.8): nothing is recorded
  IF v_actor IS NOT NULL AND EXISTS (SELECT 1 FROM core.user_profile up
                                      WHERE up.id = v_actor AND (up.research_opt_out OR up.is_test_account)) THEN
    RETURN false;
  END IF;

  IF p_name IN ('product_view', 'cart_add') THEN
    -- the product's category and company come from the catalog, never from the caller
    IF NOT v_props ? 'product_id' THEN
      PERFORM core.fail('VALIDATION_FAILED', 'this event names a product');
    END IF;
    SELECT p.id, p.category, p.company_id INTO v_product
      FROM core.product p WHERE p.id = (v_props ->> 'product_id')::uuid AND p.status = 'PUBLISHED';
    IF NOT FOUND THEN
      RETURN false;
    END IF;
    v_props := jsonb_strip_nulls(jsonb_build_object('product_id', v_product.id, 'company_id', v_product.company_id,
                                                    'category', analytics.known_category(v_product.category)));
  ELSIF p_name = 'shop_registered' THEN
    IF NOT EXISTS (SELECT 1 FROM core.company c WHERE c.owner_user_id = v_actor) THEN
      PERFORM core.fail('VALIDATION_FAILED', 'the actor has no company');
    END IF;
  END IF;

  v_now := CASE WHEN v_server THEN date_trunc('hour', clock_timestamp() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
                ELSE date_trunc('minute', clock_timestamp()) END;
  INSERT INTO analytics.event (occurred_at, day, name, surface, visitor_key, place_key, signed_in, country, region,
                               city, device_class, props)
  VALUES (v_now, (v_now AT TIME ZONE 'UTC')::date, p_name, p_surface, p_visitor_key, p_place_key, v_actor IS NOT NULL,
          p_country, p_region, p_city, p_device_class, v_props);
  RETURN true;
END $$;

-- ---------------------------------------------------------------- privileges
REVOKE ALL ON FUNCTION
  core.membership_setting_defaults(), core.membership_setting_at(int, text), core.membership_setting(text),
  core.membership_price_at(int), core.membership_rules(), core.guard_membership(),
  core.membership_window(uuid, timestamptz, int, int), core.assert_membership(),
  core.membership_quote(), core.membership_write(uuid, uuid, uuid), core.commit_membership(uuid, uuid, text, bytea),
  core.my_membership(), core.membership_plan(), core.membership_expiry_step(int)
  FROM PUBLIC, anon, authenticated, app_web, app_pay, app_jobs, npc_worker, research_ro;
-- the money path: the checkout role only
GRANT EXECUTE ON FUNCTION core.membership_quote(), core.commit_membership(uuid, uuid, text, bytea) TO app_pay;
-- reads: the player's own status (private) and the public plan
GRANT EXECUTE ON FUNCTION core.my_membership(), core.membership_plan() TO app_web, app_pay;
-- the one function the jobs role gains
GRANT EXECUTE ON FUNCTION core.membership_expiry_step(int) TO app_jobs;
