-- Follow-ups of the independent review of 0110 and 0111 (docs/decisions.md #18 and #19). NEW migration: 0110 and 0111 are
-- never edited. Every function below is re-created from its LATEST definition (0110 or 0111) with only the change named.
--
--  1. core.reconciliation_identity() gains the membership term (SINK from MEMBERSHIP journals = the sum of
--     core.membership.price_paise) and the grant terms (MINT of STARTER_GRANT and RELIEF_GRANT journals = the sums of the
--     STARTER and RELIEF ledger.grant_record rows); `ok` includes both.
--  2. A platform coupon that would discount nothing (every eligible line already at the 100 rupee floor) is refused with
--     COUPON_NOT_APPLICABLE in core.price_cart, which quote and pay both use. It would otherwise burn the player's one
--     redemption for no discount.
--  3. core.membership_quote reuses the player's unexpired OPEN membership quote of the same configuration version instead of
--     inserting a new row for every request.
--  4. The faucet ceiling: a configuration key `promo_open_budget_max_paise` (default 10 crore rupees, clamped, changed only
--     through the delayed queue) bounds the SUM of the budgets of ACTIVE campaigns plus campaigns waiting in the queue to
--     be created. It is checked when a creation is proposed and again when it runs, under the same global advisory lock
--     ('core.promo_campaigns') that already serialises every campaign proposal and execution.
--  5. The Super Admin who created or last changed a campaign cannot redeem it: core.promo_campaign.changed_by is set by
--     pause and end, and core.coupon_problem refuses the creator and the last changer (COUPON_NOT_APPLICABLE).

-- ---------------------------------------------------------------- settings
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
      ('membership_period_days',      ARRAY['membership_period_days'],         'days',    1::bigint, 365::bigint,      30::bigint,      6),
      ('promo_open_budget_max_paise', ARRAY['promo_open_budget_max_paise'],    'paise',   10000::bigint, 10000000000000::bigint, 10000000000::bigint, 7)
    ) AS v(key, path, kind, min_value, max_value, default_value, ord)
$$;

-- The ceiling under a configuration version (default 10 crore rupees; clamped to 100 rupees .. 10,000 crore rupees, the key's bounds).
CREATE FUNCTION core.promo_open_budget_max_at(p_cfg int) RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT GREATEST(10000::bigint, LEAST(core.config_paise(p_cfg, ARRAY['promo_open_budget_max_paise'], 10000000000::bigint),
                                       10000000000000::bigint))
$$;

-- What the running campaigns' budgets add up to (ACTIVE and inside their window; a paused or ended campaign gives nothing away).
CREATE FUNCTION core.promo_running_budget() RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT COALESCE(SUM(pc.budget_paise), 0)::bigint FROM core.promo_campaign pc
   WHERE pc.status = 'ACTIVE' AND (pc.ends_at IS NULL OR pc.ends_at > clock_timestamp())
$$;

-- What the campaigns waiting in the queue to be created would add.
CREATE FUNCTION core.promo_queued_budget() RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT COALESCE(SUM((a.payload ->> 'budgetPaise')::bigint), 0)::bigint FROM audit.pending_action a
   WHERE a.state = 'QUEUED' AND a.action = 'promo_campaign.create'
$$;

-- ---------------------------------------------------------------- who last changed a campaign
ALTER TABLE core.promo_campaign ADD COLUMN changed_by uuid;
-- (guard_promo_campaign, 0111, already lets this column change: it freezes only name, budget, window, creator, action and
-- creation time)

-- ---------------------------------------------------------------- what stops a redemption (0111's, plus the Super Admin rule)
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
    -- 0112: the Super Admin who created or last changed a campaign cannot redeem it
    IF actor = pc.created_by OR actor = pc.changed_by THEN
      RETURN ARRAY['COUPON_NOT_APPLICABLE', 'a Super Admin who created or changed a campaign cannot redeem it'];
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

-- ---------------------------------------------------------------- pricing (0111's core.price_cart, plus the no-discount refusal)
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
      -- 0112: a platform coupon that gives nothing is refused, not redeemed (it would burn the one redemption)
      IF NOT EXISTS (SELECT 1 FROM unnest(dsc) d WHERE d > 0) THEN
        PERFORM core.fail('COUPON_NOT_APPLICABLE', 'coupon gives no discount on this cart');
      END IF;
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

-- ---------------------------------------------------------------- reconciliation (0111's, plus the membership and grant terms)
CREATE OR REPLACE FUNCTION core.reconciliation_identity() RETURNS jsonb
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
  v_mem_sink bigint;
  v_mem_rows bigint;
  v_start_mint bigint;
  v_relief_mint bigint;
  v_start_rows bigint;
  v_relief_rows bigint;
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
  -- 0112: memberships (SINK = the membership records' prices) and the starting and relief grants (MINT = the grant records)
  v_mem_sink := COALESCE((v_sink ->> 'MEMBERSHIP')::bigint, 0);
  SELECT COALESCE(SUM(mb.price_paise), 0) INTO v_mem_rows FROM core.membership mb;
  v_start_mint := COALESCE((v_mint ->> 'STARTER_GRANT')::bigint, 0);
  v_relief_mint := COALESCE((v_mint ->> 'RELIEF_GRANT')::bigint, 0);
  SELECT COALESCE(SUM(g.amount) FILTER (WHERE g.type = 'STARTER'), 0), COALESCE(SUM(g.amount) FILTER (WHERE g.type = 'RELIEF'), 0)
    INTO v_start_rows, v_relief_rows FROM ledger.grant_record g;
  RETURN jsonb_build_object(
    'mintedPaise', m::text, 'mintedByEvent', v_mint,
    'sunkPaise', s::text, 'sunkByEvent', v_sink,
    'walletsPaise', w::text,
    'marketplaceFeesPaise', v_fees::text, 'deliveryFeesPaise', v_deliv::text, 'seedProceedsPaise', v_seed::text,
    'platformMintPaise', v_purchase_mint::text,
    'platformDiscountOrdersPaise', v_pd_ord::text, 'platformDiscountRedemptionsPaise', v_pd_red::text,
    'campaignSpentPaise', v_pd_camp::text,
    'membershipPricesPaise', v_mem_rows::text, 'starterGrantsPaise', v_start_rows::text, 'reliefGrantsPaise', v_relief_rows::text,
    -- every identity at once
    'conserved', m = w + s,
    'purchaseSinkExplained', v_purchase_sink = v_fees + v_deliv + v_seed,
    'platformMintExplained', v_purchase_mint = v_pd_ord AND v_pd_ord = v_pd_red AND v_pd_red = v_pd_camp,
    'membershipExplained', v_mem_sink = v_mem_rows,
    'grantsExplained', v_start_mint = v_start_rows AND v_relief_mint = v_relief_rows,
    'ok', m = w + s AND v_purchase_sink = v_fees + v_deliv + v_seed
          AND v_purchase_mint = v_pd_ord AND v_pd_ord = v_pd_red AND v_pd_red = v_pd_camp
          AND v_mem_sink = v_mem_rows AND v_start_mint = v_start_rows AND v_relief_mint = v_relief_rows);
END $$;

-- ---------------------------------------------------------------- membership quote (0110's, reusing an open quote)
CREATE OR REPLACE FUNCTION core.membership_quote() RETURNS jsonb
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
  reuse   record;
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
  -- 0112: an unexpired OPEN quote of the same configuration version is reused (the actor's advisory lock above makes this
  -- the only writer of the actor's membership quotes); any other open quote is expired
  SELECT cs.id, cs.expires_at INTO reuse
    FROM core.checkout_session cs
   WHERE cs.user_id = actor AND cs.type = 'MEMBERSHIP_PURCHASE' AND cs.state = 'OPEN'
     AND cs.expires_at > clock_timestamp() AND cs.config_version = cfg
   ORDER BY cs.created_at DESC, cs.id DESC
   LIMIT 1
   FOR NO KEY UPDATE;
  IF FOUND THEN
    sid := reuse.id;
    expires := reuse.expires_at;
  END IF;
  UPDATE core.checkout_session cs SET state = 'EXPIRED'
   WHERE cs.user_id = actor AND cs.type = 'MEMBERSHIP_PURCHASE' AND cs.state = 'OPEN' AND cs.id <> sid;
  IF reuse.id IS NULL THEN
    quote := jsonb_build_object('version', 1, 'kind', 'MEMBERSHIP_PURCHASE', 'pricePaise', price::text,
                                'periodDays', period, 'configVersion', cfg);
    INSERT INTO core.checkout_session (id, user_id, type, quote, total_paise, config_version, expires_at)
    VALUES (sid, actor, 'MEMBERSHIP_PURCHASE', quote, price, cfg,
            now() + make_interval(secs => core.membership_setting_at(cfg, 'membership_quote_ttl_seconds')))
    RETURNING expires_at INTO expires;
  END IF;
  SELECT w.available_paise INTO balance FROM ledger.wallet w WHERE w.account_id = acct;
  RETURN jsonb_build_object(
    'sessionId', sid, 'expiresAt', expires, 'pricePaise', price::text, 'periodDays', period,
    'startsAt', win.starts_at, 'endsAt', win.ends_at, 'renewal', win.renewal,
    'balancePaise', COALESCE(balance, 0)::text,
    'balanceAfterPaise', CASE WHEN COALESCE(balance, 0) >= price THEN (balance - price)::text END,
    'sufficient', COALESCE(balance, 0) >= price);
END $$;

-- ---------------------------------------------------------------- propose (0111's, plus the ceiling at proposal)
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
    -- 0112: the faucet ceiling, on running campaigns plus those waiting to be created plus this one (the global campaign lock
    -- taken above serialises every proposal and every run)
    IF core.promo_running_budget() + core.promo_queued_budget() + (v_payload ->> 'budgetPaise')::bigint
       > core.promo_open_budget_max_at(core.current_config_id()) THEN
      PERFORM core.fail('CONFIG_VALUE_INVALID', format('running and waiting campaigns may give away at most %s paise in all',
                                                       core.promo_open_budget_max_at(core.current_config_id())));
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

-- ---------------------------------------------------------------- execute: create (0111's, plus the ceiling at run)
CREATE OR REPLACE FUNCTION core.admin_action_apply_promo_create(p_action uuid, p_payload jsonb, p_requested_by uuid, p_reason text)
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
  -- 0112: the faucet ceiling, judged again on what is running now (others waiting are judged when they run)
  IF core.promo_running_budget() + (p_payload ->> 'budgetPaise')::bigint
     > core.promo_open_budget_max_at(core.current_config_id()) THEN
    PERFORM core.fail('CONFIG_VALUE_INVALID', 'running campaigns may not give away more than the ceiling in all');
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

-- ---------------------------------------------------------------- execute: pause and end (0111's, recording who changed it)
CREATE OR REPLACE FUNCTION core.admin_action_apply_promo_status(p_action uuid, p_kind text, p_payload jsonb, p_requested_by uuid, p_reason text)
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
  UPDATE core.promo_campaign SET status = v_to, changed_by = p_requested_by WHERE id = v_id;   -- 0112: who last changed it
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

-- ---------------------------------------------------------------- the console's read (0111's, plus the ceiling and what is open)
CREATE OR REPLACE FUNCTION core.admin_promotions() RETURNS jsonb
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
    'openBudgetMaxPaise', core.promo_open_budget_max_at(core.current_config_id())::text,
    'openBudgetPaise', (core.promo_running_budget() + core.promo_queued_budget())::text,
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

-- ---------------------------------------------------------------- privileges
REVOKE ALL ON FUNCTION
  core.promo_open_budget_max_at(int), core.promo_running_budget(), core.promo_queued_budget()
  FROM PUBLIC, anon, authenticated, app_web, app_pay, app_jobs, npc_worker, research_ro;
-- (every function re-created above keeps the privileges it already had)
