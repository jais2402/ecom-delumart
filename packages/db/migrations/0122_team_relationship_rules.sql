-- The relationship rules extended to the shop team (PRD R6.3 "Owners, current workers and excluded
-- former workers cannot redeem their own company's coupon (same relationship rules as buying, §7.14)";
-- US-41 "The owner and current workers cannot redeem it"; decisions.md #21).
--
-- A PARTY of a company is its owner, a current worker and an excluded former worker (anyone who ever
-- accepted a place on its team, 0121). Wherever a rule named the owner, it now names a party, through
-- the one function core.is_company_party. Each function below is re-created from its LATEST definition
-- (named in its comment) with that one condition changed:
--   core.company_party_ids   (0039)  reports, blocks, brand progress: the people on the selling side
--   core.cart_add_problem, core.cart_json   (0028)   a party cannot put the company's product in a cart
--   core.resolve_cart        (0040)  the quote refuses SELF_PURCHASE for a party (the base refuses the owner)
--   core.coupon_problem      (0112)  COUPON_NOT_APPLICABLE for a party, at the quote and at pay
--   core.review_ineligibility (0078) a party cannot review the company's product
-- and two structural backstops that hold whoever writes (a worker accepted between the quote and the pay):
--   core.refuse_party_purchase  BEFORE INSERT on core.seller_order: SELF_PURCHASE (the owner is refused as
--                               before by the pay function and by core.assert_order_group)
--   core.refuse_party_redemption BEFORE INSERT on core.coupon_redemption: COUPON_NOT_APPLICABLE
-- Accepting an invitation takes the company row (#4) and the purchase holds it FOR SHARE, so a purchase
-- and an acceptance cannot interleave: the trigger sees the committed membership.

-- ---------------------------------------------------------------- the people on the selling side (0039)
CREATE OR REPLACE FUNCTION core.company_party_ids(p_company uuid) RETURNS uuid[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT COALESCE(array_agg(DISTINCT u), '{}'::uuid[])
    FROM (SELECT c.owner_user_id AS u FROM core.company c WHERE c.id = p_company
          UNION
          SELECT m.user_id FROM core.team_member m WHERE m.company_id = p_company AND m.accepted_at IS NOT NULL) x
$$;

CREATE OR REPLACE FUNCTION core.cart_json(actor uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT jsonb_build_object('lines', COALESCE(jsonb_agg(jsonb_build_object(
           'productId', p.id,
           'versionId', v.id,
           'name', v.name,
           'hook', v.hook,
           'altText', v.alt_text,
           'templateId', v.template_id,
           'pricePaise', v.price_paise::text,
           'category', p.category,
           'sellerKey', COALESCE(p.company_id::text, 'SEED'),
           'sellerName', core.seller_display_name(p.company_id),
           'available', x.published AND x.in_stock,
           'offersExpress', p.offers_express,
           'zapAvailable', CASE WHEN p.company_id IS NULL THEN p.zap_flag
                                ELSE EXISTS (SELECT 1 FROM core.inventory_unit u
                                               JOIN core.warehouse w ON w.id = u.warehouse_id
                                              WHERE u.product_id = p.id AND u.state = 'AVAILABLE' AND w.zap_hub) END,
           'freeStandardDelivery', p.free_standard_delivery,
           'issue', CASE WHEN NOT x.published THEN 'UNAVAILABLE'
                         WHEN x.owned THEN 'ALREADY_OWNED'
                         WHEN x.own_company THEN 'SELF_PURCHASE'
                         WHEN NOT x.in_stock THEN 'SOLD_OUT' END,
           'addedAt', cl.added_at)
         ORDER BY cl.added_at, cl.product_id), '[]'::jsonb))
    FROM core.cart_line cl
    JOIN core.product p ON p.id = cl.product_id
    -- the current version; a product without one shows its latest (versions are immutable)
    CROSS JOIN LATERAL (SELECT pv.* FROM core.product_version pv WHERE pv.product_id = p.id
                         ORDER BY (pv.id = p.current_version_id) DESC, pv.revision DESC LIMIT 1) v
    CROSS JOIN LATERAL (SELECT p.status = 'PUBLISHED' AND p.current_version_id IS NOT NULL AS published,
                               p.inventory_mode = 'UNLIMITED_SEED' OR p.available_units > 0 AS in_stock,
                               EXISTS (SELECT 1 FROM core.ownership o
                                        WHERE o.user_id = actor AND o.product_id = p.id) AS owned,
                               core.is_company_party(p.company_id, actor) AS own_company) x
   WHERE cl.user_id = actor
$$;

CREATE OR REPLACE FUNCTION core.cart_add_problem(actor uuid, p_product_id uuid) RETURNS text[]
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM core.product p JOIN core.product_version v ON v.id = p.current_version_id
                  WHERE p.id = p_product_id AND v.product_id = p.id AND p.status = 'PUBLISHED') THEN
    RETURN ARRAY['PRODUCT_UNAVAILABLE', 'that product is not available'];
  END IF;
  IF EXISTS (SELECT 1 FROM core.ownership o WHERE o.user_id = actor AND o.product_id = p_product_id) THEN
    RETURN ARRAY['ALREADY_OWNED', 'you already own that product'];
  END IF;
  IF EXISTS (SELECT 1 FROM core.product p
              WHERE p.id = p_product_id AND p.company_id IS NOT NULL AND core.is_company_party(p.company_id, actor)) THEN
    RETURN ARRAY['SELF_PURCHASE', 'you cannot buy from your own company'];
  END IF;
  IF (SELECT count(*) FROM core.cart_line cl WHERE cl.user_id = actor)
     >= core.config_int(core.current_config_id(), ARRAY['cart_max_lines'], 20) THEN
    RETURN ARRAY['CART_FULL', 'your cart is full'];
  END IF;
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION core.review_ineligibility(p_actor uuid, p_product uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT CASE
    WHEN NOT EXISTS (SELECT 1 FROM core.product p
                      WHERE p.id = p_product AND p.status = 'PUBLISHED' AND p.current_version_id IS NOT NULL)
      THEN 'UNAVAILABLE'
    WHEN NOT EXISTS (SELECT 1 FROM core.user_profile up WHERE up.id = p_actor AND up.status = 'ACTIVE')
      THEN 'ACCOUNT'
    WHEN EXISTS (SELECT 1 FROM core.product p
                  WHERE p.id = p_product AND p.company_id IS NOT NULL AND core.is_company_party(p.company_id, p_actor))
      THEN 'SELLER'
    WHEN NOT EXISTS (SELECT 1 FROM core.ownership o
                      WHERE o.user_id = p_actor AND o.product_id = p_product AND o.state = 'ACTIVE')
      THEN 'NOT_OWNER'
  END
$$;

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
  -- 0122: the owner, a current worker and an excluded former worker (PRD R6.3)
  IF owners ->> c.company_id::text = actor::text OR core.is_company_party(c.company_id, actor) THEN
    RETURN ARRAY['COUPON_NOT_APPLICABLE', 'the owner and the team of a company cannot redeem its coupon'];
  END IF;
  IF EXISTS (SELECT 1 FROM core.coupon_redemption r WHERE r.coupon_id = c.id AND r.user_id = actor) THEN
    RETURN ARRAY['COUPON_NOT_APPLICABLE', 'coupon already redeemed by this buyer'];
  END IF;
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION core.resolve_cart(actor uuid, choices jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  resolved jsonb := core.resolve_cart_base(actor, choices);
BEGIN
  IF resolved ? 'error' THEN
    RETURN resolved;
  END IF;
  -- 0122: a worker or an excluded former worker is a party of the company like its owner (the base refuses the owner)
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(resolved #> '{inputs,lines}') l
              WHERE core.is_uuid(l ->> 'companyId') AND core.is_company_party((l ->> 'companyId')::uuid, actor)) THEN
    RETURN core.err('SELF_PURCHASE', 'you cannot buy from your own company');
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(resolved #> '{inputs,lines}') l
              WHERE core.is_uuid(l ->> 'companyId') AND core.purchase_blocked(actor, (l ->> 'companyId')::uuid)) THEN
    RETURN core.err('PRODUCT_UNAVAILABLE', 'a product is not available');
  END IF;
  RETURN resolved;
END $$;

-- ---------------------------------------------------------------- the backstops
CREATE FUNCTION core.refuse_party_purchase() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NEW.company_id IS NOT NULL AND core.is_company_party(NEW.company_id, NEW.buyer_user_id) THEN
    PERFORM core.fail('SELF_PURCHASE', 'you cannot buy from your own company');
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER refuse_party BEFORE INSERT ON core.seller_order
  FOR EACH ROW EXECUTE FUNCTION core.refuse_party_purchase();

CREATE FUNCTION core.refuse_party_redemption() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM core.coupon cp
              WHERE cp.id = NEW.coupon_id AND cp.company_id IS NOT NULL AND core.is_company_party(cp.company_id, NEW.user_id)) THEN
    PERFORM core.fail('COUPON_NOT_APPLICABLE', 'the owner and the team of a company cannot redeem its coupon');
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER refuse_party BEFORE INSERT ON core.coupon_redemption
  FOR EACH ROW EXECUTE FUNCTION core.refuse_party_redemption();

REVOKE ALL ON FUNCTION core.company_party_ids(uuid), core.cart_json(uuid), core.cart_add_problem(uuid, uuid),
  core.review_ineligibility(uuid, uuid), core.coupon_problem(uuid, uuid, jsonb), core.resolve_cart(uuid, jsonb),
  core.refuse_party_purchase(), core.refuse_party_redemption() FROM PUBLIC;
