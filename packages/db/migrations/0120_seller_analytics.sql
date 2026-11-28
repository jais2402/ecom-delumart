-- Seller analytics and exports (PRD R8 Analytics row, R1 row 6, decisions.md #20).
--
-- The owner of a company (and only the owner: a worker has no access, R8) gets
--   core.my_seller_analytics(p_days)  coupon performance and delivery-speed mix for a period,
--   core.my_earnings_export(p_days)   the daily earnings rows, for a CSV,
--   core.my_orders_export(p_days)     the seller orders of the period, for a CSV.
--
-- Seller privacy rules already in force (0051, 0053, 0060, 0061, 0077) are kept and tightened:
--   * Whole reporting days only. The period is the last `p_days` COMPLETE local days (Asia/Kolkata):
--     it ends at midnight, so today is never in it. Nothing in these reads can be used to time a
--     sale (the minute delay of core.seller_visible_before() is also applied as a backstop).
--   * No buyer identity: no user id, no buyer count, no distinct-buyer figure. Orders are named by
--     their random reference (0055) and dated to the day, never to the minute.
--   * Minimum cell size: a coupon or a delivery speed with fewer than `seller_analytics_min_cell`
--     (default 5, never below 5, like analytics.cell_min_count of 0061) orders in the period shows
--     no figure at all (`suppressed: true`), and when exactly one cell of a table is suppressed the
--     smallest other cell with orders is suppressed with it, so the figure cannot be recovered by
--     subtracting from a total the seller already sees. A private coupon given to one person
--     therefore never shows that person's order.
--   * Same source and status rules as the earnings views: completed orders of PLAYER buyers; staff
--     test orders are not counted.
-- Configuration: `seller_analytics_min_cell` (5), `seller_export_rows_max` (5000); the longest
-- period is the existing `earnings_period_days_max` (90).

CREATE FUNCTION core.seller_analytics_min_cell() RETURNS int
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT LEAST(GREATEST(core.config_int(core.current_config_id(), ARRAY['seller_analytics_min_cell'], 5), 5), 1000)::int
$$;

CREATE FUNCTION core.seller_export_rows_max() RETURNS int
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT LEAST(GREATEST(core.config_int(core.current_config_id(), ARRAY['seller_export_rows_max'], 5000), 100), 20000)::int
$$;

-- The window of `p_days` complete local days ending at the last local midnight: [from, to).
CREATE FUNCTION core.seller_report_window(p_company uuid, p_days int)
RETURNS TABLE (days int, from_day date, to_day date, from_ts timestamptz, to_ts timestamptz, tz text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_days  int;
  v_tz    text := core.company_time_zone(p_company);
  v_today date;
BEGIN
  IF p_days IS NOT NULL AND p_days < 1 THEN
    PERFORM core.fail('VALIDATION_FAILED', 'the period is at least one day');
  END IF;
  v_days := LEAST(COALESCE(p_days, 7), core.config_int(core.current_config_id(), ARRAY['earnings_period_days_max'], 90)::int);
  v_today := (clock_timestamp() AT TIME ZONE v_tz)::date;
  days := v_days;
  from_day := v_today - v_days;
  to_day := v_today;                                   -- exclusive: today is not reported
  from_ts := from_day::timestamp AT TIME ZONE v_tz;
  to_ts := LEAST(to_day::timestamp AT TIME ZONE v_tz, core.seller_visible_before());
  tz := v_tz;
  RETURN NEXT;
END $$;

-- ---------------------------------------------------------------- analytics
CREATE FUNCTION core.my_seller_analytics(p_days int DEFAULT 7) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_company uuid := core.merchant_company();
  v_k       int := core.seller_analytics_min_cell();
  w         record;
  v_coupons jsonb;
  v_speeds  jsonb;
BEGIN
  SELECT * INTO w FROM core.seller_report_window(v_company, p_days);

  -- coupon performance: one row per merchant coupon of the company
  WITH cells AS (
    SELECT cp.id, cp.code_normalised AS code, cp.kind, cp.is_public, cp.status,
           count(so.id) AS n,
           COALESCE(SUM(r.discount_paise), 0) AS discount,
           COALESCE(SUM(so.list_paise - so.seller_discount_paise), 0) AS revenue
      FROM core.coupon cp
      LEFT JOIN core.coupon_redemption r ON r.coupon_id = cp.id
      LEFT JOIN core.order_group g ON g.id = r.order_group_id AND g.buyer_source = 'PLAYER'
                                  AND g.created_at >= w.from_ts AND g.created_at < w.to_ts
      LEFT JOIN core.seller_order so ON so.order_group_id = g.id AND so.company_id = cp.company_id
                                    AND so.status = 'COMPLETED'
     WHERE cp.company_id = v_company AND cp.scope = 'MERCHANT'
     GROUP BY cp.id),
  small AS (SELECT count(*) AS n FROM cells WHERE n > 0 AND n < v_k),
  second AS (SELECT c.id FROM cells c WHERE c.n >= v_k ORDER BY c.n, c.id LIMIT 1),
  shown AS (
    SELECT c.*, (c.n > 0 AND c.n < v_k)
                OR ((SELECT n FROM small) = 1 AND c.id = (SELECT id FROM second)) AS hidden
      FROM cells c)
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'couponId', s.id, 'code', s.code, 'kind', s.kind, 'isPublic', s.is_public, 'status', s.status,
           'suppressed', s.hidden,
           'redemptions', CASE WHEN s.hidden THEN NULL ELSE s.n END,
           'orders', CASE WHEN s.hidden THEN NULL ELSE s.n END,
           'discountGivenPaise', CASE WHEN s.hidden THEN NULL ELSE s.discount::text END,
           'revenuePaise', CASE WHEN s.hidden THEN NULL ELSE s.revenue::text END) ORDER BY s.id DESC), '[]'::jsonb)
    INTO v_coupons FROM shown s;

  -- delivery-speed mix: the three speeds, always all three
  WITH cells AS (
    SELECT sp.speed, COALESCE(x.n, 0) AS n, COALESCE(x.revenue, 0) AS revenue
      FROM (VALUES ('STANDARD'), ('EXPRESS'), ('ZAP')) sp(speed)
      LEFT JOIN (
        SELECT sh.speed, count(*) AS n, SUM(so.list_paise - so.seller_discount_paise) AS revenue
          FROM core.seller_order so
          JOIN core.shipment sh ON sh.seller_order_id = so.id
          JOIN core.order_group g ON g.id = so.order_group_id
         WHERE so.company_id = v_company AND so.status = 'COMPLETED' AND g.buyer_source = 'PLAYER'
           AND g.created_at >= w.from_ts AND g.created_at < w.to_ts
         GROUP BY sh.speed) x ON x.speed = sp.speed),
  small AS (SELECT count(*) AS n FROM cells WHERE n > 0 AND n < v_k),
  second AS (SELECT c.speed FROM cells c WHERE c.n >= v_k ORDER BY c.n, c.speed LIMIT 1),
  shown AS (
    SELECT c.*, (c.n > 0 AND c.n < v_k)
                OR ((SELECT n FROM small) = 1 AND c.speed = (SELECT speed FROM second)) AS hidden
      FROM cells c)
  SELECT jsonb_agg(jsonb_build_object(
           'speed', s.speed, 'suppressed', s.hidden,
           'orders', CASE WHEN s.hidden THEN NULL ELSE s.n END,
           'revenuePaise', CASE WHEN s.hidden THEN NULL ELSE s.revenue::text END)
           ORDER BY CASE s.speed WHEN 'STANDARD' THEN 1 WHEN 'EXPRESS' THEN 2 ELSE 3 END)
    INTO v_speeds FROM shown s;

  RETURN jsonb_build_object(
    'periodDays', w.days, 'from', w.from_day, 'to', w.to_day - 1, 'timeZone', w.tz,
    'minCell', v_k, 'coupons', v_coupons, 'speedMix', v_speeds);
END $$;

-- ---------------------------------------------------------------- exports
CREATE FUNCTION core.my_earnings_export(p_days int DEFAULT 7) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_company uuid := core.merchant_company();
  w         record;
  v_rows    jsonb;
BEGIN
  SELECT * INTO w FROM core.seller_report_window(v_company, p_days);
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'date', d.day, 'orders', COALESCE(x.orders, 0),
           'grossPaise', COALESCE(x.gross, 0)::text, 'discountPaise', COALESCE(x.disc, 0)::text,
           'feesPaise', COALESCE(x.fees, 0)::text, 'merchantDeliveryPaise', COALESCE(x.mdel, 0)::text,
           'netPaise', COALESCE(x.net, 0)::text) ORDER BY d.day), '[]'::jsonb)
    INTO v_rows
    FROM generate_series(w.from_day::timestamp, (w.to_day - 1)::timestamp, interval '1 day') AS d0(t)
    CROSS JOIN LATERAL (SELECT d0.t::date AS day) d
    LEFT JOIN (
      SELECT (g.created_at AT TIME ZONE w.tz)::date AS day, count(*) AS orders,
             SUM(so.list_paise - so.seller_discount_paise) AS gross, SUM(so.seller_discount_paise) AS disc,
             SUM(so.fee_paise) AS fees, SUM(so.delivery_fee_seller_paise) AS mdel,
             SUM(core.seller_order_credit(so.id)) AS net
        FROM core.seller_order so JOIN core.order_group g ON g.id = so.order_group_id
       WHERE so.company_id = v_company AND so.status = 'COMPLETED' AND g.buyer_source = 'PLAYER'
         AND g.created_at >= w.from_ts AND g.created_at < w.to_ts
       GROUP BY 1) x ON x.day = d.day;
  RETURN jsonb_build_object('periodDays', w.days, 'from', w.from_day, 'to', w.to_day - 1, 'timeZone', w.tz,
                            'rows', v_rows);
END $$;

CREATE FUNCTION core.my_orders_export(p_days int DEFAULT 7) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_company uuid := core.merchant_company();
  v_max     int := core.seller_export_rows_max();
  w         record;
  v_rows    jsonb;
  v_n       bigint;
BEGIN
  SELECT * INTO w FROM core.seller_report_window(v_company, p_days);
  SELECT count(*) INTO v_n
    FROM core.seller_order so JOIN core.order_group g ON g.id = so.order_group_id
   WHERE so.company_id = v_company AND so.status = 'COMPLETED' AND g.buyer_source = 'PLAYER'
     AND g.created_at >= w.from_ts AND g.created_at < w.to_ts
     AND EXISTS (SELECT 1 FROM core.seller_order_ref r WHERE r.seller_order_id = so.id);
  -- ordered by day and then by the random reference: the order within a day says nothing about time
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'orderRef', t.ref, 'date', t.day, 'status', t.status,
           'speed', t.speed, 'couponCode', t.coupon,
           'listPaise', t.list_paise::text, 'discountPaise', t.disc::text,
           'grossPaise', (t.list_paise - t.disc)::text, 'feePaise', t.fee::text,
           'deliveryFeeBuyerPaise', t.dbuyer::text, 'deliveryFeeSellerPaise', t.dseller::text,
           'netPaise', t.net::text) ORDER BY t.day, t.ref), '[]'::jsonb)
    INTO v_rows
    FROM (SELECT r.reference AS ref, (g.created_at AT TIME ZONE w.tz)::date AS day, so.status,
                 (SELECT sh.speed FROM core.shipment sh WHERE sh.seller_order_id = so.id) AS speed,
                 (SELECT CASE WHEN cp.is_public THEN cp.code_normalised END
                    FROM core.coupon_redemption cr JOIN core.coupon cp ON cp.id = cr.coupon_id
                   WHERE cr.order_group_id = so.order_group_id AND cp.company_id = so.company_id
                   ORDER BY cp.id LIMIT 1) AS coupon,
                 so.list_paise, so.seller_discount_paise AS disc, so.fee_paise AS fee,
                 so.delivery_fee_buyer_paise AS dbuyer, so.delivery_fee_seller_paise AS dseller,
                 core.seller_order_credit(so.id) AS net
            FROM core.seller_order so
            JOIN core.order_group g ON g.id = so.order_group_id
            JOIN core.seller_order_ref r ON r.seller_order_id = so.id
           WHERE so.company_id = v_company AND so.status = 'COMPLETED' AND g.buyer_source = 'PLAYER'
             AND g.created_at >= w.from_ts AND g.created_at < w.to_ts
           ORDER BY (g.created_at AT TIME ZONE w.tz)::date, r.reference
           LIMIT v_max) t;
  RETURN jsonb_build_object('periodDays', w.days, 'from', w.from_day, 'to', w.to_day - 1, 'timeZone', w.tz,
                            'rows', v_rows, 'truncated', v_n > v_max);
END $$;

-- ---------------------------------------------------------------- privileges
REVOKE ALL ON FUNCTION core.seller_analytics_min_cell(), core.seller_export_rows_max(),
  core.seller_report_window(uuid, int), core.my_seller_analytics(int), core.my_earnings_export(int),
  core.my_orders_export(int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.my_seller_analytics(int), core.my_earnings_export(int),
  core.my_orders_export(int) TO app_web;
