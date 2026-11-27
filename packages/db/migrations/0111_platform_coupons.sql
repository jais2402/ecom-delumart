-- Platform-funded coupons and campaigns (PRD R6.1, R6.4, R6.6, R7 Promotions, R9, R10; US-42; docs/decisions.md #18 and #19).
--
--  * A platform coupon is the ONE code of a checkout (R6.1: "One code per checkout in this release; no stacking"): the
--    buyer may apply a merchant code or a platform code, never both. The discount is posted from MINT inside the same
--    PURCHASE journal, so the seller still receives proceeds on the full price: buyer -(L - D + delivery), MINT -D,
--    seller +(L - fee), SINK +(fee + delivery). The fee stays on the price after SELLER discounts, unaffected by D.
--    Every journal still sums to zero.
--  * The journal structure check (core... ledger.assert_journal_rules, 0016/0034) is changed minimally and explicitly:
--    a PURCHASE journal may debit MINT exactly once, and only for exactly the platform discount of its order group,
--    backed by a coupon_redemption of a PLATFORM coupon of that amount. A MINT posting anywhere else (any other event
--    type, a MINT credit, an unbacked or larger debit) is still refused. core.assert_order_group (0016) gains the
--    matching rules: a platform discount follows the coupon's own terms line by line (percent or flat, split by the
--    same rule the pricing function uses), needs a redemption of an ACTIVE campaign inside its window, and a seller
--    discount and a platform discount never mix (one code).
--  * The campaign budget is decremented atomically: pay locks the coupon and then its campaign (LLD §4 #2), refuses
--    with COUPON_INVALID (nothing debited) when the discount exceeds what is left, and adds the discount to
--    spent_paise in the same transaction; spent_paise <= budget_paise is a CHECK and spent equals the sum of the
--    campaign's redemptions (constraint trigger), so parallel redemptions can never overspend.
--  * Per user: one redemption of a coupon (the coupon_redemption primary key), so one per campaign (a campaign has
--    exactly one coupon). Invalid, expired, paused and exhausted codes return COUPON_INVALID, and failed lookups are
--    limited to 10 an hour per account (0018, unchanged).
--  * Campaigns are created, paused and ended only by the Super Admin through the 24-hour delayed, cancellable queue
--    (R16.6; kinds promo_campaign.create, promo_campaign.pause, promo_campaign.end; each validated when proposed and
--    again when run). No role writes core.promo_campaign or a PLATFORM coupon directly. Budget caps and windows come
--    from the proposal and the limits from configuration (core.promo_setting, core.promo_budget_max_at).
--  * Brand-qualifying revenue counts what the buyer paid for the item (list - seller discount - platform discount,
--    0060), so a platform coupon adds nothing to it (R6.6). Seller gross, discount given and fees are unchanged.
--  * core.reconciliation_identity() is the supply identity of §7.4 with its new terms (platform mint, delivery fees,
--    membership) as a reusable function; packages/core/src/ledger holds the same arithmetic.

-- ---------------------------------------------------------------- settings (invariant 10)
CREATE FUNCTION core.promo_setting_defaults() RETURNS TABLE (key text, dflt int, lo int, hi int)
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT d.key, d.dflt, d.lo, d.hi
    FROM (VALUES ('promo_active_max', 10, 1, 50),
                 ('promo_window_max_days', 90, 1, 365),
                 ('promo_page_size', 50, 1, 100)) AS d(key, dflt, lo, hi)
$$;

CREATE FUNCTION core.promo_setting(p_key text) RETURNS int
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT GREATEST(d.lo, LEAST(core.config_int(core.current_config_id(), ARRAY[d.key], d.dflt), d.hi))::int
    FROM core.promo_setting_defaults() d
   WHERE d.key = p_key
$$;

-- The largest campaign budget (default ₹100 crore, the size of one starting grant; clamped to ₹100 .. ₹10,000 crore).
CREATE FUNCTION core.promo_budget_max_at(p_cfg int) RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT GREATEST(10000::bigint, LEAST(core.config_paise(p_cfg, ARRAY['promo_budget_max_paise'], 100000000000::bigint),
                                       10000000000000::bigint))
$$;

-- The defaults as PROMO_RULES (packages/core/src/promotions) names them; for a drift test.
CREATE FUNCTION core.promo_rules() RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT jsonb_build_object(
    'activeMax', (SELECT d.dflt FROM core.promo_setting_defaults() d WHERE d.key = 'promo_active_max'),
    'windowMaxDays', (SELECT d.dflt FROM core.promo_setting_defaults() d WHERE d.key = 'promo_window_max_days'),
    'pageSize', (SELECT d.dflt FROM core.promo_setting_defaults() d WHERE d.key = 'promo_page_size'),
    'budgetMinPaise', '10000', 'budgetMaxPaise', '100000000000',
    'nameMin', 3, 'nameMax', 60, 'minSpendMaxPaise', '100000000000')
$$;

-- ---------------------------------------------------------------- the campaign record
ALTER TABLE core.promo_campaign
  ADD COLUMN starts_at   timestamptz,
  ADD COLUMN ends_at     timestamptz,
  ADD COLUMN created_by  uuid,
  ADD COLUMN action_id   uuid UNIQUE REFERENCES audit.pending_action (id),
  ADD COLUMN created_at  timestamptz NOT NULL DEFAULT clock_timestamp();
-- (nullable columns, because a row planted by a raw writer in tests carries none; every row the queue writes has them)

-- Who writes what: the owner-run functions of this migration (and pay, for spent_paise) only. The web role no longer
-- reads budgets at all (0012 let it read ACTIVE campaigns; nothing in the application does).
DROP POLICY web_active ON core.promo_campaign;
REVOKE ALL ON core.promo_campaign FROM app_web;
CREATE POLICY owner_only ON core.promo_campaign USING (false) WITH CHECK (false);   -- no application role sees a row

CREATE FUNCTION core.guard_promo_campaign() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF TG_OP IN ('DELETE', 'TRUNCATE') THEN
    RAISE EXCEPTION 'campaigns are never deleted (records of money)' USING ERRCODE = 'restrict_violation';
  END IF;
  IF (NEW.id, NEW.name, NEW.budget_paise, NEW.starts_at, NEW.ends_at, NEW.created_by, NEW.action_id, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.name, OLD.budget_paise, OLD.starts_at, OLD.ends_at, OLD.created_by, OLD.action_id, OLD.created_at) THEN
    RAISE EXCEPTION 'campaign %: its name, budget and window never change', OLD.id USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.spent_paise < OLD.spent_paise THEN
    RAISE EXCEPTION 'campaign %: spent never decreases (% -> %)', OLD.id, OLD.spent_paise, NEW.spent_paise
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status
     AND (OLD.status, NEW.status) NOT IN (('ACTIVE', 'PAUSED'), ('ACTIVE', 'ENDED'), ('PAUSED', 'ENDED')) THEN
    RAISE EXCEPTION 'campaign % may move only ACTIVE -> PAUSED or ENDED, PAUSED -> ENDED (not % -> %)',
      OLD.id, OLD.status, NEW.status USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard BEFORE UPDATE OR DELETE ON core.promo_campaign
  FOR EACH ROW EXECUTE FUNCTION core.guard_promo_campaign();
CREATE TRIGGER no_truncate BEFORE TRUNCATE ON core.promo_campaign
  FOR EACH STATEMENT EXECUTE FUNCTION core.guard_promo_campaign();

-- A PLATFORM coupon belongs to exactly one campaign, and a campaign has one coupon (one code per campaign).
CREATE UNIQUE INDEX coupon_one_per_campaign ON core.coupon (campaign_id) WHERE campaign_id IS NOT NULL;
CREATE FUNCTION core.guard_platform_coupon() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NEW.scope = 'PLATFORM' AND NOT EXISTS (SELECT 1 FROM core.promo_campaign pc WHERE pc.id = NEW.campaign_id) THEN
    RAISE EXCEPTION 'a platform coupon belongs to a campaign' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.scope = 'MERCHANT' AND NEW.campaign_id IS NOT NULL THEN
    RAISE EXCEPTION 'a merchant coupon belongs to no campaign' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER guard_scope AFTER INSERT ON core.coupon
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION core.guard_platform_coupon();

-- spent_paise is exactly the discounts redeemed against the campaign's coupon, checked at commit.
CREATE FUNCTION core.assert_campaign_spent() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  camp uuid;
  bad  text;
BEGIN
  PERFORM ledger.require_read_committed();
  IF TG_TABLE_NAME = 'promo_campaign' THEN
    camp := NEW.id;
  ELSE
    SELECT c.campaign_id INTO camp FROM core.coupon c WHERE c.id = NEW.coupon_id AND c.scope = 'PLATFORM';
  END IF;
  IF camp IS NOT NULL THEN
    SELECT pc.id::text INTO bad FROM core.promo_campaign pc
     WHERE pc.id = camp
       AND pc.spent_paise <> COALESCE((SELECT SUM(r.discount_paise) FROM core.coupon_redemption r
                                         JOIN core.coupon c ON c.id = r.coupon_id
                                        WHERE c.campaign_id = pc.id AND c.scope = 'PLATFORM'), 0);
    IF bad IS NOT NULL THEN
      RAISE EXCEPTION 'campaign %: spent must equal the discounts redeemed against it', bad USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER campaign_spent AFTER INSERT OR UPDATE ON core.promo_campaign
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION core.assert_campaign_spent();
CREATE CONSTRAINT TRIGGER campaign_spent AFTER INSERT ON core.coupon_redemption
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION core.assert_campaign_spent();

-- What is left of a coupon's campaign budget (0 when it has none).
CREATE FUNCTION core.campaign_headroom(p_coupon uuid) RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT COALESCE((SELECT pc.budget_paise - pc.spent_paise FROM core.coupon c
                     JOIN core.promo_campaign pc ON pc.id = c.campaign_id WHERE c.id = p_coupon), 0)
$$;

-- ---------------------------------------------------------------- what stops a redemption (0018's, with the platform branch)
-- What stops the actor redeeming this coupon in a cart of these companies (owners: company id -> owner user id), as
-- [code, message]; NULL when usable. Expiry by the clock. A platform coupon needs its campaign ACTIVE, inside its
-- window and with budget left; it has no company, so the relationship rules do not apply. Every refusal that does not
-- name the buyer's own history says the same thing (COUPON_INVALID, "coupon is not valid"), so a code cannot be
-- probed for why it fails.
CREATE OR REPLACE FUNCTION core.coupon_problem(cp_id uuid, actor uuid, owners jsonb) RETURNS text[]
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  c  core.coupon;
  pc core.promo_campaign;
BEGIN
  SELECT * INTO c FROM core.coupon WHERE id = cp_id;
  IF NOT FOUND OR c.status <> 'ACTIVE' THEN
    RETURN ARRAY['COUPON_INVALID', 'coupon is not valid'];
  END IF;
  IF (c.starts_at IS NOT NULL AND c.starts_at > clock_timestamp()) OR (c.ends_at IS NOT NULL AND c.ends_at <= clock_timestamp()) THEN
    RETURN ARRAY['COUPON_INVALID', 'coupon is not valid'];
  END IF;
  IF c.max_redemptions IS NOT NULL AND c.redeemed >= c.max_redemptions THEN
    RETURN ARRAY['COUPON_INVALID', 'coupon is not valid'];
  END IF;
  IF c.scope = 'PLATFORM' THEN
    SELECT * INTO pc FROM core.promo_campaign WHERE id = c.campaign_id;
    IF NOT FOUND OR pc.status <> 'ACTIVE' OR pc.spent_paise >= pc.budget_paise
       OR (pc.starts_at IS NOT NULL AND pc.starts_at > clock_timestamp())
       OR (pc.ends_at IS NOT NULL AND pc.ends_at <= clock_timestamp()) THEN
      RETURN ARRAY['COUPON_INVALID', 'coupon is not valid'];
    END IF;
    IF EXISTS (SELECT 1 FROM core.coupon_redemption r WHERE r.coupon_id = c.id AND r.user_id = actor) THEN
      RETURN ARRAY['COUPON_NOT_APPLICABLE', 'coupon already redeemed by this buyer'];
    END IF;
    RETURN NULL;
  END IF;
  IF c.scope <> 'MERCHANT' THEN
    RETURN ARRAY['COUPON_INVALID', 'coupon is not valid'];
  END IF;
  IF NOT (owners ? c.company_id::text) THEN
    RETURN ARRAY['COUPON_NOT_APPLICABLE', 'coupon belongs to no seller in the cart'];
  END IF;
  IF owners ->> c.company_id::text = actor::text THEN
    RETURN ARRAY['COUPON_NOT_APPLICABLE', 'a company owner cannot redeem their own coupon'];
  END IF;
  IF EXISTS (SELECT 1 FROM core.coupon_redemption r WHERE r.coupon_id = c.id AND r.user_id = actor) THEN
    RETURN ARRAY['COUPON_NOT_APPLICABLE', 'coupon already redeemed by this buyer'];
  END IF;
  RETURN NULL;
END $$;

-- ---------------------------------------------------------------- the delayed queue: campaign kinds
CREATE OR REPLACE FUNCTION core.admin_action_kinds() RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT ARRAY['config.set', 'payment_method.set', 'promo_campaign.create', 'promo_campaign.pause', 'promo_campaign.end']
$$;

-- Canonical form of a campaign time: UTC, whole seconds.
CREATE FUNCTION core.promo_ts_text(p_value jsonb) RETURNS text
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_ts timestamptz;
BEGIN
  IF jsonb_typeof(p_value) <> 'string' OR (p_value #>> '{}') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2}(\.[0-9]+)?)?(Z|[+-][0-9]{2}:?[0-9]{2})$' THEN
    PERFORM core.fail('CONFIG_VALUE_INVALID', 'a campaign time is an ISO date and time with a zone');
  END IF;
  BEGIN
    v_ts := (p_value #>> '{}')::timestamptz;
  EXCEPTION WHEN OTHERS THEN
    PERFORM core.fail('CONFIG_VALUE_INVALID', 'a campaign time is an ISO date and time with a zone');
  END;
  RETURN to_char(date_trunc('second', v_ts) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"');
END $$;

-- Canonical payload of a campaign action, or the refusal (VALIDATION_FAILED, CONFIG_VALUE_INVALID). Exactly the keys
-- named: create {name, kind, value, minSpendPaise, budgetPaise, startsAt, endsAt, maxRedemptions, isPublic, code};
-- pause and end {campaignId}. Money and counts are decimal strings. Stateless: no table is read but the configuration.
CREATE FUNCTION core.promo_campaign_validate(p_kind text, p_payload jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_cfg    int := core.current_config_id();
  v_name   text;
  v_kind   text;
  v_value  bigint;
  v_budget bigint;
  v_min    bigint;
  v_from   text;
  v_to     text;
  v_max    bigint;
  v_public boolean;
  v_code   text;
  v_pmin   bigint := core.config_int(v_cfg, ARRAY['coupon_percent_min'], 1);
  v_pmax   bigint := core.config_int(v_cfg, ARRAY['coupon_percent_max'], 90);
BEGIN
  IF p_kind IN ('promo_campaign.pause', 'promo_campaign.end') THEN
    IF p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object'
       OR EXISTS (SELECT 1 FROM jsonb_object_keys(p_payload) k WHERE k NOT IN ('campaignId', 'key'))
       OR NOT (p_payload ? 'campaignId') OR jsonb_typeof(p_payload -> 'campaignId') <> 'string'
       OR NOT core.is_uuid(p_payload ->> 'campaignId') THEN
      PERFORM core.fail('VALIDATION_FAILED', 'name the campaign');
    END IF;
    RETURN jsonb_build_object('key', 'promo_campaign.' || lower(p_payload ->> 'campaignId'),
                              'campaignId', lower(p_payload ->> 'campaignId'));
  END IF;
  IF p_kind <> 'promo_campaign.create' THEN
    PERFORM core.fail('ADMIN_ACTION_UNKNOWN', 'that kind of action is not allowed');
  END IF;
  IF p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object'
     OR EXISTS (SELECT 1 FROM jsonb_object_keys(p_payload) k
                 WHERE k NOT IN ('key', 'name', 'kind', 'value', 'minSpendPaise', 'budgetPaise', 'startsAt', 'endsAt',
                                 'maxRedemptions', 'isPublic', 'code'))
     OR EXISTS (SELECT 1 FROM unnest(ARRAY['name', 'kind', 'value', 'budgetPaise', 'startsAt', 'endsAt', 'isPublic']) k
                 WHERE NOT (p_payload ? k)) THEN
    PERFORM core.fail('VALIDATION_FAILED', 'a campaign names its name, kind, value, budget, window and visibility');
  END IF;
  IF jsonb_typeof(p_payload -> 'name') <> 'string' THEN
    PERFORM core.fail('VALIDATION_FAILED', 'a campaign name is text');
  END IF;
  v_name := btrim(p_payload ->> 'name');
  IF v_name !~ '^[A-Za-z0-9][A-Za-z0-9 ''&.,()-]{2,59}$' THEN
    PERFORM core.fail('VALIDATION_FAILED', 'a campaign name is 3 to 60 letters, digits, spaces and . , & ( ) - '' characters');
  END IF;
  IF jsonb_typeof(p_payload -> 'kind') <> 'string' OR (p_payload ->> 'kind') NOT IN ('PERCENT', 'FLAT') THEN
    PERFORM core.fail('VALIDATION_FAILED', 'a campaign is PERCENT or FLAT');
  END IF;
  v_kind := p_payload ->> 'kind';
  IF jsonb_typeof(p_payload -> 'value') <> 'string' OR (p_payload ->> 'value') !~ '^[1-9][0-9]{0,17}$' THEN
    PERFORM core.fail('CONFIG_VALUE_INVALID', 'the value is a whole number above zero, written as a string');
  END IF;
  v_value := (p_payload ->> 'value')::bigint;
  IF v_kind = 'PERCENT' AND v_value NOT BETWEEN v_pmin AND v_pmax THEN
    PERFORM core.fail('CONFIG_VALUE_INVALID', format('a percent is a whole number from %s to %s', v_pmin, v_pmax));
  END IF;
  IF jsonb_typeof(p_payload -> 'budgetPaise') <> 'string' OR (p_payload ->> 'budgetPaise') !~ '^[1-9][0-9]{0,17}$' THEN
    PERFORM core.fail('CONFIG_VALUE_INVALID', 'the budget is whole paise written as a string');
  END IF;
  v_budget := (p_payload ->> 'budgetPaise')::bigint;
  IF v_budget < 10000 OR v_budget > core.promo_budget_max_at(v_cfg) THEN
    PERFORM core.fail('CONFIG_VALUE_INVALID', format('the budget is from 10000 to %s paise', core.promo_budget_max_at(v_cfg)));
  END IF;
  IF v_kind = 'FLAT' AND v_value > v_budget THEN
    PERFORM core.fail('CONFIG_VALUE_INVALID', 'a flat discount cannot be larger than the budget');
  END IF;
  IF NOT (p_payload ? 'minSpendPaise') OR jsonb_typeof(p_payload -> 'minSpendPaise') = 'null' THEN
    v_min := 0;
  ELSIF jsonb_typeof(p_payload -> 'minSpendPaise') <> 'string' OR (p_payload ->> 'minSpendPaise') !~ '^(0|[1-9][0-9]{0,17})$'
        OR (p_payload ->> 'minSpendPaise')::bigint > 100000000000 THEN
    PERFORM core.fail('CONFIG_VALUE_INVALID', 'the minimum spend is whole paise up to ₹100 crore, written as a string');
  ELSE
    v_min := (p_payload ->> 'minSpendPaise')::bigint;
  END IF;
  v_from := core.promo_ts_text(p_payload -> 'startsAt');
  v_to := core.promo_ts_text(p_payload -> 'endsAt');
  IF v_to::timestamptz <= v_from::timestamptz THEN
    PERFORM core.fail('CONFIG_VALUE_INVALID', 'a campaign ends after it starts');
  END IF;
  IF v_to::timestamptz - v_from::timestamptz > make_interval(days => core.promo_setting('promo_window_max_days')) THEN
    PERFORM core.fail('CONFIG_VALUE_INVALID', format('a campaign runs for at most %s days', core.promo_setting('promo_window_max_days')));
  END IF;
  IF NOT (p_payload ? 'maxRedemptions') OR jsonb_typeof(p_payload -> 'maxRedemptions') = 'null' THEN
    v_max := NULL;
  ELSIF jsonb_typeof(p_payload -> 'maxRedemptions') <> 'string' OR (p_payload ->> 'maxRedemptions') !~ '^[1-9][0-9]{0,8}$' THEN
    PERFORM core.fail('CONFIG_VALUE_INVALID', 'the redemption cap is a whole number above zero, written as a string');
  ELSE
    v_max := (p_payload ->> 'maxRedemptions')::bigint;
  END IF;
  IF jsonb_typeof(p_payload -> 'isPublic') <> 'boolean' THEN
    PERFORM core.fail('VALIDATION_FAILED', 'a campaign is public or private');
  END IF;
  v_public := (p_payload ->> 'isPublic')::boolean;
  IF v_public THEN
    IF NOT (p_payload ? 'code') OR jsonb_typeof(p_payload -> 'code') <> 'string' THEN
      PERFORM core.fail('VALIDATION_FAILED', 'a public coupon code is 4–16 letters or digits');
    END IF;
    v_code := upper(btrim(p_payload ->> 'code'));
    IF v_code !~ '^[A-Z0-9]{4,16}$' THEN
      PERFORM core.fail('VALIDATION_FAILED', 'a public coupon code is 4–16 letters or digits');
    END IF;
  ELSIF (p_payload ? 'code') AND jsonb_typeof(p_payload -> 'code') <> 'null' THEN
    PERFORM core.fail('VALIDATION_FAILED', 'a private coupon''s code is generated, never chosen');
  END IF;
  RETURN jsonb_build_object(
    'key', 'promo_campaign.new:' || lower(v_name), 'name', v_name, 'kind', v_kind, 'value', v_value::text,
    'minSpendPaise', v_min::text, 'budgetPaise', v_budget::text, 'startsAt', v_from, 'endsAt', v_to,
    'maxRedemptions', CASE WHEN v_max IS NULL THEN NULL ELSE to_jsonb(v_max::text) END,
    'isPublic', v_public, 'code', CASE WHEN v_public THEN to_jsonb(v_code) END);
END $$;

-- validate (0100) with the campaign kinds
CREATE OR REPLACE FUNCTION core.admin_action_validate(p_kind text, p_payload jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_key   text;
  v_value text;
  v_reg   record;
BEGIN
  IF p_kind IS NULL OR p_kind <> ALL (core.admin_action_kinds()) THEN
    PERFORM core.fail('ADMIN_ACTION_UNKNOWN', 'that kind of action is not allowed');
  END IF;
  IF p_kind = 'payment_method.set' THEN
    RETURN core.payment_method_set_validate(p_payload);
  END IF;
  IF p_kind LIKE 'promo_campaign.%' THEN
    RETURN core.promo_campaign_validate(p_kind, p_payload);
  END IF;
  -- config.set: exactly {key, value}, both strings
  IF p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object'
     OR EXISTS (SELECT 1 FROM jsonb_object_keys(p_payload) k WHERE k NOT IN ('key', 'value'))
     OR NOT (p_payload ? 'key') OR NOT (p_payload ? 'value') THEN
    PERFORM core.fail('VALIDATION_FAILED', 'a configuration change names a key and a value');
  END IF;
  IF jsonb_typeof(p_payload -> 'key') <> 'string' THEN
    PERFORM core.fail('CONFIG_KEY_UNKNOWN', 'that setting cannot be changed here');
  END IF;
  v_key := p_payload ->> 'key';
  SELECT * INTO v_reg FROM core.config_key_registry() r WHERE r.key = v_key;
  IF NOT FOUND THEN
    PERFORM core.fail('CONFIG_KEY_UNKNOWN', 'that setting cannot be changed here');
  END IF;
  IF jsonb_typeof(p_payload -> 'value') <> 'string' THEN
    PERFORM core.fail('CONFIG_VALUE_INVALID', 'the value is a whole number written as a string');
  END IF;
  v_value := p_payload ->> 'value';
  IF v_value !~ '^(0|[1-9][0-9]{0,14})$' OR v_value::bigint < v_reg.min_value OR v_value::bigint > v_reg.max_value THEN
    PERFORM core.fail('CONFIG_VALUE_INVALID', format('the value must be a whole number from %s to %s', v_reg.min_value, v_reg.max_value));
  END IF;
  RETURN jsonb_build_object('key', v_key, 'value', v_value);
END $$;

-- The console's view of one action (0100) plus, for a campaign action, its terms and, once it ran, the campaign's id.
CREATE OR REPLACE FUNCTION core.admin_action_json(a audit.pending_action) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT jsonb_build_object(
    'id', a.id,
    'kind', a.action,
    'key', a.payload ->> 'key',
    'value', a.payload ->> 'value',
    'reason', a.reason,
    'state', a.state,
    'proposedAt', a.proposed_at,
    'notBefore', a.not_before,
    'secondsLeft', CASE WHEN a.state = 'QUEUED'
                        THEN GREATEST(0, ceil(extract(epoch FROM a.not_before - clock_timestamp())))::int END,
    'executedAt', a.executed_at,
    'cancelledAt', a.cancelled_at,
    'cancelReason', a.cancel_reason,
    'outcome', CASE WHEN a.outcome IS NULL THEN NULL
                    ELSE jsonb_strip_nulls(jsonb_build_object('code', a.outcome -> 'code', 'changed', a.outcome -> 'changed',
                                                              'configVersion', a.outcome -> 'configVersion',
                                                              'campaignId', a.outcome -> 'campaignId')) END,
    'canCancel', a.state = 'QUEUED')
    || CASE WHEN a.action IN ('payment_method.set', 'promo_campaign.create')
            THEN jsonb_build_object('details', a.payload - 'key')
            WHEN a.action IN ('promo_campaign.pause', 'promo_campaign.end')
            THEN jsonb_build_object('details', (a.payload - 'key') || jsonb_build_object(
                   'campaignName', (SELECT pc.name FROM core.promo_campaign pc WHERE pc.id = (a.payload ->> 'campaignId')::uuid)))
            ELSE '{}'::jsonb END
$$;

-- ---------------------------------------------------------------- propose (0105) with the campaign kinds
CREATE OR REPLACE FUNCTION core.admin_action_propose(p_kind text, p_payload jsonb, p_reason text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET lock_timeout = '2s' AS $$
DECLARE
  v_actor   uuid := core.admin_actor();
  v_reason  text;
  v_payload jsonb;
  v_reg     record;
  v_base    int;
  v_current bigint;
  v_id      uuid := core.uuid_v7();
  v_when    timestamptz;
  v_row     audit.pending_action;
  v_camp    core.promo_campaign;
BEGIN
  -- one writer of payment method configuration (or of campaigns) at a time, before anything is read (also taken by
  -- the executor)
  IF p_kind = 'payment_method.set' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('core.payment_method_config', 0));
  ELSIF p_kind LIKE 'promo_campaign.%' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('core.promo_campaigns', 0));
  END IF;
  PERFORM core.require_recent_sign_in();             -- owner-only action (R16.6)
  v_reason := core.admin_reason(p_reason);
  v_payload := core.admin_action_validate(p_kind, p_payload);
  -- one proposal at a time per Super Admin, so the cap and the duplicate check cannot be raced
  PERFORM core.lock_actor('audit.pending_action', v_actor);
  IF (SELECT count(*) FROM audit.pending_action a WHERE a.state = 'QUEUED') >= core.admin_action_setting('admin_action_open_max') THEN
    PERFORM core.fail('ADMIN_ACTION_LIMIT', 'too many changes are waiting; cancel or wait for one first');
  END IF;
  IF EXISTS (SELECT 1 FROM audit.pending_action a
              WHERE a.state = 'QUEUED' AND a.action = p_kind AND a.payload ->> 'key' = v_payload ->> 'key') THEN
    PERFORM core.fail('CONFLICT', 'a change to this setting is already waiting');
  END IF;
  v_when := clock_timestamp() + make_interval(secs => core.admin_action_setting('admin_action_delay_seconds'));
  IF p_kind = 'config.set' THEN
    SELECT * INTO v_reg FROM core.config_key_registry() r WHERE r.key = v_payload ->> 'key';
    v_base := core.admin_config_base_id();
    v_current := CASE v_reg.kind WHEN 'paise' THEN core.config_paise(v_base, v_reg.path, v_reg.default_value)
                                 ELSE core.config_int(v_base, v_reg.path, v_reg.default_value) END;
    IF v_current = (v_payload ->> 'value')::bigint THEN
      PERFORM core.fail('CONFLICT', 'that is already the value');
    END IF;
  ELSIF p_kind = 'payment_method.set' THEN
    IF core.payment_method_unchanged(v_payload) THEN
      PERFORM core.fail('CONFLICT', 'that is already the setting');
    END IF;
    IF NOT core.payment_end_state_usable(v_payload) THEN
      PERFORM core.fail('CONFIG_VALUE_INVALID', 'after this change at least one payment method must stay usable: enabled, switched on, outside a maintenance window and above the minimum limits');
    END IF;
  ELSIF p_kind = 'promo_campaign.create' THEN
    -- it must still be running when the 24 hours are over, or it would only ever be an expired campaign
    IF (v_payload ->> 'endsAt')::timestamptz <= v_when THEN
      PERFORM core.fail('CONFIG_VALUE_INVALID', 'a campaign must end after this change takes effect');
    END IF;
    IF (SELECT count(*) FROM core.promo_campaign pc WHERE pc.status IN ('ACTIVE', 'PAUSED') AND pc.ends_at > clock_timestamp())
       + (SELECT count(*) FROM audit.pending_action a WHERE a.state = 'QUEUED' AND a.action = 'promo_campaign.create')
       >= core.promo_setting('promo_active_max') THEN
      PERFORM core.fail('CONFLICT', 'too many campaigns are running or waiting; end one first');
    END IF;
    IF v_payload ->> 'code' IS NOT NULL AND (
         EXISTS (SELECT 1 FROM core.coupon c WHERE c.scope = 'PLATFORM' AND c.status IN ('ACTIVE', 'PAUSED') AND c.code_normalised = v_payload ->> 'code')
         OR EXISTS (SELECT 1 FROM audit.pending_action a WHERE a.state = 'QUEUED' AND a.action = 'promo_campaign.create'
                      AND a.payload ->> 'code' = v_payload ->> 'code')) THEN
      PERFORM core.fail('CONFLICT', 'a campaign already uses this code');
    END IF;
  ELSE   -- pause, end: the campaign must exist and be in a state the change applies to
    SELECT * INTO v_camp FROM core.promo_campaign pc WHERE pc.id = (v_payload ->> 'campaignId')::uuid;
    IF NOT FOUND THEN
      PERFORM core.fail('NOT_FOUND', 'no such campaign');
    END IF;
    IF (p_kind = 'promo_campaign.pause' AND v_camp.status <> 'ACTIVE')
       OR (p_kind = 'promo_campaign.end' AND v_camp.status NOT IN ('ACTIVE', 'PAUSED')) THEN
      PERFORM core.fail('CONFLICT', 'the campaign is not in a state this change applies to');
    END IF;
    IF EXISTS (SELECT 1 FROM audit.pending_action a WHERE a.state = 'QUEUED'
                 AND a.action IN ('promo_campaign.pause', 'promo_campaign.end') AND a.payload ->> 'campaignId' = v_payload ->> 'campaignId') THEN
      PERFORM core.fail('CONFLICT', 'a change to this campaign is already waiting');
    END IF;
  END IF;
  INSERT INTO audit.pending_action (id, action, payload, payload_hash, requested_by, not_before, reason)
  VALUES (v_id, p_kind, v_payload, sha256(convert_to(v_payload::text, 'UTF8')), v_actor, v_when, v_reason)
  RETURNING * INTO v_row;
  PERFORM core.admin_audit(v_actor, 'admin_action.propose', 'admin_action', v_id::text, v_reason,
                           jsonb_build_object('kind', p_kind, 'key', v_payload ->> 'key', 'value', v_payload ->> 'value',
                                              'notBefore', v_when)
                           || CASE WHEN p_kind = 'payment_method.set' THEN jsonb_build_object('proposed', v_payload - 'key') ELSE '{}'::jsonb END
                           || CASE WHEN p_kind = 'promo_campaign.create'
                                   THEN jsonb_build_object('proposed', v_payload - 'key' - 'code') ELSE '{}'::jsonb END);
  PERFORM core.admin_action_notify('admin_action_proposed', v_id, p_kind, v_payload ->> 'key', v_when);
  RETURN core.admin_action_json(v_row);
END $$;

-- ---------------------------------------------------------------- execute
-- Creates the campaign and its one coupon. Re-validates (the window may have passed, a code may have been taken since
-- the proposal): a refusal marks the action FAILED with its code and applies nothing.
CREATE FUNCTION core.admin_action_apply_promo_create(p_action uuid, p_payload jsonb, p_requested_by uuid, p_reason text)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET lock_timeout = '2s' AS $$
DECLARE
  v_camp  uuid := core.uuid_v7();
  v_cid   uuid := core.uuid_v7();
  v_code  text := p_payload ->> 'code';
  v_tries int := 0;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('core.promo_campaigns', 0));
  IF (p_payload ->> 'endsAt')::timestamptz <= clock_timestamp() THEN
    PERFORM core.fail('CONFIG_VALUE_INVALID', 'the campaign has already ended');
  END IF;
  IF (SELECT count(*) FROM core.promo_campaign pc WHERE pc.status IN ('ACTIVE', 'PAUSED') AND pc.ends_at > clock_timestamp())
     >= core.promo_setting('promo_active_max') THEN
    PERFORM core.fail('CONFLICT', 'too many campaigns are running');
  END IF;
  INSERT INTO core.promo_campaign (id, name, budget_paise, spent_paise, status, starts_at, ends_at, created_by, action_id)
  VALUES (v_camp, p_payload ->> 'name', (p_payload ->> 'budgetPaise')::bigint, 0, 'ACTIVE',
          (p_payload ->> 'startsAt')::timestamptz, (p_payload ->> 'endsAt')::timestamptz, p_requested_by, p_action);
  LOOP
    IF v_code IS NULL THEN
      v_code := core.generate_coupon_code();
    END IF;
    BEGIN
      INSERT INTO core.coupon (id, scope, company_id, campaign_id, code_normalised, code_generated, kind, value,
                               min_spend_paise, starts_at, ends_at, max_redemptions, is_public, status)
      VALUES (v_cid, 'PLATFORM', NULL, v_camp, v_code, (p_payload ->> 'code') IS NULL, p_payload ->> 'kind',
              (p_payload ->> 'value')::bigint, (p_payload ->> 'minSpendPaise')::bigint,
              (p_payload ->> 'startsAt')::timestamptz, (p_payload ->> 'endsAt')::timestamptz,
              (p_payload ->> 'maxRedemptions')::int, (p_payload ->> 'isPublic')::boolean, 'ACTIVE');
      EXIT;
    EXCEPTION WHEN unique_violation THEN
      v_tries := v_tries + 1;
      IF (p_payload ->> 'code') IS NOT NULL OR v_tries >= 5 THEN
        PERFORM core.fail('CONFLICT', 'a campaign already uses this code');
      END IF;
      v_code := NULL;
    END;
  END LOOP;
  BEGIN
    INSERT INTO analytics.event (occurred_at, day, name, surface, visitor_key, signed_in, country, region, city,
                                 device_class, props)
    VALUES (date_trunc('hour', clock_timestamp() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC',
            (clock_timestamp() AT TIME ZONE 'UTC')::date, 'console_config_changed', 'console', NULL, true, 'ZZ',
            NULL, NULL, 'unknown', '{}'::jsonb);
  EXCEPTION WHEN OTHERS THEN
    NULL;   -- analytics never blocks a change
  END;
  -- the audit row names the campaign and its terms, never the code
  PERFORM audit.append_chained(NULL, 'SYSTEM', 'admin_action.execute', 'admin_action', p_action::text, p_reason,
    jsonb_build_object('kind', 'promo_campaign.create', 'key', p_payload ->> 'key', 'campaignId', v_camp,
                       'applied', p_payload - 'key' - 'code', 'requestedBy', p_requested_by));
  RETURN jsonb_build_object('changed', true, 'campaignId', v_camp);
END $$;

-- Pauses or ends a campaign and its coupon. The coupon, then the campaign, are locked in the canonical order (LLD §4
-- #2), so a purchase in flight finishes on the terms it read and none starts after.
CREATE FUNCTION core.admin_action_apply_promo_status(p_action uuid, p_kind text, p_payload jsonb, p_requested_by uuid, p_reason text)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET lock_timeout = '2s' AS $$
DECLARE
  v_id     uuid := (p_payload ->> 'campaignId')::uuid;
  v_to     text := CASE p_kind WHEN 'promo_campaign.pause' THEN 'PAUSED' ELSE 'ENDED' END;
  v_camp   core.promo_campaign;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('core.promo_campaigns', 0));
  PERFORM 1 FROM core.coupon c WHERE c.campaign_id = v_id FOR NO KEY UPDATE;
  SELECT * INTO v_camp FROM core.promo_campaign pc WHERE pc.id = v_id FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    PERFORM core.fail('NOT_FOUND', 'no such campaign');
  END IF;
  IF (v_to = 'PAUSED' AND v_camp.status <> 'ACTIVE') OR (v_to = 'ENDED' AND v_camp.status NOT IN ('ACTIVE', 'PAUSED')) THEN
    PERFORM core.fail('CONFLICT', 'the campaign is not in a state this change applies to');
  END IF;
  UPDATE core.promo_campaign SET status = v_to WHERE id = v_id;
  UPDATE core.coupon SET status = v_to WHERE campaign_id = v_id;
  BEGIN
    INSERT INTO analytics.event (occurred_at, day, name, surface, visitor_key, signed_in, country, region, city,
                                 device_class, props)
    VALUES (date_trunc('hour', clock_timestamp() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC',
            (clock_timestamp() AT TIME ZONE 'UTC')::date, 'console_config_changed', 'console', NULL, true, 'ZZ',
            NULL, NULL, 'unknown', '{}'::jsonb);
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;
  PERFORM audit.append_chained(NULL, 'SYSTEM', 'admin_action.execute', 'admin_action', p_action::text, p_reason,
    jsonb_build_object('kind', p_kind, 'key', p_payload ->> 'key', 'campaignId', v_id, 'status', v_to,
                       'requestedBy', p_requested_by));
  RETURN jsonb_build_object('changed', true, 'campaignId', v_id);
END $$;

CREATE OR REPLACE FUNCTION core.admin_action_run(a audit.pending_action) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_payload jsonb;
BEGIN
  IF a.payload_hash IS DISTINCT FROM sha256(convert_to(a.payload::text, 'UTF8')) THEN
    PERFORM core.fail('PAYLOAD_TAMPERED', 'the stored request does not match its hash');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM core.user_profile up
                  WHERE up.id = a.requested_by AND up.role = 'SUPER_ADMIN' AND up.status = 'ACTIVE') THEN
    PERFORM core.fail('REQUESTER_NOT_ADMIN', 'the person who asked is no longer the Super Admin');
  END IF;
  v_payload := core.admin_action_validate(a.action, a.payload);
  IF a.action = 'config.set' THEN
    RETURN core.admin_action_apply_config_set(a.id, v_payload, a.requested_by, COALESCE(a.reason, ''));
  ELSIF a.action = 'payment_method.set' THEN
    RETURN core.admin_action_apply_payment_method_set(a.id, v_payload, a.requested_by, COALESCE(a.reason, ''));
  ELSIF a.action = 'promo_campaign.create' THEN
    RETURN core.admin_action_apply_promo_create(a.id, v_payload, a.requested_by, COALESCE(a.reason, ''));
  ELSIF a.action IN ('promo_campaign.pause', 'promo_campaign.end') THEN
    RETURN core.admin_action_apply_promo_status(a.id, a.action, v_payload, a.requested_by, COALESCE(a.reason, ''));
  END IF;
  PERFORM core.fail('ADMIN_ACTION_UNKNOWN', 'that kind of action is not allowed');
  RETURN NULL;
END $$;

-- ---------------------------------------------------------------- the console's read (Super Admin only)
-- Campaigns newest first with budget used and left, their terms and the code (the Super Admin hands it out), the
-- redemption count and any waiting change; and every waiting campaign action.
CREATE FUNCTION core.admin_promotions() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_actor uuid := core.admin_actor();
BEGIN
  RETURN jsonb_build_object(
    'serverNow', clock_timestamp(),
    'delaySeconds', core.admin_action_setting('admin_action_delay_seconds'),
    'activeMax', core.promo_setting('promo_active_max'),
    'budgetMaxPaise', core.promo_budget_max_at(core.current_config_id())::text,
    'windowMaxDays', core.promo_setting('promo_window_max_days'),
    'percentMin', core.config_int(core.current_config_id(), ARRAY['coupon_percent_min'], 1),
    'percentMax', core.config_int(core.current_config_id(), ARRAY['coupon_percent_max'], 90),
    'campaigns', COALESCE((SELECT jsonb_agg(x.j ORDER BY x.created_at DESC, x.id DESC) FROM (
        SELECT pc.id, pc.created_at,
               jsonb_build_object(
                 'id', pc.id, 'name', pc.name,
                 'status', CASE WHEN pc.status = 'ACTIVE' AND pc.ends_at IS NOT NULL AND pc.ends_at <= clock_timestamp() THEN 'EXPIRED'
                                ELSE pc.status END,
                 'kind', c.kind, 'value', c.value::text, 'minSpendPaise', c.min_spend_paise::text,
                 'budgetPaise', pc.budget_paise::text, 'spentPaise', pc.spent_paise::text,
                 'remainingPaise', (pc.budget_paise - pc.spent_paise)::text,
                 'startsAt', pc.starts_at, 'endsAt', pc.ends_at, 'maxRedemptions', c.max_redemptions,
                 'redeemed', c.redeemed, 'isPublic', c.is_public, 'code', c.code_normalised,
                 'createdAt', pc.created_at,
                 'pendingActionId', (SELECT a.id FROM audit.pending_action a
                                      WHERE a.state = 'QUEUED' AND a.action IN ('promo_campaign.pause', 'promo_campaign.end')
                                        AND a.payload ->> 'campaignId' = pc.id::text ORDER BY a.not_before LIMIT 1)) AS j
          FROM core.promo_campaign pc LEFT JOIN core.coupon c ON c.campaign_id = pc.id
         ORDER BY pc.created_at DESC, pc.id DESC
         LIMIT core.promo_setting('promo_page_size')) x), '[]'::jsonb),
    'pending', COALESCE((SELECT jsonb_agg(core.admin_action_json(a) ORDER BY a.not_before, a.id)
                           FROM audit.pending_action a
                          WHERE a.state = 'QUEUED' AND a.action LIKE 'promo_campaign.%'), '[]'::jsonb));
END $$;

-- ---------------------------------------------------------------- reconciliation (§7.4 identity, with its new terms)
-- Every figure in paise as a decimal string. Minted money by event type (starting and relief grants, compensations,
-- formation sponsorships, platform coupons) equals what is in wallets plus what went to SINK (marketplace fees,
-- delivery fees, seed proceeds, memberships, company registrations, retirements), and the platform terms agree with
-- each other (MINT in PURCHASE journals = the orders' platform discounts = the redemptions = the campaigns' spent).
-- ok is true only when every identity holds. A reusable read: the daily reconciliation job calls it (a separate task).
CREATE FUNCTION core.reconciliation_identity() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_mint    jsonb;
  v_sink    jsonb;
  m         bigint;
  s         bigint;
  w         bigint;
  v_fees    bigint;
  v_deliv   bigint;
  v_seed    bigint;
  v_pd_ord  bigint;
  v_pd_red  bigint;
  v_pd_camp bigint;
  v_purchase_sink bigint;
  v_purchase_mint bigint;
BEGIN
  SELECT COALESCE(jsonb_object_agg(x.event_type, x.amt::text), '{}'::jsonb) INTO v_mint
    FROM (SELECT j.event_type, -SUM(p.amount) AS amt FROM ledger.posting p
            JOIN ledger.journal j ON j.id = p.journal_id JOIN ledger.ledger_account a ON a.id = p.account_id
           WHERE a.type = 'MINT' GROUP BY j.event_type) x;
  SELECT COALESCE(jsonb_object_agg(x.event_type, x.amt::text), '{}'::jsonb) INTO v_sink
    FROM (SELECT j.event_type, SUM(p.amount) AS amt FROM ledger.posting p
            JOIN ledger.journal j ON j.id = p.journal_id JOIN ledger.ledger_account a ON a.id = p.account_id
           WHERE a.type = 'SINK' GROUP BY j.event_type) x;
  SELECT COALESCE(-SUM(p.amount), 0) INTO m FROM ledger.posting p JOIN ledger.ledger_account a ON a.id = p.account_id WHERE a.type = 'MINT';
  SELECT COALESCE(SUM(p.amount), 0) INTO s FROM ledger.posting p JOIN ledger.ledger_account a ON a.id = p.account_id WHERE a.type = 'SINK';
  SELECT COALESCE(SUM(wl.available_paise), 0) INTO w FROM ledger.wallet wl;
  SELECT COALESCE(SUM(so.fee_paise), 0), COALESCE(SUM(so.delivery_fee_buyer_paise + so.delivery_fee_seller_paise), 0),
         COALESCE(SUM(CASE WHEN so.company_id IS NULL THEN so.net_paise ELSE 0 END), 0),
         COALESCE(SUM(so.platform_discount_paise), 0)
    INTO v_fees, v_deliv, v_seed, v_pd_ord FROM core.seller_order so;
  SELECT COALESCE(SUM(r.discount_paise), 0) INTO v_pd_red FROM core.coupon_redemption r
    JOIN core.coupon c ON c.id = r.coupon_id WHERE c.scope = 'PLATFORM';
  SELECT COALESCE(SUM(pc.spent_paise), 0) INTO v_pd_camp FROM core.promo_campaign pc;
  v_purchase_sink := COALESCE((v_sink ->> 'PURCHASE')::bigint, 0);
  v_purchase_mint := COALESCE((v_mint ->> 'PURCHASE')::bigint, 0);
  RETURN jsonb_build_object(
    'mintedPaise', m::text, 'mintedByEvent', v_mint,
    'sunkPaise', s::text, 'sunkByEvent', v_sink,
    'walletsPaise', w::text,
    'marketplaceFeesPaise', v_fees::text, 'deliveryFeesPaise', v_deliv::text, 'seedProceedsPaise', v_seed::text,
    'platformMintPaise', v_purchase_mint::text,
    'platformDiscountOrdersPaise', v_pd_ord::text, 'platformDiscountRedemptionsPaise', v_pd_red::text,
    'campaignSpentPaise', v_pd_camp::text,
    -- every identity at once
    'conserved', m = w + s,
    'purchaseSinkExplained', v_purchase_sink = v_fees + v_deliv + v_seed,
    'platformMintExplained', v_purchase_mint = v_pd_ord AND v_pd_ord = v_pd_red AND v_pd_red = v_pd_camp,
    'ok', m = w + s AND v_purchase_sink = v_fees + v_deliv + v_seed
          AND v_purchase_mint = v_pd_ord AND v_pd_ord = v_pd_red AND v_pd_red = v_pd_camp);
END $$;

-- ---------------------------------------------------------------- pricing, re-derived (0018's core.price_cart with the platform branch)
-- Exactly what price() returns for the same inputs. A PLATFORM coupon ({scope: 'PLATFORM', kind, value, minSpendPaise}) discounts every
-- line (percent per line, flat split by core.flat_split) from MINT: buyer -(L - D + delivery), MINT -D, the seller's credit unchanged.
CREATE OR REPLACE FUNCTION core.price_cart(cfg int, member boolean, coupon jsonb, lines jsonb, speeds jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  n        int := COALESCE(jsonb_array_length(lines), 0);
  pid      text[];
  sel      text[];
  lst      bigint[];
  is_free  boolean[];
  sd       bigint[];
  pd       bigint[];
  dsc      bigint[];
  fee      bigint[];
  is_platform boolean := false;
  s_pd     bigint;
  mint     bigint := 0;
  fee_pct  bigint := core.config_int(cfg, ARRAY['fee_percent'], 5);
  pct_min  bigint := core.config_int(cfg, ARRAY['coupon_percent_min'], 1);
  pct_max  bigint := core.config_int(cfg, ARRAY['coupon_percent_max'], 90);
  elig     int[];
  split    bigint[];
  cvalue   bigint;
  min_spend bigint;
  sellers  text[];
  sid      text;
  sp       text;
  dfee     bigint;
  funded   boolean;
  s_list   bigint;
  s_sd     bigint;
  s_fee    bigint;
  s_db     bigint;
  s_ds     bigint;
  s_net    bigint;
  total    bigint := 0;
  sink     bigint := 0;
  out_lines   jsonb := '[]';
  out_sellers jsonb := '[]';
  credits     jsonb := '[]';
  postings    jsonb;
  i        int;
BEGIN
  IF n = 0 THEN
    PERFORM core.fail('VALIDATION_FAILED', 'a quote needs at least one line');
  END IF;
  SELECT array_agg(x ->> 'productId' ORDER BY o), array_agg(x ->> 'sellerId' ORDER BY o),
         array_agg((x ->> 'listPaise')::bigint ORDER BY o), array_agg((x ->> 'freeStdDelivery')::boolean ORDER BY o)
    INTO pid, sel, lst, is_free
    FROM jsonb_array_elements(lines) WITH ORDINALITY AS t(x, o);
  sd := array_fill(0::bigint, ARRAY[n]);
  pd := array_fill(0::bigint, ARRAY[n]);
  dsc := array_fill(0::bigint, ARRAY[n]);
  fee := array_fill(0::bigint, ARRAY[n]);

  -- 1. seller discount (merchant coupon, only on that company's lines), or the platform discount (a platform coupon,
  --    on every line, funded from MINT; one code per checkout, so never both), floor ₹100 per line
  IF coupon IS NOT NULL AND jsonb_typeof(coupon) = 'object' THEN
    is_platform := coupon ->> 'scope' = 'PLATFORM';
    cvalue := (coupon ->> 'value')::bigint;
    IF (coupon ->> 'kind' = 'PERCENT' AND (cvalue < pct_min OR cvalue > pct_max))
       OR (coupon ->> 'kind' = 'FLAT' AND cvalue <= 0) OR coupon ->> 'kind' NOT IN ('PERCENT', 'FLAT') THEN
      PERFORM core.fail('COUPON_INVALID', 'coupon value is outside the allowed range');
    END IF;
    IF NOT is_platform AND coupon ->> 'companyId' = 'SEED' THEN
      PERFORM core.fail('COUPON_NOT_APPLICABLE', 'merchant coupons cannot apply to seed stock');
    END IF;
    elig := ARRAY(SELECT k FROM generate_series(1, n) k WHERE is_platform OR sel[k] = coupon ->> 'companyId' ORDER BY k);
    IF cardinality(elig) = 0 THEN
      PERFORM core.fail('COUPON_NOT_APPLICABLE', 'coupon applies to no item in the cart');
    END IF;
    min_spend := COALESCE((coupon ->> 'minSpendPaise')::bigint, 0);
    IF min_spend > 0 AND (SELECT SUM(lst[k]) FROM unnest(elig) k) < min_spend THEN
      PERFORM core.fail('COUPON_NOT_APPLICABLE', 'minimum spend not met');
    END IF;
    IF coupon ->> 'kind' = 'PERCENT' THEN
      FOREACH i IN ARRAY elig LOOP
        dsc[i] := LEAST(lst[i] * cvalue / 100, GREATEST(lst[i] - 10000, 0));
      END LOOP;
    ELSE
      split := core.flat_split(cvalue, ARRAY(SELECT lst[k] FROM unnest(elig) WITH ORDINALITY AS e(k, o) ORDER BY o));
      FOR i IN 1 .. cardinality(elig) LOOP
        dsc[elig[i]] := split[i];
      END LOOP;
    END IF;
    -- the bases are the list prices: only one coupon applies, so no seller discount precedes a platform one
    IF is_platform THEN
      pd := dsc;
    ELSE
      sd := dsc;
    END IF;
  END IF;

  -- 3. fee per line (seed lines pay none)
  FOR i IN 1 .. n LOOP
    fee[i] := CASE WHEN sel[i] = 'SEED' THEN 0 ELSE (lst[i] - sd[i]) * fee_pct / 100 END;
    out_lines := out_lines || jsonb_build_array(jsonb_build_object(
      'productId', pid[i], 'sellerId', sel[i], 'listPaise', lst[i]::text, 'sellerDisc', sd[i]::text,
      'platformDisc', pd[i]::text, 'fee', fee[i]::text));
  END LOOP;

  -- 4. per seller order, in order of first appearance
  sellers := ARRAY(SELECT s FROM unnest(sel) WITH ORDINALITY AS x(s, o) GROUP BY s ORDER BY min(o));
  FOREACH sid IN ARRAY sellers LOOP
    sp := speeds ->> sid;
    IF sp IS NULL OR sp NOT IN ('STANDARD', 'EXPRESS', 'ZAP') THEN
      PERFORM core.fail('VALIDATION_FAILED', 'no delivery speed chosen for a seller');
    END IF;
    dfee := core.delivery_fee_paise(cfg, sp, member);
    SELECT bool_and(is_free[k]), SUM(lst[k]), SUM(sd[k]), SUM(fee[k]), SUM(pd[k])
      INTO funded, s_list, s_sd, s_fee, s_pd
      FROM generate_series(1, n) k WHERE sel[k] = sid;
    funded := sp = 'STANDARD' AND funded;
    s_ds := CASE WHEN funded THEN dfee ELSE 0 END;
    s_db := CASE WHEN funded THEN 0 ELSE dfee END;
    s_net := s_list - s_sd - s_fee - s_ds;
    IF s_net < 0 THEN
      PERFORM core.fail('DELIVERY_UNAVAILABLE', 'seller-funded delivery exceeds the seller''s proceeds');
    END IF;
    total := total + s_list - s_sd - s_pd + s_db;
    mint := mint + s_pd;
    sink := sink + s_fee + s_db + s_ds + CASE WHEN sid = 'SEED' THEN s_net ELSE 0 END;
    IF sid <> 'SEED' AND s_net > 0 THEN
      credits := credits || jsonb_build_array(jsonb_build_object('account', sid, 'amount', s_net::text));
    END IF;
    out_sellers := out_sellers || jsonb_build_array(jsonb_build_object(
      'sellerId', sid, 'speed', sp, 'list', s_list::text, 'sellerDisc', s_sd::text, 'platformDisc', s_pd::text,
      'fee', s_fee::text, 'deliveryBuyer', s_db::text, 'deliverySeller', s_ds::text, 'net', s_net::text));
  END LOOP;

  postings := jsonb_build_array(jsonb_build_object('account', 'BUYER', 'amount', (-total)::text));
  IF mint > 0 THEN
    postings := postings || jsonb_build_array(jsonb_build_object('account', 'MINT', 'amount', (-mint)::text));
  END IF;
  postings := postings || credits;
  IF sink > 0 THEN
    postings := postings || jsonb_build_array(jsonb_build_object('account', 'SINK', 'amount', sink::text));
  END IF;
  RETURN jsonb_build_object('lines', out_lines, 'sellers', out_sellers, 'postings', postings, 'total', total::text);
END $$;

-- ---------------------------------------------------------------- checkout: 0018's resolution (core.resolve_cart_base; 0040 wraps it) with platform codes
CREATE OR REPLACE FUNCTION core.resolve_cart_base(actor uuid, choices jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  cfg        int := core.current_config_id();
  max_lines  bigint;
  ids        uuid[];
  n          int;
  code       text;
  address_id uuid;
  speeds_in  jsonb;
  p          record;
  owners     jsonb := '{}';
  company_ids uuid[];
  cp_id      uuid;
  cp         core.coupon;
  problem    text[];
  lines      jsonb := '[]';
  sellers    text[];
  sid        text;
  sp         text;
  speeds     jsonb := '{}';
  offered    boolean;
  member     boolean;
  coupon_j   jsonb;
  r          record;
BEGIN
  IF cfg IS NULL THEN
    RETURN core.err('MAINTENANCE', 'no effective configuration version');
  END IF;
  IF jsonb_typeof(choices) IS DISTINCT FROM 'object' OR jsonb_typeof(choices -> 'productIds') IS DISTINCT FROM 'array' THEN
    RETURN core.err('VALIDATION_FAILED', 'productIds must be a list');
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(choices -> 'productIds') x
              WHERE jsonb_typeof(x) <> 'string' OR NOT core.is_uuid(x #>> '{}')) THEN
    RETURN core.err('VALIDATION_FAILED', 'productId must be a uuid');
  END IF;
  ids := ARRAY(SELECT (x #>> '{}')::uuid FROM jsonb_array_elements(choices -> 'productIds') WITH ORDINALITY AS t(x, o) ORDER BY o);
  n := cardinality(ids);
  IF (SELECT count(DISTINCT i) FROM unnest(ids) i) <> n THEN
    RETURN core.err('VALIDATION_FAILED', 'each product appears once (quantity one)');
  END IF;
  speeds_in := COALESCE(choices -> 'speedBySeller', '{}');
  IF jsonb_typeof(speeds_in) <> 'object' OR EXISTS (
       SELECT 1 FROM jsonb_each(speeds_in) e
        WHERE jsonb_typeof(e.value) <> 'string' OR e.value #>> '{}' NOT IN ('STANDARD', 'EXPRESS', 'ZAP')) THEN
    RETURN core.err('VALIDATION_FAILED', 'unknown delivery speed');
  END IF;
  IF jsonb_typeof(choices -> 'addressId') = 'string' AND core.is_uuid(choices ->> 'addressId') THEN
    address_id := (choices ->> 'addressId')::uuid;
  ELSIF COALESCE(jsonb_typeof(choices -> 'addressId'), 'null') <> 'null' THEN
    RETURN core.err('VALIDATION_FAILED', 'addressId must be a uuid');
  END IF;
  IF jsonb_typeof(choices -> 'couponCode') = 'string' THEN
    code := upper(btrim(choices ->> 'couponCode'));
    IF char_length(code) > 64 THEN
      RETURN core.err('VALIDATION_FAILED', 'coupon code is too long');
    END IF;
  ELSIF COALESCE(jsonb_typeof(choices -> 'couponCode'), 'null') <> 'null' THEN
    RETURN core.err('VALIDATION_FAILED', 'coupon code must be text');
  END IF;
  max_lines := core.config_int(cfg, ARRAY['cart_max_lines'], 20);
  IF n = 0 OR n > max_lines THEN
    RETURN core.err('VALIDATION_FAILED', format('a checkout has 1–%s lines', max_lines));
  END IF;

  -- products: published, with a current version, in stock
  FOR i IN 1 .. n LOOP
    SELECT pr.status, pr.inventory_mode, pr.available_units, v.id AS version_id
      INTO p FROM core.product pr LEFT JOIN core.product_version v ON v.id = pr.current_version_id
     WHERE pr.id = ids[i];
    IF NOT FOUND OR p.status <> 'PUBLISHED' OR p.version_id IS NULL THEN
      RETURN core.err('PRODUCT_UNAVAILABLE', 'a product is not available');
    END IF;
    IF p.inventory_mode IN ('STANDARD_STOCKED', 'EXCLUSIVE') AND p.available_units <= 0 THEN
      RETURN core.err('SOLD_OUT', 'a product is sold out');
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM core.ownership o WHERE o.user_id = actor AND o.product_id = ANY(ids)) THEN
    RETURN core.err('ALREADY_OWNED', 'you already own a product in this cart');
  END IF;

  company_ids := ARRAY(SELECT DISTINCT pr.company_id FROM core.product pr WHERE pr.id = ANY(ids) AND pr.company_id IS NOT NULL);
  FOR r IN SELECT c.id, c.owner_user_id FROM core.company c WHERE c.id = ANY(company_ids) LOOP
    owners := owners || jsonb_build_object(r.id::text, r.owner_user_id);
  END LOOP;

  -- coupon: exact code among this cart's sellers; failures counted per actor
  IF code IS NOT NULL THEN
    IF (SELECT count(*) FROM core.coupon_lookup_failure f
         WHERE f.user_id = actor AND f.at > clock_timestamp() - interval '1 hour')
       >= core.config_int(cfg, ARRAY['coupon_lookup_failures_per_hour'], 10) THEN
      RETURN core.err('COUPON_INVALID', 'coupon is not valid');
    END IF;
    -- a platform code first (one code per checkout; a merchant code spelled like a live platform code never shadows it)
    SELECT c.id INTO cp_id FROM core.coupon c
     WHERE c.scope = 'PLATFORM' AND c.status = 'ACTIVE' AND c.code_normalised = code
     ORDER BY c.id LIMIT 1;
    IF cp_id IS NULL THEN
      SELECT c.id INTO cp_id FROM core.coupon c
       WHERE c.scope = 'MERCHANT' AND c.status = 'ACTIVE' AND c.code_normalised = code AND c.company_id = ANY(company_ids)
       ORDER BY c.id LIMIT 1;
    END IF;
    IF cp_id IS NULL THEN
      INSERT INTO core.coupon_lookup_failure (user_id) VALUES (actor);
      RETURN core.err('COUPON_INVALID', 'coupon is not valid');
    END IF;
    problem := core.coupon_problem(cp_id, actor, owners);
    IF problem IS NOT NULL THEN
      RETURN core.err(problem[1], problem[2]);
    END IF;
    SELECT * INTO cp FROM core.coupon WHERE id = cp_id;
    coupon_j := jsonb_build_object('id', cp.id, 'scope', cp.scope, 'companyId', cp.company_id, 'code', cp.code_normalised, 'kind', cp.kind,
                                   'value', cp.value::text, 'minSpendPaise', cp.min_spend_paise::text);
  END IF;

  -- never from one's own (or an unknown) company; lines in pricing order
  FOR i IN 1 .. n LOOP
    SELECT pr.id, pr.company_id, pr.inventory_mode, pr.free_standard_delivery, v.id AS version_id, v.price_paise
      INTO p FROM core.product pr JOIN core.product_version v ON v.id = pr.current_version_id
     WHERE pr.id = ids[i];
    IF p.company_id IS NOT NULL AND (NOT (owners ? p.company_id::text) OR owners ->> p.company_id::text = actor::text) THEN
      RETURN core.err(CASE WHEN owners ? p.company_id::text THEN 'SELF_PURCHASE' ELSE 'PRODUCT_UNAVAILABLE' END,
                      'you cannot buy from your own company');
    END IF;
    lines := lines || jsonb_build_array(jsonb_build_object(
      'productId', p.id, 'productVersionId', p.version_id, 'sellerId', COALESCE(p.company_id::text, 'SEED'),
      'companyId', p.company_id, 'listPaise', p.price_paise::text, 'freeStdDelivery', p.free_standard_delivery,
      'inventoryMode', p.inventory_mode));
  END LOOP;

  -- a delivery speed per seller, offered for every product of that seller (LLD §5.2)
  sellers := ARRAY(SELECT l ->> 'sellerId' FROM jsonb_array_elements(lines) WITH ORDINALITY AS x(l, o)
                    GROUP BY l ->> 'sellerId' ORDER BY min(o));
  FOREACH sid IN ARRAY sellers LOOP
    sp := speeds_in ->> sid;
    IF sp IS NULL THEN
      RETURN core.err('VALIDATION_FAILED', 'choose a delivery speed for every seller');
    END IF;
    SELECT CASE sp
             WHEN 'STANDARD' THEN true
             WHEN 'EXPRESS' THEN bool_and(pr.offers_express)
             ELSE CASE WHEN sid = 'SEED' THEN bool_and(pr.zap_flag)
                       ELSE bool_and(EXISTS (SELECT 1 FROM core.inventory_unit u JOIN core.warehouse w ON w.id = u.warehouse_id
                                              WHERE u.product_id = pr.id AND u.state = 'AVAILABLE' AND w.zap_hub)) END
           END
      INTO offered
      FROM core.product pr
     WHERE pr.id = ANY(ids) AND COALESCE(pr.company_id::text, 'SEED') = sid;
    IF NOT offered THEN
      RETURN core.err('DELIVERY_UNAVAILABLE', 'that delivery speed is not offered');
    END IF;
    speeds := speeds || jsonb_build_object(sid, sp);
  END LOOP;

  IF address_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM private.address a WHERE a.id = address_id AND a.user_id = actor) THEN
    RETURN core.err('NOT_FOUND', 'address not found');
  END IF;
  member := EXISTS (SELECT 1 FROM core.membership m
                     WHERE m.user_id = actor AND m.starts_at <= clock_timestamp() AND m.ends_at > clock_timestamp());
  RETURN jsonb_build_object('inputs', jsonb_build_object(
    'configVersion', cfg, 'isMember', member, 'lines', lines, 'speedBySeller', speeds,
    'coupon', coupon_j, 'addressId', address_id));
END $$;

-- ---------------------------------------------------------------- the quote (0018's core.create_checkout_session) with the budget check
CREATE OR REPLACE FUNCTION core.create_checkout_session(choices jsonb, idempotency_key text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET lock_timeout = '2s' AS $$
DECLARE
  actor    uuid := core.actor_id();
  hash     bytea;
  rec      core.idempotency_record;
  resolved jsonb;
  inputs   jsonb;
  cfg      int;
  priced   jsonb;
  quote    jsonb;
  sid      uuid := core.uuid_v7();
  expires  timestamptz;
  stored   jsonb;
BEGIN
  IF actor IS NULL THEN
    PERFORM core.fail('FORBIDDEN', 'sign in to continue');
  END IF;
  PERFORM ledger.require_read_committed();
  IF idempotency_key IS NULL OR char_length(idempotency_key) NOT BETWEEN 1 AND 200 THEN
    PERFORM core.fail('VALIDATION_FAILED', 'idempotency key must be 1–200 characters');
  END IF;
  hash := core.checkout_request_hash(choices);
  SELECT * INTO rec FROM core.idempotency_record r
   WHERE r.user_id = actor AND r.command = 'checkout.create' AND r.key = idempotency_key;
  IF FOUND AND rec.request_hash <> hash THEN
    PERFORM core.fail('CONFLICT', 'this idempotency key was used for a different request');
  END IF;
  IF FOUND AND rec.status IS NOT NULL THEN
    RETURN jsonb_build_object('replay', rec.response);
  END IF;

  resolved := core.resolve_cart(actor, choices);
  IF resolved ? 'error' THEN
    RETURN resolved;
  END IF;
  inputs := resolved -> 'inputs';
  cfg := (inputs ->> 'configVersion')::int;
  priced := core.price_cart(cfg, (inputs ->> 'isMember')::boolean, inputs -> 'coupon',
    (SELECT jsonb_agg(jsonb_build_object('productId', l -> 'productId', 'sellerId', l -> 'sellerId',
                                         'listPaise', l -> 'listPaise', 'freeStdDelivery', l -> 'freeStdDelivery')
                      ORDER BY o)
       FROM jsonb_array_elements(inputs -> 'lines') WITH ORDINALITY AS x(l, o)),
    inputs -> 'speedBySeller');
  IF (choices -> 'priced') IS DISTINCT FROM priced THEN
    RAISE EXCEPTION 'the quote''s amounts are not what the pricing rules give for this cart'
      USING ERRCODE = 'check_violation';
  END IF;
  -- a platform coupon whose campaign cannot fund this discount is refused like any invalid code (the budget is
  -- decremented, and checked again under lock, only at pay)
  IF inputs #>> '{coupon,scope}' = 'PLATFORM'
     AND (SELECT COALESCE(SUM((s ->> 'platformDisc')::bigint), 0) FROM jsonb_array_elements(priced -> 'sellers') s)
         > core.campaign_headroom((inputs #>> '{coupon,id}')::uuid) THEN
    RETURN core.err('COUPON_INVALID', 'coupon is not valid');
  END IF;

  rec := core.idem_begin(actor, 'checkout.create', idempotency_key, hash);
  IF rec.status IS NOT NULL THEN
    RETURN jsonb_build_object('replay', rec.response);   -- a concurrent duplicate finished first
  END IF;

  -- at most `checkout_open_sessions_max` (5) OPEN sessions per actor, this one included: sessions
  -- past their expiry and the oldest beyond the cap are expired here
  PERFORM core.lock_actor('core.checkout_session', actor);
  UPDATE core.checkout_session cs SET state = 'EXPIRED'
   WHERE cs.user_id = actor AND cs.state = 'OPEN'
     AND (cs.expires_at <= clock_timestamp()
          OR cs.id IN (SELECT o.id FROM core.checkout_session o
                        WHERE o.user_id = actor AND o.state = 'OPEN' AND o.expires_at > clock_timestamp()
                        ORDER BY o.created_at DESC, o.id DESC
                        OFFSET GREATEST(core.config_int(cfg, ARRAY['checkout_open_sessions_max'], 5) - 1, 0)));

  quote := jsonb_build_object(
    'version', 1,
    'lines', inputs -> 'lines',
    'speedBySeller', inputs -> 'speedBySeller',
    'coupon', inputs -> 'coupon',
    'isMember', inputs -> 'isMember',
    'addressId', inputs -> 'addressId',
    'configVersion', cfg,
    'sellers', (SELECT jsonb_agg(jsonb_build_object(
                  'sellerId', s ->> 'sellerId', 'speed', s ->> 'speed', 'listPaise', s ->> 'list',
                  'sellerDiscountPaise', s ->> 'sellerDisc', 'platformDiscountPaise', s ->> 'platformDisc',
                  'feePaise', s ->> 'fee', 'deliveryFeeBuyerPaise', s ->> 'deliveryBuyer',
                  'deliveryFeeSellerPaise', s ->> 'deliverySeller', 'netPaise', s ->> 'net',
                  'buyerPaise', ((s ->> 'list')::bigint - (s ->> 'sellerDisc')::bigint
                                 - (s ->> 'platformDisc')::bigint + (s ->> 'deliveryBuyer')::bigint)::text)
                  ORDER BY o)
                  FROM jsonb_array_elements(priced -> 'sellers') WITH ORDINALITY AS x(s, o)),
    'totalPaise', priced ->> 'total');
  INSERT INTO core.checkout_session (id, user_id, type, quote, total_paise, config_version, expires_at)
  VALUES (sid, actor, 'PRODUCT_PURCHASE', quote, (priced ->> 'total')::bigint, cfg,
          now() + make_interval(secs => core.config_int(cfg, ARRAY['checkout_session_ttl_seconds'], 300)))
  RETURNING expires_at INTO expires;
  stored := jsonb_build_object('sessionId', sid, 'expiresAt', expires, 'quote', quote);
  UPDATE core.idempotency_record r SET status = 201, response = stored
   WHERE r.user_id = actor AND r.command = 'checkout.create' AND r.key = idempotency_key;
  RETURN jsonb_build_object('result', stored);
END $$;

-- ---------------------------------------------------------------- the locked part of pay (0102's core.purchase_write) with platform coupons
CREATE OR REPLACE FUNCTION core.purchase_write(actor uuid, p_session_id uuid, p_attempt_id uuid, p_order jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET lock_timeout = '2s' AS $$
DECLARE
  ses         record;
  att         record;
  q           jsonb;
  cfg         int;
  ids         uuid[];
  sorted_ids  uuid[];
  quoted      jsonb := '{}';
  speeds_in   jsonb;
  coupon_id   uuid;
  address_id  uuid;
  pre         jsonb := '{}';
  company_ids uuid[];
  stocked_ids uuid[];
  cp          record;
  cp_scope    text;
  cp_campaign uuid;
  pd_total    bigint;
  headroom    bigint;
  member      boolean;
  owners      jsonb := '{}';
  owner_accts jsonb := '{}';
  r           record;
  p           record;
  v           record;
  u           record;
  card        record;
  units       jsonb := '{}';
  buyer_acct  uuid;
  lines_in    jsonb := '[]';
  sellers     text[];
  sid         text;
  sp          text;
  speeds      jsonb := '{}';
  offered     boolean;
  coupon_j    jsonb;
  priced      jsonb;
  total       bigint;
  wallet_accts uuid[];
  available   bigint;
  has_ent     boolean;
  is_test     boolean;
  journal_id  uuid := core.uuid_v7();
  group_id    uuid := core.uuid_v7();
  so_ids      jsonb := '{}';
  j_created   timestamptz;
  line_id     uuid;
  pl          jsonb;
  ps          jsonb;
  d_ms        bigint;
  balance_after bigint;
  unlocked    boolean := false;
  seller_totals jsonb := '[]';
  receipt     jsonb;
  i           int;
  line_limit  bigint;
BEGIN
  -- #1 checkout session (the buyer's own)
  SELECT cs.*, cs.expires_at <= clock_timestamp() AS expired INTO ses
    FROM core.checkout_session cs
   WHERE cs.id = p_session_id AND cs.user_id = actor AND cs.type = 'PRODUCT_PURCHASE'
   FOR NO KEY UPDATE;
  IF NOT FOUND THEN PERFORM core.fail('NOT_FOUND', 'checkout session not found'); END IF;
  IF ses.state <> 'OPEN' THEN PERFORM core.fail('CONFLICT', 'checkout session is no longer open'); END IF;
  IF ses.expired THEN PERFORM core.fail('CHECKOUT_EXPIRED', 'checkout session has expired'); END IF;

  SELECT pa.*, pa.authenticated_at IS NOT NULL AS authenticated INTO att
    FROM core.payment_attempt pa WHERE pa.id = p_attempt_id AND pa.user_id = actor;
  IF NOT FOUND THEN PERFORM core.fail('NOT_FOUND', 'payment attempt not found'); END IF;
  IF att.session_id <> p_session_id THEN PERFORM core.fail('VALIDATION_FAILED', 'attempt belongs to another session'); END IF;
  IF att.state <> 'PENDING' THEN PERFORM core.fail('CONFLICT', 'payment attempt is no longer pending'); END IF;
  IF NOT att.authenticated THEN
    -- retryable: the client completes the challenge, then retries with the same key
    PERFORM core.fail('PAYMENT_PENDING', 'payment is awaiting authentication');
  END IF;
  IF att.method <> ALL (core.payment_method_names()) THEN PERFORM core.fail('METHOD_UNAVAILABLE', 'method not offered'); END IF;
  IF core.payment_method_switch(att.method) IS NOT NULL AND NOT core.switch_on(core.payment_method_switch(att.method)) THEN
    PERFORM core.fail('METHOD_UNAVAILABLE', 'That payment method is switched off right now. No fictional money moved.');
  END IF;

  -- the buyer's choices are all that is taken from the stored quote
  q := ses.quote;
  IF jsonb_typeof(q -> 'lines') IS DISTINCT FROM 'array' OR jsonb_array_length(q -> 'lines') = 0
     OR jsonb_typeof(q -> 'speedBySeller') IS DISTINCT FROM 'object'
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(q -> 'lines') l WHERE NOT core.is_uuid(l ->> 'productId'))
     OR EXISTS (SELECT 1 FROM jsonb_each(q -> 'speedBySeller') e
                 WHERE jsonb_typeof(e.value) <> 'string' OR e.value #>> '{}' NOT IN ('STANDARD', 'EXPRESS', 'ZAP'))
     OR (COALESCE(jsonb_typeof(q -> 'coupon'), 'null') <> 'null' AND NOT core.is_uuid(q #>> '{coupon,id}'))
     OR (COALESCE(jsonb_typeof(q -> 'addressId'), 'null') <> 'null' AND NOT core.is_uuid(q ->> 'addressId')) THEN
    PERFORM core.fail('VALIDATION_FAILED', 'the checkout session''s choices cannot be read');
  END IF;
  ids := ARRAY(SELECT (l ->> 'productId')::uuid FROM jsonb_array_elements(q -> 'lines') WITH ORDINALITY AS x(l, o) ORDER BY o);
  IF (SELECT count(DISTINCT i2) FROM unnest(ids) i2) <> cardinality(ids) THEN
    PERFORM core.fail('VALIDATION_FAILED', 'the checkout session''s choices cannot be read');
  END IF;
  SELECT COALESCE(jsonb_object_agg(l ->> 'productId', l ->> 'productVersionId'), '{}') INTO quoted
    FROM jsonb_array_elements(q -> 'lines') l WHERE jsonb_typeof(l -> 'productVersionId') = 'string';
  speeds_in := q -> 'speedBySeller';
  IF COALESCE(jsonb_typeof(q -> 'coupon'), 'null') <> 'null' THEN coupon_id := (q #>> '{coupon,id}')::uuid; END IF;
  IF COALESCE(jsonb_typeof(q -> 'addressId'), 'null') <> 'null' THEN address_id := (q ->> 'addressId')::uuid; END IF;
  cfg := ses.config_version;
  IF cardinality(ids) > core.config_int(cfg, ARRAY['cart_max_lines'], 20) THEN
    PERFORM core.fail('VALIDATION_FAILED', 'too many lines');
  END IF;
  -- at most `purchase_lines_per_day` (100) completed purchase lines per actor per UTC day; checked
  -- here before any lock on another user's rows, and again under the buyer's wallet lock (#9)
  line_limit := core.config_int(core.current_config_id(), ARRAY['purchase_lines_per_day'], 100);
  IF core.purchase_lines_today(actor) + cardinality(ids) > line_limit THEN
    PERFORM core.fail('RATE_LIMITED', 'daily purchase limit reached; try again tomorrow (UTC)');
  END IF;
  sorted_ids := ARRAY(SELECT x FROM unnest(ids) x ORDER BY x);

  -- sellers and inventory modes as currently recorded (re-checked once the rows are locked)
  FOR r IN SELECT pr.id, pr.company_id, pr.inventory_mode FROM core.product pr WHERE pr.id = ANY(ids) LOOP
    pre := pre || jsonb_build_object(r.id::text, jsonb_build_object('company', r.company_id, 'mode', r.inventory_mode));
  END LOOP;
  company_ids := ARRAY(SELECT DISTINCT (e.value ->> 'company')::uuid FROM jsonb_each(pre) e
                        WHERE e.value ->> 'company' IS NOT NULL ORDER BY 1);
  stocked_ids := ARRAY(SELECT e.key::uuid FROM jsonb_each(pre) e
                        WHERE e.value ->> 'mode' IN ('STANDARD_STOCKED', 'EXCLUSIVE'));

  -- #2 coupon: its terms come from this locked row only; a platform coupon's campaign is locked right after it (LLD §4 #2),
  -- so the budget is read and decremented by one purchase at a time
  IF coupon_id IS NOT NULL THEN
    SELECT c.scope, c.campaign_id INTO cp_scope, cp_campaign FROM core.coupon c WHERE c.id = coupon_id FOR NO KEY UPDATE;
    IF cp_scope = 'PLATFORM' THEN
      PERFORM 1 FROM core.promo_campaign pc WHERE pc.id = cp_campaign FOR NO KEY UPDATE;
    END IF;
  END IF;
  -- #3 membership (read: pay never changes it)
  member := EXISTS (SELECT 1 FROM core.membership m
                     WHERE m.user_id = actor AND m.starts_at <= clock_timestamp() AND m.ends_at > clock_timestamp());
  -- #4 selling companies, ascending id; shared: purchases from one seller do not queue on each other
  FOR r IN SELECT c.id, c.owner_user_id FROM core.company c WHERE c.id = ANY(company_ids) ORDER BY c.id FOR SHARE LOOP
    owners := owners || jsonb_build_object(r.id::text, r.owner_user_id);
  END LOOP;
  FOR r IN SELECT la.id, la.user_id FROM ledger.ledger_account la
            WHERE la.type = 'USER' AND la.user_id IN (SELECT (e.value #>> '{}')::uuid FROM jsonb_each(owners) e) LOOP
    owner_accts := owner_accts || jsonb_build_object(r.user_id::text, r.id);
  END LOOP;
  -- #5 warehouses holding available units of the stocked products
  PERFORM 1 FROM core.warehouse w
   WHERE w.id IN (SELECT un.warehouse_id FROM core.inventory_unit un
                   WHERE un.product_id = ANY(stocked_ids) AND un.state = 'AVAILABLE')
   ORDER BY w.id FOR NO KEY UPDATE;
  -- #6 products, ascending id: stocked ones exclusively (their counter changes), unlimited seed
  -- stock shared (nothing on it changes)
  FOREACH line_id IN ARRAY sorted_ids LOOP
    IF pre -> line_id::text ->> 'mode' IN ('STANDARD_STOCKED', 'EXCLUSIVE') THEN
      PERFORM 1 FROM core.product pr WHERE pr.id = line_id FOR NO KEY UPDATE;
    ELSE
      PERFORM 1 FROM core.product pr WHERE pr.id = line_id FOR SHARE;
    END IF;
  END LOOP;
  -- #7 inventory units: lowest AVAILABLE serial per stocked product, ascending product id; Zap
  -- from a user company ships only from a Zap hub warehouse
  FOREACH line_id IN ARRAY sorted_ids LOOP
    SELECT pr.status, pr.company_id, pr.inventory_mode INTO p FROM core.product pr WHERE pr.id = line_id;
    CONTINUE WHEN NOT FOUND OR p.status <> 'PUBLISHED' OR p.inventory_mode NOT IN ('STANDARD_STOCKED', 'EXCLUSIVE');
    SELECT un.id, un.warehouse_id, un.serial, w.zap_hub INTO u
      FROM core.inventory_unit un JOIN core.warehouse w ON w.id = un.warehouse_id
     WHERE un.product_id = line_id AND un.state = 'AVAILABLE'
       AND (p.company_id IS NULL OR speeds_in ->> p.company_id::text IS DISTINCT FROM 'ZAP' OR w.zap_hub)
     ORDER BY un.serial NULLS LAST, un.id LIMIT 1
     FOR NO KEY UPDATE OF un;
    IF FOUND THEN
      units := units || jsonb_build_object(line_id::text, jsonb_build_object(
        'id', u.id, 'warehouse', u.warehouse_id, 'serial', u.serial, 'hub', u.zap_hub));
    END IF;
  END LOOP;
  -- #8 card: the buyer's own
  IF att.method = 'CARD' THEN
    SELECT vc.status, vc.merchant_scope INTO card FROM core.virtual_card vc
     WHERE vc.id = att.card_id AND vc.user_id = actor FOR NO KEY UPDATE;
    IF NOT FOUND THEN PERFORM core.fail('CARD_NOT_OWNED', 'card not found for this user');
    ELSIF card.status = 'FROZEN' THEN PERFORM core.fail('CARD_FROZEN', 'card is frozen');
    ELSIF card.status <> 'ACTIVE' THEN PERFORM core.fail('CARD_REPLACED', 'card has been replaced');
    ELSIF card.merchant_scope <> 'DELULUMART' THEN PERFORM core.fail('MERCHANT_NOT_ALLOWED', 'card cannot be used here');
    END IF;
  END IF;
  SELECT la.id INTO buyer_acct FROM ledger.ledger_account la WHERE la.user_id = actor AND la.type = 'USER';
  IF buyer_acct IS NULL THEN PERFORM core.fail('FORBIDDEN', 'buyer has no ledger account'); END IF;

  -- re-validate every line against the locked rows, in pricing order
  FOR i IN 1 .. cardinality(ids) LOOP
    IF EXISTS (SELECT 1 FROM core.ownership o WHERE o.user_id = actor AND o.product_id = ids[i]) THEN
      PERFORM core.fail('ALREADY_OWNED', 'you already own this product');
    END IF;
    SELECT pr.* INTO p FROM core.product pr WHERE pr.id = ids[i];
    IF NOT FOUND OR p.status <> 'PUBLISHED' THEN
      PERFORM core.fail('PRODUCT_UNAVAILABLE', 'a product is no longer available');
    END IF;
    SELECT pv.* INTO v FROM core.product_version pv WHERE pv.id = p.current_version_id;
    IF NOT FOUND OR v.product_id <> p.id OR (quoted ? p.id::text AND quoted ->> p.id::text IS DISTINCT FROM v.id::text)
       OR (pre -> p.id::text ->> 'company') IS DISTINCT FROM p.company_id::text
       OR (pre -> p.id::text ->> 'mode') IS DISTINCT FROM p.inventory_mode THEN
      PERFORM core.fail('CART_CHANGED', 'a product changed since the quote');
    END IF;
    IF p.company_id IS NOT NULL THEN
      IF NOT (owners ? p.company_id::text) OR NOT (owner_accts ? (owners ->> p.company_id::text)) THEN
        PERFORM core.fail('PRODUCT_UNAVAILABLE', 'the seller is not available');
      END IF;
      IF owners ->> p.company_id::text = actor::text THEN
        PERFORM core.fail('SELF_PURCHASE', 'you cannot buy from your own company');
      END IF;
    END IF;
    IF p.inventory_mode IN ('STANDARD_STOCKED', 'EXCLUSIVE') AND (p.available_units <= 0 OR NOT (units ? p.id::text)) THEN
      IF p.available_units > 0 AND p.company_id IS NOT NULL AND speeds_in ->> p.company_id::text = 'ZAP' THEN
        PERFORM core.fail('DELIVERY_UNAVAILABLE', 'no unit in a Zap hub');
      END IF;
      PERFORM core.fail('SOLD_OUT', 'a product sold out');
    END IF;
    lines_in := lines_in || jsonb_build_array(jsonb_build_object(
      'productId', p.id, 'sellerId', COALESCE(p.company_id::text, 'SEED'), 'listPaise', v.price_paise::text,
      'freeStdDelivery', p.free_standard_delivery));
  END LOOP;

  -- delivery: the buyer chose a speed per seller; eligibility comes from the locked rows
  sellers := ARRAY(SELECT l ->> 'sellerId' FROM jsonb_array_elements(lines_in) WITH ORDINALITY AS x(l, o)
                    GROUP BY l ->> 'sellerId' ORDER BY min(o));
  FOREACH sid IN ARRAY sellers LOOP
    sp := speeds_in ->> sid;
    IF sp IS NULL THEN PERFORM core.fail('CART_CHANGED', 'the sellers changed since the quote'); END IF;
    SELECT CASE sp
             WHEN 'STANDARD' THEN true
             WHEN 'EXPRESS' THEN bool_and(pr.offers_express)
             ELSE CASE WHEN sid = 'SEED' THEN bool_and(pr.zap_flag)
                       ELSE bool_and(COALESCE((units -> pr.id::text ->> 'hub')::boolean, false)) END
           END
      INTO offered
      FROM core.product pr WHERE pr.id = ANY(ids) AND COALESCE(pr.company_id::text, 'SEED') = sid;
    IF NOT offered THEN PERFORM core.fail('DELIVERY_UNAVAILABLE', 'that delivery speed is not offered'); END IF;
    speeds := speeds || jsonb_build_object(sid, sp);
  END LOOP;

  IF coupon_id IS NOT NULL THEN
    DECLARE
      problem text[] := core.coupon_problem(coupon_id, actor, owners);
    BEGIN
      IF problem IS NOT NULL THEN PERFORM core.fail(problem[1], problem[2]); END IF;
    END;
    SELECT c.* INTO cp FROM core.coupon c WHERE c.id = coupon_id;
    coupon_j := jsonb_build_object('scope', cp.scope, 'companyId', cp.company_id, 'kind', cp.kind, 'value', cp.value::text,
                                   'minSpendPaise', cp.min_spend_paise::text);
  END IF;
  IF address_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM private.address a WHERE a.id = address_id AND a.user_id = actor) THEN
    address_id := NULL;   -- removed since the quote; the shipment keeps no address
  END IF;

  -- every amount, re-derived from the locked rows
  priced := core.price_cart(cfg, member, coupon_j, lines_in, speeds);
  total := (priced ->> 'total')::bigint;
  IF total <> ses.total_paise THEN PERFORM core.fail('CART_CHANGED', 'the total changed since the quote'); END IF;
  -- the platform discount is paid from the campaign's budget, as it stands under the lock: when it cannot cover it
  -- the purchase is refused and nothing is debited
  IF cp_scope = 'PLATFORM' THEN
    SELECT COALESCE(SUM((s ->> 'platformDisc')::bigint), 0) INTO pd_total FROM jsonb_array_elements(priced -> 'sellers') s;
    SELECT pc.budget_paise - pc.spent_paise INTO headroom FROM core.promo_campaign pc WHERE pc.id = cp.campaign_id;
    IF pd_total > COALESCE(headroom, 0) THEN
      PERFORM core.fail('COUPON_INVALID', 'coupon is not valid');
    END IF;
  END IF;
  -- the caller's amounts (from the pricing function) must be exactly these; a stale read on the
  -- caller's side is retryable (40001 -> BUSY), never stored
  IF p_order IS DISTINCT FROM priced THEN
    RAISE EXCEPTION 'the priced order does not match the locked rows; retry with the same idempotency key'
      USING ERRCODE = 'serialization_failure';
  END IF;

  -- the switches the commit-time check reads under lock (0016 R7), shared, now: after the wallets
  -- this purchase takes no lock it does not already hold, so nothing it might wait for can keep
  -- a seller's wallet locked (fourth security review)
  PERFORM 1 FROM core.system_switch sw
   WHERE sw.name IN ('payments_card', 'payments_delulupay_id', 'payments_netbanking', 'purchases') ORDER BY sw.name FOR SHARE;
  -- #9 wallets: buyer and every seller, ascending account id (ledger.sync_wallets waits at most
  -- 2 s). Taken last: a refused purchase never queues on (or holds) anyone's wallet, and no lock
  -- is taken after them.
  wallet_accts := ARRAY(SELECT DISTINCT x FROM unnest(
                    ARRAY[buyer_acct] || ARRAY(SELECT (owner_accts ->> (owners ->> (s ->> 'sellerId')))::uuid
                                                 FROM jsonb_array_elements(priced -> 'sellers') s
                                                WHERE s ->> 'sellerId' <> 'SEED')) x ORDER BY x);
  PERFORM ledger.sync_wallets(wallet_accts);
  SELECT w.available_paise INTO available FROM ledger.wallet w WHERE w.account_id = buyer_acct;
  -- the daily line limit again, under the buyer's wallet lock: the buyer's concurrent purchases
  -- serialise on it, so this count includes every purchase of theirs that committed before
  IF core.purchase_lines_today(actor) + cardinality(ids) > line_limit THEN
    PERFORM core.fail('RATE_LIMITED', 'daily purchase limit reached; try again tomorrow (UTC)');
  END IF;
  -- #10 entitlement (read under the buyer's wallet lock)
  has_ent := EXISTS (SELECT 1 FROM core.creator_entitlement ce WHERE ce.user_id = actor);
  IF COALESCE(available, 0) < total THEN PERFORM core.fail('INSUFFICIENT_FUNDS', 'not enough fictional balance'); END IF;

  -- ------------------------------------------------ writes
  SET CONSTRAINTS ALL DEFERRED;   -- whatever mode the caller left: the checks run below, synchronously
  INSERT INTO ledger.journal (id, event_type, config_version, order_group_id, idempotency_ref)
  VALUES (journal_id, 'PURCHASE', cfg, group_id, p_attempt_id);
  FOR ps IN SELECT s FROM jsonb_array_elements(priced -> 'sellers') s LOOP
    so_ids := so_ids || jsonb_build_object(ps ->> 'sellerId', core.uuid_v7());
  END LOOP;
  INSERT INTO ledger.posting (journal_id, account_id, amount, seller_order_id, memo)
  SELECT journal_id,
         CASE x ->> 'account'
           WHEN 'BUYER' THEN buyer_acct
           WHEN 'SINK' THEN '00000000-0000-7000-8000-000000000002'::uuid
           WHEN 'MINT' THEN '00000000-0000-7000-8000-000000000001'::uuid
           ELSE (owner_accts ->> (owners ->> (x ->> 'account')))::uuid END,
         (x ->> 'amount')::bigint,
         CASE WHEN x ->> 'account' IN ('BUYER', 'SINK', 'MINT') THEN NULL ELSE (so_ids ->> (x ->> 'account'))::uuid END,
         CASE x ->> 'account' WHEN 'BUYER' THEN 'Purchase' WHEN 'SINK' THEN 'Fees, delivery and seed sales'
                              WHEN 'MINT' THEN 'Platform coupon'
                              ELSE 'Sale proceeds' END
    FROM jsonb_array_elements(priced -> 'postings') WITH ORDINALITY AS t(x, o) ORDER BY o;
  SELECT j.created_at INTO j_created FROM ledger.journal j WHERE j.id = journal_id;

  SELECT up.is_test_account INTO is_test FROM core.user_profile up WHERE up.id = actor;
  is_test := COALESCE(is_test, false);
  INSERT INTO core.order_group (id, buyer_user_id, session_id, payment_attempt_id, journal_id, buyer_source,
                                total_paise, config_version)
  VALUES (group_id, actor, p_session_id, p_attempt_id, journal_id, CASE WHEN is_test THEN 'STAFF' ELSE 'PLAYER' END,
          total, cfg);
  FOR ps IN SELECT s FROM jsonb_array_elements(priced -> 'sellers') WITH ORDINALITY AS t(s, o) ORDER BY o LOOP
    INSERT INTO core.seller_order (id, order_group_id, buyer_user_id, company_id, seller_type, list_paise,
      seller_discount_paise, platform_discount_paise, fee_paise, delivery_fee_buyer_paise, delivery_fee_seller_paise,
      net_paise, qualifies_for_progression)
    VALUES ((so_ids ->> (ps ->> 'sellerId'))::uuid, group_id, actor,
            CASE WHEN ps ->> 'sellerId' = 'SEED' THEN NULL ELSE (ps ->> 'sellerId')::uuid END,
            CASE WHEN ps ->> 'sellerId' = 'SEED' THEN 'SEED' ELSE 'USER' END,
            (ps ->> 'list')::bigint, (ps ->> 'sellerDisc')::bigint, (ps ->> 'platformDisc')::bigint, (ps ->> 'fee')::bigint,
            (ps ->> 'deliveryBuyer')::bigint, (ps ->> 'deliverySeller')::bigint, (ps ->> 'net')::bigint,
            NOT is_test);   -- a test account's purchase never counts towards a seller's progression
    seller_totals := seller_totals || jsonb_build_array(jsonb_build_object(
      'sellerId', ps ->> 'sellerId', 'sellerOrderId', so_ids ->> (ps ->> 'sellerId'),
      'totalPaise', ((ps ->> 'list')::bigint - (ps ->> 'sellerDisc')::bigint - (ps ->> 'platformDisc')::bigint
                     + (ps ->> 'deliveryBuyer')::bigint)::text));
  END LOOP;

  FOR i IN 1 .. cardinality(ids) LOOP
    pl := priced -> 'lines' -> (i - 1);
    SELECT pr.* INTO p FROM core.product pr WHERE pr.id = ids[i];
    SELECT pv.* INTO v FROM core.product_version pv WHERE pv.id = p.current_version_id;
    line_id := core.uuid_v7();
    INSERT INTO core.order_line (id, seller_order_id, product_id, product_version_id, snapshot, list_paise,
      seller_discount_paise, platform_discount_paise, fee_paise, inventory_unit_id, edition_serial, line_no)
    VALUES (line_id, (so_ids ->> (pl ->> 'sellerId'))::uuid, p.id, v.id,
            jsonb_build_object('productVersionId', v.id, 'revision', v.revision, 'name', v.name,
                               'templateId', v.template_id, 'listPaise', v.price_paise::text,
                               'sellerType', CASE WHEN p.company_id IS NULL THEN 'SEED' ELSE 'USER' END,
                               'companyId', p.company_id, 'inventoryMode', p.inventory_mode),
            (pl ->> 'listPaise')::bigint, (pl ->> 'sellerDisc')::bigint, (pl ->> 'platformDisc')::bigint,
            (pl ->> 'fee')::bigint, (units -> p.id::text ->> 'id')::uuid,
            CASE WHEN p.inventory_mode = 'EXCLUSIVE' THEN (units -> p.id::text ->> 'serial')::int END,
            i - 1);
    INSERT INTO core.ownership (id, user_id, product_id, order_line_id) VALUES (core.uuid_v7(), actor, p.id, line_id);
    IF units ? p.id::text THEN
      UPDATE core.inventory_unit SET state = 'ISSUED', order_line_id = line_id WHERE id = (units -> p.id::text ->> 'id')::uuid;
      UPDATE core.product SET available_units = available_units - 1 WHERE id = p.id;
      UPDATE core.warehouse SET used = used - 1 WHERE id = (units -> p.id::text ->> 'warehouse')::uuid;
      -- core.stock_movement does not exist yet; when it is created, record the ISSUE here.
    END IF;
  END LOOP;

  IF coupon_id IS NOT NULL THEN
    UPDATE core.coupon SET redeemed = redeemed + 1 WHERE id = coupon_id;
    IF cp.scope = 'PLATFORM' THEN
      INSERT INTO core.coupon_redemption (coupon_id, user_id, order_group_id, discount_paise)
      VALUES (coupon_id, actor, group_id, pd_total);
      UPDATE core.promo_campaign SET spent_paise = spent_paise + pd_total WHERE id = cp.campaign_id;
    ELSE
      INSERT INTO core.coupon_redemption (coupon_id, user_id, order_group_id, discount_paise)
      SELECT coupon_id, actor, group_id, COALESCE(SUM((s ->> 'sellerDisc')::bigint), 0)
        FROM jsonb_array_elements(priced -> 'sellers') s WHERE s ->> 'sellerId' = cp.company_id::text;
    END IF;
  END IF;

  -- shipments: placed at the journal's time (database clock), then 10/30/70/100% of the duration
  FOR ps IN SELECT s FROM jsonb_array_elements(priced -> 'sellers') s LOOP
    d_ms := core.config_int(cfg, ARRAY['delivery_duration_ms', ps ->> 'speed'],
                            CASE ps ->> 'speed' WHEN 'STANDARD' THEN 86400000 WHEN 'EXPRESS' THEN 7200000 ELSE 600000 END);
    INSERT INTO core.shipment (id, seller_order_id, speed, address_id, placed_at, packed_at, shipped_at, out_at, delivered_at)
    VALUES (core.uuid_v7(), (so_ids ->> (ps ->> 'sellerId'))::uuid, ps ->> 'speed', address_id, j_created,
            j_created + (d_ms * 10 / 100) * interval '1 millisecond',
            j_created + (d_ms * 30 / 100) * interval '1 millisecond',
            j_created + (d_ms * 70 / 100) * interval '1 millisecond',
            j_created + d_ms * interval '1 millisecond');
  END LOOP;

  -- wallets follow the postings (CHECK available_paise >= 0 is the last line of defence)
  PERFORM ledger.sync_wallets(wallet_accts);
  SELECT w.available_paise INTO balance_after FROM ledger.wallet w WHERE w.account_id = buyer_acct;
  IF balance_after IS DISTINCT FROM available - total THEN
    RAISE EXCEPTION 'pay: the buyer wallet did not follow the postings' USING ERRCODE = 'internal_error';
  END IF;
  IF NOT has_ent AND balance_after < core.config_paise(cfg, ARRAY['creator_threshold_paise'], 1000000000) THEN
    INSERT INTO core.creator_entitlement (id, user_id, source, evidence_order_group_id)
    VALUES (core.uuid_v7(), actor, 'PURCHASE_THRESHOLD', group_id) ON CONFLICT (user_id) DO NOTHING;
    unlocked := FOUND;
  END IF;

  UPDATE core.payment_attempt SET state = 'SUCCEEDED' WHERE id = p_attempt_id;
  UPDATE core.checkout_session SET state = 'SUCCEEDED' WHERE id = p_session_id;

  -- ids and amounts only: no personal data and no sign-in session id (invariant 8)
  INSERT INTO audit.outbox (event_id, type, aggregate_id, payload, payload_version)
  VALUES (core.uuid_v7(), 'purchase_completed', group_id, jsonb_build_object(
    'orderGroupId', group_id, 'journalId', journal_id, 'checkoutSessionId', p_session_id,
    'paymentAttemptId', p_attempt_id, 'buyerUserId', actor, 'configVersion', cfg, 'totalPaise', total::text,
    'sellerOrders', seller_totals, 'productIds', to_jsonb(sorted_ids), 'creatorUnlocked', unlocked), 1);

  -- every structural check of 0003/0014/0016, now; this seals the journal and order group (R9)
  SET CONSTRAINTS ALL IMMEDIATE;
  SET CONSTRAINTS ALL DEFERRED;

  receipt := jsonb_build_object('orderGroupId', group_id, 'paymentReference', att.reference,
    'sellers', seller_totals, 'totalPaise', total::text, 'balanceAfterPaise', balance_after::text,
    'creatorUnlocked', unlocked, 'couponScope', cp_scope);
  RETURN receipt;
END $$;

-- ---------------------------------------------------------------- R4: the order group (0016's core.assert_order_group) with platform coupons
CREATE OR REPLACE FUNCTION core.assert_order_group() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET lock_timeout = '2s' AS $$
DECLARE
  g        core.order_group%ROWTYPE;
  actor    uuid := core.actor_id();
  j        record;
  s        record;
  a        record;
  sor      record;
  ln       record;
  r        record;
  cp       record;
  member   boolean;
  fee_pct  bigint;
  ttl      bigint;
  fee      bigint;
  funded   boolean;
  sos      int := 0;
  buyer_total bigint := 0;
  eligible_list bigint;
  eligible_room bigint;
  discount bigint;
  redemptions int;
  now_ts   timestamptz := clock_timestamp();   -- expiry is judged by the clock, not the transaction start
  is_test  boolean;
  d_ms     bigint;
  shp      record;
  bases    bigint[];
  sds      bigint[];
  has_platform boolean;
  camp     record;
BEGIN
  PERFORM ledger.require_read_committed();
  -- R9: what is judged here is final; any later child row of this group is refused
  INSERT INTO core.order_group_seal (order_group_id) VALUES (NEW.id) ON CONFLICT DO NOTHING;
  SELECT * INTO g FROM core.order_group WHERE id = NEW.id;
  IF g.buyer_user_id IS DISTINCT FROM actor THEN
    RAISE EXCEPTION 'order group %: the buyer must be the acting user (the signed-in session)', g.id USING ERRCODE = 'check_violation';
  END IF;

  -- What can change under a concurrent transaction is locked before it is read (canonical
  -- order, LLD §4: coupon, then products; then the switches), so it cannot change between
  -- this check and the commit. pay() already holds the coupon and products FOR UPDATE.
  PERFORM 1 FROM core.coupon c
   WHERE c.id IN (SELECT cr.coupon_id FROM core.coupon_redemption cr WHERE cr.order_group_id = g.id)
   ORDER BY c.id FOR SHARE;
  PERFORM 1 FROM core.product p
   WHERE p.id IN (SELECT l.product_id FROM core.order_line l JOIN core.seller_order so ON so.id = l.seller_order_id
                   WHERE so.order_group_id = g.id)
   ORDER BY p.id FOR SHARE;
  PERFORM 1 FROM core.system_switch sw WHERE sw.name IN ('payments_card', 'purchases') ORDER BY sw.name FOR SHARE;

  SELECT u.is_test_account INTO is_test FROM core.user_profile u WHERE u.id = g.buyer_user_id;
  IF g.buyer_source IS DISTINCT FROM (CASE WHEN is_test THEN 'STAFF' ELSE 'PLAYER' END) THEN
    RAISE EXCEPTION 'order group %: buyer_source must be STAFF for a test account and PLAYER otherwise', g.id
      USING ERRCODE = 'check_violation';
  END IF;

  SELECT * INTO j FROM ledger.journal WHERE id = g.journal_id;
  IF NOT FOUND OR j.event_type <> 'PURCHASE' OR j.created_txid <> txid_current()
     OR j.order_group_id IS DISTINCT FROM g.id OR j.config_version <> g.config_version THEN
    RAISE EXCEPTION 'order group % needs a PURCHASE journal for it, created in the same transaction', g.id
      USING ERRCODE = 'check_violation';
  END IF;

  ttl := core.config_int(g.config_version, ARRAY['checkout_session_ttl_seconds'], 300);
  SELECT * INTO s FROM core.checkout_session WHERE id = g.session_id;
  IF NOT FOUND OR s.user_id <> g.buyer_user_id OR s.type <> 'PRODUCT_PURCHASE' OR s.state <> 'SUCCEEDED'
     OR s.config_version <> g.config_version OR s.total_paise <> g.total_paise
     OR s.expires_at <= now_ts OR s.expires_at > s.created_at + make_interval(secs => ttl)
     OR s.config_version IS DISTINCT FROM (SELECT cv.id FROM core.config_version cv
                                            WHERE cv.effective_from <= s.created_at ORDER BY cv.id DESC LIMIT 1) THEN
    RAISE EXCEPTION 'order group % needs the buyer''s unexpired PRODUCT_PURCHASE session, SUCCEEDED, for the same total and configuration',
      g.id USING ERRCODE = 'check_violation';
  END IF;

  SELECT * INTO a FROM core.payment_attempt WHERE id = g.payment_attempt_id;
  IF NOT FOUND OR a.user_id <> g.buyer_user_id OR a.session_id <> g.session_id OR a.state <> 'SUCCEEDED'
     OR a.authenticated_at IS NULL THEN
    RAISE EXCEPTION 'order group % needs the buyer''s authenticated, SUCCEEDED payment attempt for its session', g.id
      USING ERRCODE = 'check_violation';
  END IF;
  IF a.method = 'CARD' AND NOT EXISTS (
       SELECT 1 FROM core.virtual_card vc
        WHERE vc.id = a.card_id AND vc.user_id = g.buyer_user_id AND vc.status = 'ACTIVE'
          AND vc.merchant_scope = 'DELULUMART') THEN
    RAISE EXCEPTION 'order group %: paid with a card that is not the buyer''s active DeluluMart card', g.id
      USING ERRCODE = 'check_violation';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM core.system_switch sw WHERE sw.name = 'purchases' AND sw.enabled)
     OR (a.method = 'CARD' AND NOT EXISTS (SELECT 1 FROM core.system_switch sw WHERE sw.name = 'payments_card' AND sw.enabled)) THEN
    RAISE EXCEPTION 'order group %: purchases (or card payments) are switched off', g.id USING ERRCODE = 'check_violation';
  END IF;

  member := EXISTS (SELECT 1 FROM core.membership m
                     WHERE m.user_id = g.buyer_user_id AND m.starts_at <= now_ts AND m.ends_at > now_ts);
  fee_pct := core.config_int(g.config_version, ARRAY['fee_percent'], 5);
  has_platform := EXISTS (SELECT 1 FROM core.coupon_redemption cr JOIN core.coupon c ON c.id = cr.coupon_id
                           WHERE cr.order_group_id = g.id AND c.scope = 'PLATFORM');

  -- lines are numbered 0..n-1 in the pricing function's input order (the FLAT split uses it)
  IF EXISTS (SELECT 1 FROM (SELECT count(*) AS n, count(DISTINCT l.line_no) AS d, min(l.line_no) AS lo, max(l.line_no) AS hi
                              FROM core.order_line l JOIN core.seller_order so ON so.id = l.seller_order_id
                             WHERE so.order_group_id = g.id) x
              WHERE x.n > 0 AND (x.d <> x.n OR x.lo <> 0 OR x.hi <> x.n - 1)) THEN
    RAISE EXCEPTION 'order group %: order lines must be numbered 0..n-1 in pricing order', g.id
      USING ERRCODE = 'check_violation';
  END IF;

  -- ------------------------------------------------ lines, priced from product rows
  FOR ln IN
    SELECT l.*, so.company_id AS so_company, so.seller_type AS so_type,
           p.company_id AS p_company, p.seller_type AS p_type, p.status AS p_status,
           p.current_version_id, p.inventory_mode,
           v.product_id AS v_product, v.price_paise AS v_price,
           u.id AS unit_id, u.product_id AS u_product, u.state AS u_state, u.order_line_id AS u_line, u.serial AS u_serial,
           (SELECT count(*) FROM core.ownership o
             WHERE o.order_line_id = l.id AND o.user_id = g.buyer_user_id AND o.product_id = l.product_id) AS owned
      FROM core.order_line l
      JOIN core.seller_order so ON so.id = l.seller_order_id
      LEFT JOIN core.product p ON p.id = l.product_id
      LEFT JOIN core.product_version v ON v.id = l.product_version_id
      LEFT JOIN core.inventory_unit u ON u.id = l.inventory_unit_id
     WHERE so.order_group_id = g.id
  LOOP
    IF ln.p_status IS DISTINCT FROM 'PUBLISHED' OR ln.current_version_id IS DISTINCT FROM ln.product_version_id
       OR ln.v_product IS DISTINCT FROM ln.product_id OR ln.v_price IS DISTINCT FROM ln.list_paise
       OR ln.p_company IS DISTINCT FROM ln.so_company OR ln.p_type IS DISTINCT FROM ln.so_type THEN
      RAISE EXCEPTION 'order line %: not the current price of a published product of this seller', ln.id
        USING ERRCODE = 'check_violation';
    END IF;
    IF (ln.platform_discount_paise <> 0 AND NOT has_platform)
       OR ln.platform_discount_paise > GREATEST(ln.list_paise - ln.seller_discount_paise - 10000, 0)
       OR ln.seller_discount_paise > GREATEST(ln.list_paise - 10000, 0)
       OR ln.fee_paise <> (CASE WHEN ln.so_type = 'SEED' THEN 0
                                ELSE (ln.list_paise - ln.seller_discount_paise) * fee_pct / 100 END) THEN
      RAISE EXCEPTION 'order line %: discount or fee does not follow the pricing rules', ln.id
        USING ERRCODE = 'check_violation';
    END IF;
    IF ln.owned <> 1 THEN
      RAISE EXCEPTION 'order line %: needs exactly one ownership for the buyer', ln.id USING ERRCODE = 'check_violation';
    END IF;
    IF ln.inventory_mode IN ('STANDARD_STOCKED', 'EXCLUSIVE') THEN
      IF ln.unit_id IS NULL OR ln.u_product <> ln.product_id OR ln.u_state <> 'ISSUED' OR ln.u_line IS DISTINCT FROM ln.id
         OR (ln.inventory_mode = 'EXCLUSIVE' AND ln.edition_serial IS DISTINCT FROM ln.u_serial) THEN
        RAISE EXCEPTION 'order line %: a stocked product needs its own issued unit', ln.id USING ERRCODE = 'check_violation';
      END IF;
    ELSIF ln.inventory_unit_id IS NOT NULL THEN
      RAISE EXCEPTION 'order line %: unlimited seed stock issues no unit', ln.id USING ERRCODE = 'check_violation';
    END IF;
  END LOOP;

  -- ------------------------------------------------ seller orders: sums, delivery, proceeds
  FOR sor IN
    SELECT o.*,
           (SELECT count(*) FROM core.order_line l WHERE l.seller_order_id = o.id) AS lines,
           (SELECT COALESCE(SUM(l.list_paise), 0) FROM core.order_line l WHERE l.seller_order_id = o.id) AS l_list,
           (SELECT COALESCE(SUM(l.seller_discount_paise), 0) FROM core.order_line l WHERE l.seller_order_id = o.id) AS l_sd,
           (SELECT COALESCE(SUM(l.platform_discount_paise), 0) FROM core.order_line l WHERE l.seller_order_id = o.id) AS l_pd,
           (SELECT COALESCE(SUM(l.fee_paise), 0) FROM core.order_line l WHERE l.seller_order_id = o.id) AS l_fee,
           (SELECT bool_and(p.free_standard_delivery) FROM core.order_line l JOIN core.product p ON p.id = l.product_id
             WHERE l.seller_order_id = o.id) AS all_free,
           (SELECT bool_and(p.offers_express) FROM core.order_line l JOIN core.product p ON p.id = l.product_id
             WHERE l.seller_order_id = o.id) AS all_express,
           (SELECT bool_and((p.seller_type = 'SEED' AND p.zap_flag)
                            OR EXISTS (SELECT 1 FROM core.inventory_unit u JOIN core.warehouse w ON w.id = u.warehouse_id
                                        WHERE u.id = l.inventory_unit_id AND w.zap_hub))
              FROM core.order_line l JOIN core.product p ON p.id = l.product_id
             WHERE l.seller_order_id = o.id) AS all_zap,
           (SELECT count(*) FROM core.shipment sh WHERE sh.seller_order_id = o.id) AS shipments,
           (SELECT sh.speed FROM core.shipment sh WHERE sh.seller_order_id = o.id LIMIT 1) AS speed,
           (SELECT c.owner_user_id FROM core.company c WHERE c.id = o.company_id) AS owner
      FROM core.seller_order o WHERE o.order_group_id = g.id
  LOOP
    sos := sos + 1;
    IF sor.buyer_user_id <> g.buyer_user_id OR sor.lines = 0 OR sor.status <> 'COMPLETED'
       OR sor.list_paise <> sor.l_list OR sor.seller_discount_paise <> sor.l_sd
       OR sor.platform_discount_paise <> sor.l_pd OR sor.fee_paise <> sor.l_fee THEN
      RAISE EXCEPTION 'seller order %: amounts must be the sums of its lines', sor.id USING ERRCODE = 'check_violation';
    END IF;
    IF sor.company_id IS NOT NULL AND (sor.owner IS NULL OR sor.owner = g.buyer_user_id) THEN
      RAISE EXCEPTION 'seller order %: no purchase from an unknown or one''s own company', sor.id
        USING ERRCODE = 'check_violation';
    END IF;
    IF sor.shipments <> 1 THEN
      RAISE EXCEPTION 'seller order %: needs exactly one shipment', sor.id USING ERRCODE = 'check_violation';
    END IF;
    IF (sor.speed = 'EXPRESS' AND NOT sor.all_express) OR (sor.speed = 'ZAP' AND NOT sor.all_zap) THEN
      RAISE EXCEPTION 'seller order %: % delivery is not offered for these products', sor.id, sor.speed
        USING ERRCODE = 'check_violation';
    END IF;
    fee := core.delivery_fee_paise(g.config_version, sor.speed, member);
    funded := sor.speed = 'STANDARD' AND sor.all_free;
    IF sor.delivery_fee_seller_paise <> (CASE WHEN funded THEN fee ELSE 0 END)
       OR sor.delivery_fee_buyer_paise <> (CASE WHEN funded THEN 0 ELSE fee END) THEN
      RAISE EXCEPTION 'seller order %: delivery fees do not follow the configuration (speed %, merchant-funded %)',
        sor.id, sor.speed, funded USING ERRCODE = 'check_violation';
    END IF;
    IF sor.net_paise <> sor.list_paise - sor.seller_discount_paise - sor.fee_paise - sor.delivery_fee_seller_paise THEN
      RAISE EXCEPTION 'seller order %: net must be list - seller discount - fee - seller-funded delivery', sor.id
        USING ERRCODE = 'check_violation';
    END IF;
    IF sor.qualifies_for_progression AND (is_test OR sor.owner = g.buyer_user_id) THEN
      RAISE EXCEPTION 'seller order %: a test account''s or own-company purchase does not qualify for progression', sor.id
        USING ERRCODE = 'check_violation';
    END IF;
    -- the shipment schedule (LLD §5.7): placed at the journal's time, then 10/30/70/100% of
    -- the configured duration for the speed; within one second
    SELECT * INTO shp FROM core.shipment WHERE seller_order_id = sor.id;
    d_ms := core.config_int(g.config_version, ARRAY['delivery_duration_ms', sor.speed],
                            CASE sor.speed WHEN 'STANDARD' THEN 86400000 WHEN 'EXPRESS' THEN 7200000 ELSE 600000 END);
    IF shp.cancelled_at IS NOT NULL OR shp.delivered_notified
       OR abs(extract(epoch FROM shp.placed_at - j.created_at)) > 1
       OR abs(extract(epoch FROM shp.packed_at - (j.created_at + (d_ms * 10 / 100) * interval '1 millisecond'))) > 1
       OR abs(extract(epoch FROM shp.shipped_at - (j.created_at + (d_ms * 30 / 100) * interval '1 millisecond'))) > 1
       OR abs(extract(epoch FROM shp.out_at - (j.created_at + (d_ms * 70 / 100) * interval '1 millisecond'))) > 1
       OR abs(extract(epoch FROM shp.delivered_at - (j.created_at + d_ms * interval '1 millisecond'))) > 1 THEN
      RAISE EXCEPTION 'seller order %: the shipment does not follow the % schedule from the purchase time', sor.id, sor.speed
        USING ERRCODE = 'check_violation';
    END IF;
    buyer_total := buyer_total + sor.list_paise - sor.seller_discount_paise - sor.platform_discount_paise
                   + sor.delivery_fee_buyer_paise;
  END LOOP;
  IF sos = 0 OR buyer_total <> g.total_paise THEN
    RAISE EXCEPTION 'order group %: total % does not equal its seller orders (%)', g.id, g.total_paise, buyer_total
      USING ERRCODE = 'check_violation';
  END IF;

  -- ------------------------------------------------ coupon: genuine, applicable, exactly applied
  SELECT count(*) INTO redemptions FROM core.coupon_redemption WHERE order_group_id = g.id;
  IF redemptions = 0 THEN
    IF EXISTS (SELECT 1 FROM core.seller_order o WHERE o.order_group_id = g.id AND o.seller_discount_paise <> 0) THEN
      RAISE EXCEPTION 'order group %: a seller discount needs a coupon redemption', g.id USING ERRCODE = 'check_violation';
    END IF;
    IF EXISTS (SELECT 1 FROM core.seller_order o WHERE o.order_group_id = g.id AND o.platform_discount_paise <> 0) THEN
      RAISE EXCEPTION 'order group %: a platform discount needs a coupon redemption', g.id USING ERRCODE = 'check_violation';
    END IF;
  ELSE
    SELECT * INTO r FROM core.coupon_redemption WHERE order_group_id = g.id LIMIT 1;
    SELECT * INTO cp FROM core.coupon WHERE id = r.coupon_id;
    -- one code per checkout (PRD R6.1): one redemption, of one coupon, either a merchant coupon or a platform coupon
    IF redemptions > 1 OR r.user_id <> g.buyer_user_id OR cp.status <> 'ACTIVE'
       OR (cp.starts_at IS NOT NULL AND cp.starts_at > now_ts) OR (cp.ends_at IS NOT NULL AND cp.ends_at <= now_ts) THEN
      RAISE EXCEPTION 'order group %: the coupon redemption is not a valid % coupon%', g.id, lower(cp.scope),
        CASE WHEN cp.scope = 'MERCHANT' THEN ' of a seller in the order' ELSE ' of an active campaign' END
        USING ERRCODE = 'check_violation';
    END IF;
    IF cp.scope = 'MERCHANT' THEN
      IF EXISTS (SELECT 1 FROM core.company c WHERE c.id = cp.company_id AND c.owner_user_id = g.buyer_user_id)
         OR NOT EXISTS (SELECT 1 FROM core.seller_order o WHERE o.order_group_id = g.id AND o.company_id = cp.company_id)
         OR EXISTS (SELECT 1 FROM core.seller_order o WHERE o.order_group_id = g.id
                       AND o.company_id IS DISTINCT FROM cp.company_id AND o.seller_discount_paise <> 0)
         OR EXISTS (SELECT 1 FROM core.seller_order o WHERE o.order_group_id = g.id AND o.platform_discount_paise <> 0) THEN
        RAISE EXCEPTION 'order group %: the coupon redemption is not a valid merchant coupon of a seller in the order', g.id
          USING ERRCODE = 'check_violation';
      END IF;
      SELECT COALESCE(SUM(l.list_paise), 0), COALESCE(SUM(GREATEST(l.list_paise - 10000, 0)), 0),
             COALESCE(SUM(l.seller_discount_paise), 0),
             array_agg(l.list_paise ORDER BY l.line_no), array_agg(l.seller_discount_paise ORDER BY l.line_no)
        INTO eligible_list, eligible_room, discount, bases, sds
        FROM core.order_line l JOIN core.seller_order o ON o.id = l.seller_order_id
       WHERE o.order_group_id = g.id AND o.company_id = cp.company_id;
      IF eligible_list < cp.min_spend_paise THEN
        RAISE EXCEPTION 'order group %: the order does not reach coupon %''s minimum spend', g.id, cp.id
          USING ERRCODE = 'check_violation';
      END IF;
      IF r.discount_paise <> discount THEN
        RAISE EXCEPTION 'order group %: the redemption records % but the lines give %', g.id, r.discount_paise, discount
          USING ERRCODE = 'check_violation';
      END IF;
      IF (cp.kind = 'FLAT' AND discount <> LEAST(cp.value, eligible_room))
         OR (cp.kind = 'PERCENT' AND EXISTS (
               SELECT 1 FROM core.order_line l JOIN core.seller_order o ON o.id = l.seller_order_id
                WHERE o.order_group_id = g.id AND o.company_id = cp.company_id
                  AND l.seller_discount_paise <> LEAST(l.list_paise * cp.value / 100, GREATEST(l.list_paise - 10000, 0)))) THEN
        RAISE EXCEPTION 'order group %: the seller discount is not what coupon % gives', g.id, cp.id
          USING ERRCODE = 'check_violation';
      END IF;
      -- a FLAT amount is split across the lines exactly as the pricing function splits it
      IF cp.kind = 'FLAT' AND core.flat_split(cp.value, bases) IS DISTINCT FROM sds THEN
        RAISE EXCEPTION 'order group %: coupon %''s FLAT discount is not split across the lines as the pricing function splits it',
          g.id, cp.id USING ERRCODE = 'check_violation';
      END IF;
    ELSE
      -- 0111: a platform coupon. It discounts every line from MINT; no seller discount rides along (one code); its
      -- campaign is ACTIVE and inside its window (pay holds the campaign row, so the status cannot move under this check)
      SELECT * INTO camp FROM core.promo_campaign WHERE id = cp.campaign_id;
      IF cp.scope <> 'PLATFORM' OR NOT FOUND OR camp.status <> 'ACTIVE'
         OR (camp.starts_at IS NOT NULL AND camp.starts_at > now_ts) OR (camp.ends_at IS NOT NULL AND camp.ends_at <= now_ts)
         OR EXISTS (SELECT 1 FROM core.seller_order o WHERE o.order_group_id = g.id AND o.seller_discount_paise <> 0) THEN
        RAISE EXCEPTION 'order group %: the coupon redemption is not a valid platform coupon of an active campaign', g.id
          USING ERRCODE = 'check_violation';
      END IF;
      SELECT COALESCE(SUM(l.list_paise), 0), COALESCE(SUM(GREATEST(l.list_paise - 10000, 0)), 0),
             COALESCE(SUM(l.platform_discount_paise), 0),
             array_agg(l.list_paise ORDER BY l.line_no), array_agg(l.platform_discount_paise ORDER BY l.line_no)
        INTO eligible_list, eligible_room, discount, bases, sds
        FROM core.order_line l JOIN core.seller_order o ON o.id = l.seller_order_id
       WHERE o.order_group_id = g.id;
      IF eligible_list < cp.min_spend_paise THEN
        RAISE EXCEPTION 'order group %: the order does not reach coupon %''s minimum spend', g.id, cp.id
          USING ERRCODE = 'check_violation';
      END IF;
      IF r.discount_paise <> discount THEN
        RAISE EXCEPTION 'order group %: the redemption records % but the lines give %', g.id, r.discount_paise, discount
          USING ERRCODE = 'check_violation';
      END IF;
      IF (cp.kind = 'FLAT' AND discount <> LEAST(cp.value, eligible_room))
         OR (cp.kind = 'PERCENT' AND EXISTS (
               SELECT 1 FROM core.order_line l JOIN core.seller_order o ON o.id = l.seller_order_id
                WHERE o.order_group_id = g.id
                  AND l.platform_discount_paise <> LEAST(l.list_paise * cp.value / 100, GREATEST(l.list_paise - 10000, 0)))) THEN
        RAISE EXCEPTION 'order group %: the platform discount is not what coupon % gives', g.id, cp.id
          USING ERRCODE = 'check_violation';
      END IF;
      IF cp.kind = 'FLAT' AND core.flat_split(cp.value, bases) IS DISTINCT FROM sds THEN
        RAISE EXCEPTION 'order group %: coupon %''s FLAT discount is not split across the lines as the pricing function splits it',
          g.id, cp.id USING ERRCODE = 'check_violation';
      END IF;
    END IF;
  END IF;
  RETURN NULL;
END $$;

-- ---------------------------------------------------------------- the journal structure check (0034's ledger.assert_journal_rules), changed for the platform MINT debit only
CREATE OR REPLACE FUNCTION ledger.assert_journal_rules() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  ev        text;
  j_created timestamptz;
  j_group   uuid;
  n         int;
  mint_n    int;
  mint_dr   int;
  mint_cr   int;
  sink_cr   int;
  sink_dr   int;
  user_cr   int;
  user_dr   int;
  user_net  bigint;
  actor     uuid := core.actor_id();
  actor_acct uuid;
  debited   uuid;
  grants    int;
  gr        record;
  credited  record;
  prior     bigint;
  reliefs   int;
  grp       record;
  groups    int;
  buyer_debit bigint;
  sink_sum  bigint;
  sink_due  bigint;
  pd_due    bigint;
  mint_sum  bigint;
BEGIN
  PERFORM ledger.require_read_committed();
  -- R9: what is judged here is final; postings or grant records added later are refused
  INSERT INTO ledger.journal_seal (journal_id) VALUES (NEW.id) ON CONFLICT DO NOTHING;
  SELECT event_type, created_at, order_group_id INTO ev, j_created, j_group FROM ledger.journal WHERE id = NEW.id;
  SELECT count(*),
         count(*) FILTER (WHERE a.type = 'MINT'),
         count(*) FILTER (WHERE a.type = 'MINT' AND p.amount < 0),
         count(*) FILTER (WHERE a.type = 'MINT' AND p.amount > 0),
         count(*) FILTER (WHERE a.type = 'SINK' AND p.amount > 0),
         count(*) FILTER (WHERE a.type = 'SINK' AND p.amount < 0),
         count(DISTINCT p.account_id) FILTER (WHERE a.type = 'USER' AND p.amount > 0),
         count(DISTINCT p.account_id) FILTER (WHERE a.type = 'USER' AND p.amount < 0),
         COALESCE(SUM(p.amount) FILTER (WHERE a.type = 'USER'), 0)
    INTO n, mint_n, mint_dr, mint_cr, sink_cr, sink_dr, user_cr, user_dr, user_net
    FROM ledger.posting p JOIN ledger.ledger_account a ON a.id = p.account_id
   WHERE p.journal_id = NEW.id;

  IF n < 2 THEN
    RAISE EXCEPTION 'journal % (%) has % posting(s); a journal needs at least two postings', NEW.id, ev, n
      USING ERRCODE = 'check_violation';
  END IF;

  -- ------------------------------------------------ grants and admin types
  IF ev IN ('STARTER_GRANT', 'RELIEF_GRANT', 'COMPENSATION') THEN
    IF mint_dr = 0 OR mint_cr > 0 OR sink_cr > 0 OR sink_dr > 0 OR user_dr > 0 OR user_cr <> 1 THEN
      RAISE EXCEPTION '% journal % must debit MINT and credit exactly one USER account', ev, NEW.id
        USING ERRCODE = 'check_violation';
    END IF;
  ELSIF ev = 'ACCOUNT_RETIREMENT' THEN
    IF sink_cr = 0 OR sink_dr > 0 OR mint_n > 0 OR user_cr > 0 OR user_dr <> 1 THEN
      RAISE EXCEPTION 'ACCOUNT_RETIREMENT journal % must debit exactly one USER account and credit SINK', NEW.id
        USING ERRCODE = 'check_violation';
    END IF;
  ELSIF ev = 'REVERSAL' THEN
    NULL;  -- admin correction (the owner only, see admin_journal_role); any balanced shape
  ELSIF ev = 'COMPANY_REGISTRATION' THEN
    -- 0034: at most one USER debit (the actor's, at most the fee), MINT only for a sponsorship,
    -- SINK exactly the fee, exactly one registration record
    PERFORM ledger.assert_company_registration_journal(NEW.id, actor);
  ELSE
    -- ---------------------------------------------- R2: user-driven purchases
    -- 0111: a PURCHASE may debit MINT exactly once, and only when a PLATFORM coupon redemption of its order group backs it
    -- (the amount is checked below); nothing else posts to MINT: no other event type, no MINT credit, no second debit,
    -- no unbacked debit
    IF mint_n > 0 AND NOT (ev = 'PURCHASE' AND mint_dr = 1 AND mint_cr = 0 AND j_group IS NOT NULL
                           AND EXISTS (SELECT 1 FROM core.coupon_redemption cr JOIN core.coupon c ON c.id = cr.coupon_id
                                        WHERE cr.order_group_id = j_group AND c.scope = 'PLATFORM')) THEN
      RAISE EXCEPTION '% journal % may not post to MINT', ev, NEW.id USING ERRCODE = 'check_violation';
    END IF;
    IF sink_dr > 0 THEN
      RAISE EXCEPTION '% journal % may only credit SINK, never debit it', ev, NEW.id USING ERRCODE = 'check_violation';
    END IF;
    IF user_dr <> 1 THEN
      RAISE EXCEPTION '% journal % must debit exactly one USER account, not %', ev, NEW.id, user_dr
        USING ERRCODE = 'check_violation';
    END IF;
    SELECT id INTO actor_acct FROM ledger.ledger_account WHERE user_id = actor AND type = 'USER';
    SELECT DISTINCT p.account_id INTO debited
      FROM ledger.posting p JOIN ledger.ledger_account a ON a.id = p.account_id
     WHERE p.journal_id = NEW.id AND a.type = 'USER' AND p.amount < 0;
    IF actor_acct IS NULL OR debited IS DISTINCT FROM actor_acct THEN
      RAISE EXCEPTION '% journal % may debit only the acting user''s own account (the signed-in session)', ev, NEW.id
        USING ERRCODE = 'check_violation';
    END IF;
    IF EXISTS (SELECT 1 FROM ledger.posting p WHERE p.journal_id = NEW.id AND p.account_id = actor_acct AND p.amount > 0) THEN
      RAISE EXCEPTION '% journal % both debits and credits the buyer', ev, NEW.id USING ERRCODE = 'check_violation';
    END IF;
    IF ev <> 'PURCHASE' AND user_cr > 0 THEN
      RAISE EXCEPTION '% journal % pays the platform: it may credit SINK only', ev, NEW.id
        USING ERRCODE = 'check_violation';
    END IF;

    IF ev = 'PURCHASE' THEN
      -- ------------------------------------------ R3: backed by exactly one order group
      SELECT count(*) INTO groups FROM core.order_group WHERE journal_id = NEW.id;
      IF groups <> 1 THEN
        RAISE EXCEPTION 'PURCHASE journal % must be referenced by exactly one order group (found %)', NEW.id, groups
          USING ERRCODE = 'check_violation';
      END IF;
      SELECT * INTO grp FROM core.order_group WHERE journal_id = NEW.id;
      IF j_group IS DISTINCT FROM grp.id THEN
        RAISE EXCEPTION 'PURCHASE journal % must name its order group', NEW.id USING ERRCODE = 'check_violation';
      END IF;
      IF grp.buyer_user_id IS DISTINCT FROM actor THEN
        RAISE EXCEPTION 'PURCHASE journal %: the order group''s buyer is not the debited user', NEW.id
          USING ERRCODE = 'check_violation';
      END IF;
      SELECT -COALESCE(SUM(amount), 0) INTO buyer_debit
        FROM ledger.posting WHERE journal_id = NEW.id AND account_id = actor_acct;
      IF buyer_debit <> grp.total_paise THEN
        RAISE EXCEPTION 'PURCHASE journal %: buyer debit % does not equal the order total %', NEW.id, buyer_debit, grp.total_paise
          USING ERRCODE = 'check_violation';
      END IF;
      IF EXISTS (
        SELECT 1 FROM ledger.posting p JOIN ledger.ledger_account a ON a.id = p.account_id
         WHERE p.journal_id = NEW.id AND a.type = 'USER' AND p.amount > 0
           AND NOT EXISTS (
             SELECT 1 FROM core.seller_order so
               JOIN core.company c ON c.id = so.company_id
               JOIN ledger.ledger_account oa ON oa.user_id = c.owner_user_id AND oa.type = 'USER'
              WHERE so.id = p.seller_order_id AND so.order_group_id = grp.id AND oa.id = p.account_id)) THEN
        RAISE EXCEPTION 'PURCHASE journal %: a USER credit is not a seller order''s proceeds paid to its company owner', NEW.id
          USING ERRCODE = 'check_violation';
      END IF;
      IF EXISTS (
        SELECT 1 FROM core.seller_order so
         WHERE so.order_group_id = grp.id AND so.company_id IS NOT NULL
           AND so.net_paise <> COALESCE((
             SELECT SUM(p.amount) FROM ledger.posting p JOIN ledger.ledger_account a ON a.id = p.account_id
              WHERE p.journal_id = NEW.id AND p.seller_order_id = so.id AND a.type = 'USER' AND p.amount > 0), 0)) THEN
        RAISE EXCEPTION 'PURCHASE journal %: a seller credit does not equal its seller order''s net', NEW.id
          USING ERRCODE = 'check_violation';
      END IF;
      SELECT COALESCE(SUM(p.amount), 0) INTO sink_sum
        FROM ledger.posting p JOIN ledger.ledger_account a ON a.id = p.account_id
       WHERE p.journal_id = NEW.id AND a.type = 'SINK';
      SELECT COALESCE(SUM(so.fee_paise + so.delivery_fee_buyer_paise + so.delivery_fee_seller_paise
                          + CASE WHEN so.company_id IS NULL THEN so.net_paise ELSE 0 END), 0)
        INTO sink_due FROM core.seller_order so WHERE so.order_group_id = grp.id;
      IF sink_sum <> sink_due THEN
        RAISE EXCEPTION 'PURCHASE journal %: SINK credit % does not equal fees, delivery and seed proceeds %',
          NEW.id, sink_sum, sink_due USING ERRCODE = 'check_violation';
      END IF;
      -- 0111: the MINT debit is exactly the group's platform discount, backed by one PLATFORM coupon redemption of that amount
      SELECT COALESCE(SUM(so.platform_discount_paise), 0) INTO pd_due FROM core.seller_order so WHERE so.order_group_id = grp.id;
      SELECT COALESCE(-SUM(p.amount), 0) INTO mint_sum
        FROM ledger.posting p JOIN ledger.ledger_account a ON a.id = p.account_id
       WHERE p.journal_id = NEW.id AND a.type = 'MINT';
      IF mint_sum <> pd_due
         OR (pd_due > 0 AND NOT EXISTS (SELECT 1 FROM core.coupon_redemption cr JOIN core.coupon c ON c.id = cr.coupon_id
                                         WHERE cr.order_group_id = grp.id AND c.scope = 'PLATFORM' AND cr.discount_paise = pd_due)) THEN
        RAISE EXCEPTION 'PURCHASE journal %: MINT % must equal the platform discount % and be backed by a PLATFORM coupon redemption of that amount',
          NEW.id, mint_sum, pd_due USING ERRCODE = 'check_violation';
      END IF;
    END IF;
  END IF;

  -- ------------------------------------------------ R1: grant journals
  IF ev IN ('STARTER_GRANT', 'RELIEF_GRANT') THEN
    SELECT count(*) INTO grants FROM ledger.grant_record g WHERE g.journal_id = NEW.id;
    SELECT p.account_id, a.user_id, p.amount INTO credited
      FROM ledger.posting p JOIN ledger.ledger_account a ON a.id = p.account_id
     WHERE p.journal_id = NEW.id AND a.type = 'USER' AND p.amount > 0
     LIMIT 1;
    SELECT * INTO gr FROM ledger.grant_record g WHERE g.journal_id = NEW.id LIMIT 1;
    IF grants <> 1 OR gr.type IS DISTINCT FROM (CASE ev WHEN 'STARTER_GRANT' THEN 'STARTER' ELSE 'RELIEF' END)
       OR gr.user_id IS DISTINCT FROM credited.user_id OR gr.amount IS DISTINCT FROM user_net THEN
      RAISE EXCEPTION '% journal % must be backed by exactly one grant_record for the credited user and amount',
        ev, NEW.id USING ERRCODE = 'check_violation';
    END IF;
    IF credited.user_id IS DISTINCT FROM actor THEN
      RAISE EXCEPTION '% journal % may credit only the acting user (the signed-in session)', ev, NEW.id
        USING ERRCODE = 'check_violation';
    END IF;
    IF ev = 'STARTER_GRANT' THEN
      IF user_net <> ledger.starter_grant_paise() THEN
        RAISE EXCEPTION 'a STARTER_GRANT is exactly % paise, not %', ledger.starter_grant_paise(), user_net
          USING ERRCODE = 'check_violation';
      END IF;
      IF NOT EXISTS (SELECT 1 FROM ledger.ledger_account a
                      WHERE a.id = credited.account_id AND a.created_txid = txid_current()) THEN
        RAISE EXCEPTION 'STARTER_GRANT journal %: the starting grant is paid only when the account is opened', NEW.id
          USING ERRCODE = 'check_violation';
      END IF;
      IF EXISTS (SELECT 1 FROM core.user_profile u
                  WHERE u.id = credited.user_id
                    AND core.identity_is_tombstoned(u.email_fingerprint, u.phone_fingerprint)) THEN
        RAISE EXCEPTION 'STARTER_GRANT journal %: a tombstoned identity gets no starting grant', NEW.id
          USING ERRCODE = 'check_violation';
      END IF;
    ELSE
      IF user_net <> ledger.relief_grant_paise() THEN
        RAISE EXCEPTION 'a RELIEF_GRANT is exactly % paise, not %', ledger.relief_grant_paise(), user_net
          USING ERRCODE = 'check_violation';
      END IF;
      -- created_at is stamped by the database clock at insert (0003), never supplied, and the
      -- day must still be today at commit: a relief cannot be dated on another day
      IF gr.utc_day IS DISTINCT FROM (j_created AT TIME ZONE 'UTC')::date
         OR gr.utc_day IS DISTINCT FROM (clock_timestamp() AT TIME ZONE 'UTC')::date THEN
        RAISE EXCEPTION 'RELIEF_GRANT journal %: the grant''s UTC day must be today', NEW.id
          USING ERRCODE = 'check_violation';
      END IF;
      SELECT count(*) INTO reliefs FROM ledger.grant_record g WHERE g.user_id = credited.user_id AND g.type = 'RELIEF';
      IF reliefs > ledger.relief_lifetime_max() THEN
        RAISE EXCEPTION 'RELIEF_GRANT journal %: at most % relief grants per user', NEW.id, ledger.relief_lifetime_max()
          USING ERRCODE = 'check_violation';
      END IF;
      SELECT COALESCE(SUM(amount), 0) INTO prior
        FROM ledger.posting WHERE account_id = credited.account_id AND journal_id <> NEW.id;
      IF prior >= ledger.relief_wallet_ceiling_paise() THEN
        RAISE EXCEPTION 'RELIEF_GRANT journal %: relief is only for a balance below % paise (was %)',
          NEW.id, ledger.relief_wallet_ceiling_paise(), prior USING ERRCODE = 'check_violation';
      END IF;
    END IF;
  END IF;
  RETURN NULL;
END $$;


-- ---------------------------------------------------------------- privileges
REVOKE ALL ON FUNCTION
  core.promo_setting_defaults(), core.promo_setting(text), core.promo_budget_max_at(int), core.promo_rules(),
  core.guard_promo_campaign(), core.guard_platform_coupon(), core.assert_campaign_spent(), core.campaign_headroom(uuid),
  core.promo_ts_text(jsonb), core.promo_campaign_validate(text, jsonb),
  core.admin_action_apply_promo_create(uuid, jsonb, uuid, text),
  core.admin_action_apply_promo_status(uuid, text, jsonb, uuid, text), core.admin_promotions(),
  core.reconciliation_identity()
  FROM PUBLIC, anon, authenticated, app_web, app_pay, app_jobs, npc_worker, research_ro;
-- the console's read (Super Admin only; it refuses anyone else)
GRANT EXECUTE ON FUNCTION core.admin_promotions() TO app_web;
-- the reconciliation read for the jobs role (totals only)
GRANT EXECUTE ON FUNCTION core.reconciliation_identity() TO app_jobs;
