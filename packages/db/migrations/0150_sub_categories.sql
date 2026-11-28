-- Sub-categories of the six departments (wave 2; docs/decisions.md #27).
--
--  * core.sub_category: 3 to 5 per department, in display order, exactly one of them the
--    department's "More <department>" default. Reference data written only by the owner (this
--    migration); mirrors SUB_CATEGORIES in packages/core/src/catalog (a database test checks they
--    agree). The department rows are inserted here too when missing (the seed loader keeps their
--    names and blurbs), because a sub-category names its department by foreign key.
--  * core.product.sub_category: a product belongs to exactly one sub-category OF ITS OWN department:
--    a composite foreign key (category, sub_category) -> core.sub_category, so a pair that does not
--    exist cannot be stored by anyone. A product without a pick, or whose department changes under a
--    pick of another department, is put in the department's default by a trigger. Existing products
--    are backfilled: platform seed products by the keyword rule (core.seed_sub_category, the same
--    rule as seedSubCategory in core; ASCII lower case only, so no locale changes an answer), every
--    other product into its department's default.
--  * core.product_set_sub_category(product, slug): the OWNER's studio command (a worker or a
--    stranger is refused like every owner command: core.listing_studio finds the company by owner).
--    It takes the studio locks of LLD §4 (company #4, warehouses #5, product #6) and refuses a slug of
--    another department with VALIDATION_FAILED. A sub-category is a choice from a fixed list, so it is
--    not screened and needs no moderation; it never changes a price, stock or money.
--  * Public reads: core.catalog_products, core.catalog_product and core.store_products (0043) are
--    re-created with two more columns (sub_category_slug, sub_category_name); catalog_products takes
--    an optional fourth argument, the sub-category to filter by (a three-argument call is unchanged).
--    core.catalog_departments() lists the departments with their sub-categories and how many
--    published products each holds: the same set the public catalogue lists at that moment, so the
--    counts say nothing the catalogue does not; no time is returned.
--  * core.listing_json (0084) is re-created with one more key, subCategory.

-- ---------------------------------------------------------------- reference data
CREATE TABLE core.sub_category (
  category_slug text NOT NULL REFERENCES core.category (slug),
  slug          text NOT NULL CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND char_length(slug) <= 40),
  name          text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60),
  position      int  NOT NULL CHECK (position BETWEEN 1 AND 20),
  is_default    boolean NOT NULL DEFAULT false,
  keywords      text[] NOT NULL DEFAULT '{}',
  PRIMARY KEY (category_slug, slug),
  UNIQUE (category_slug, position),
  CHECK (NOT is_default OR cardinality(keywords) = 0)
);
CREATE UNIQUE INDEX sub_category_one_default ON core.sub_category (category_slug) WHERE is_default;

ALTER TABLE core.sub_category ENABLE ROW LEVEL SECURITY;
CREATE POLICY owner_only ON core.sub_category USING (false) WITH CHECK (false);
REVOKE ALL ON core.sub_category FROM PUBLIC, anon, authenticated, app_web, app_pay, app_jobs, npc_worker, research_ro;

INSERT INTO core.category (slug, name, blurb) VALUES
  ('impossible-tech', 'Impossible Tech', 'Gadgets that bend the laws of physics, politely and with a warranty card.'),
  ('absurd-luxury', 'Absurd Luxury', 'Extravagant things nobody needs and everybody would like to own.'),
  ('everyday-magic', 'Everyday Magic', 'Ordinary household problems, solved by things that should not exist.'),
  ('imaginary-experiences', 'Imaginary Experiences', 'Trips, shows and moments that happen only in your head, mostly on trains.'),
  ('food-fantasies', 'Food Fantasies', 'Snacks and feasts from a kitchen that runs entirely on imagination.'),
  ('cosmic-collectibles', 'Cosmic Collectibles', 'Pieces of the sky, the moon and a few stars, lovingly catalogued.')
ON CONFLICT (slug) DO NOTHING;

INSERT INTO core.sub_category (category_slug, slug, name, position, is_default, keywords) VALUES
  ('impossible-tech', 'smart-home', 'Smart Home', 1, false, ARRAY['fan', 'clock', 'butler', 'cactus', 'tiffin', 'lamp', 'home']),
  ('impossible-tech', 'weather-machines', 'Weather Machines', 2, false, ARRAY['weather', 'forecast', 'rain', 'cloud']),
  ('impossible-tech', 'getting-around', 'Getting Around', 3, false, ARRAY['rickshaw', 'teleport', 'hover', 'scooter']),
  ('impossible-tech', 'signals-and-networks', 'Signals and Networks', 4, false, ARRAY['internet', 'wifi', 'signal', 'router', 'network']),
  ('impossible-tech', 'more-impossible-tech', 'More Impossible Tech', 5, true, '{}'),
  ('absurd-luxury', 'grand-rides', 'Grand Rides', 1, false, ARRAY['kite', 'limousine', 'yacht', 'carriage', 'jet']),
  ('absurd-luxury', 'dream-homes', 'Dream Homes', 2, false, ARRAY['palace', 'penthouse', 'island', 'bungalow', 'mansion', 'castle', 'villa']),
  ('absurd-luxury', 'pampered-pets', 'Pampered Pets', 3, false, ARRAY['cat', 'pigeon', 'dog', 'pet', 'parrot']),
  ('absurd-luxury', 'finery', 'Finery', 4, false, ARRAY['gold', 'silk', 'velvet', 'diamond', 'bathrobe', 'robe', 'strainer']),
  ('absurd-luxury', 'more-absurd-luxury', 'More Absurd Luxury', 5, true, '{}'),
  ('everyday-magic', 'household-helpers', 'Household Helpers', 1, false, ARRAY['laundry', 'wardrobe', 'sock', 'key', 'basket', 'door', 'broom']),
  ('everyday-magic', 'kitchen-charms', 'Kitchen Charms', 2, false, ARRAY['kitchen', 'chai', 'spoon', 'kettle']),
  ('everyday-magic', 'weather-at-home', 'Weather at Home', 3, false, ARRAY['monsoon', 'umbrella', 'rain', 'breeze']),
  ('everyday-magic', 'time-and-moments', 'Time and Moments', 4, false, ARRAY['weekend', 'moment', 'time', 'second']),
  ('everyday-magic', 'more-everyday-magic', 'More Everyday Magic', 5, true, '{}'),
  ('imaginary-experiences', 'journeys', 'Journeys', 1, false, ARRAY['train', 'holiday', 'hill', 'carpet', 'ride', 'trip', 'cloud', 'sunrise']),
  ('imaginary-experiences', 'shows-and-events', 'Shows and Events', 2, false, ARRAY['concert', 'cricket', 'festival', 'match', 'show', 'seat']),
  ('imaginary-experiences', 'more-imaginary-experiences', 'More Imaginary Experiences', 3, true, '{}'),
  ('food-fantasies', 'street-food', 'Street Food', 1, false, ARRAY['samosa', 'pani', 'puri', 'dosa', 'chaat', 'vada']),
  ('food-fantasies', 'sweets-and-desserts', 'Sweets and Desserts', 2, false, ARRAY['laddoo', 'ice', 'dessert', 'mango', 'sweet', 'cake']),
  ('food-fantasies', 'chai-and-drinks', 'Chai and Drinks', 3, false, ARRAY['chai', 'lassi', 'coffee', 'juice', 'drink']),
  ('food-fantasies', 'feasts-and-meals', 'Feasts and Meals', 4, false, ARRAY['breakfast', 'biryani', 'restaurant', 'lunch', 'dinner', 'feast', 'thali']),
  ('food-fantasies', 'more-food-fantasies', 'More Food Fantasies', 5, true, '{}'),
  ('cosmic-collectibles', 'stars-and-comets', 'Stars and Comets', 1, false, ARRAY['star', 'comet', 'constellation']),
  ('cosmic-collectibles', 'planets-and-moons', 'Planets and Moons', 2, false, ARRAY['planet', 'moon', 'asteroid', 'crater']),
  ('cosmic-collectibles', 'galaxies-and-nebulae', 'Galaxies and Nebulae', 3, false, ARRAY['galax', 'nebula']),
  ('cosmic-collectibles', 'cosmic-home', 'Cosmic Home', 4, false, ARRAY['lamp', 'scarf', 'globe', 'solar', 'flare']),
  ('cosmic-collectibles', 'more-cosmic-collectibles', 'More Cosmic Collectibles', 5, true, '{}');

-- ---------------------------------------------------------------- rules
-- The department's default sub-category, or NULL for a department that has none.
CREATE FUNCTION core.default_sub_category(p_category text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT s.slug FROM core.sub_category s WHERE s.category_slug = p_category AND s.is_default
$$;

-- Seed placement (seedSubCategory in core): the first sub-category in position order with a keyword
-- that begins a word of the name; words are runs of a-z and 0-9 after lowering A-Z only.
CREATE FUNCTION core.seed_sub_category(p_category text, p_name text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT COALESCE(
    (SELECT s.slug
       FROM core.sub_category s
      WHERE s.category_slug = p_category
        AND EXISTS (SELECT 1
                      FROM unnest(s.keywords) kw,
                           regexp_split_to_table(translate(COALESCE(p_name, ''), 'ABCDEFGHIJKLMNOPQRSTUVWXYZ',
                                                           'abcdefghijklmnopqrstuvwxyz'), '[^a-z0-9]+') w
                     WHERE w <> '' AND left(w, char_length(kw)) = kw)
      ORDER BY s.position
      LIMIT 1),
    core.default_sub_category(p_category))
$$;

-- A product without a pick, or whose department changed under a pick of another department, goes to
-- its department's default (NULL when the department has no sub-categories). An explicit pair that
-- does not exist is left for the foreign key to refuse.
CREATE FUNCTION core.product_sub_category_default() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NEW.sub_category IS NULL
     OR (TG_OP = 'UPDATE' AND NEW.category IS DISTINCT FROM OLD.category
         AND NEW.sub_category IS NOT DISTINCT FROM OLD.sub_category
         AND NOT EXISTS (SELECT 1 FROM core.sub_category s
                          WHERE s.category_slug = NEW.category AND s.slug = NEW.sub_category)) THEN
    NEW.sub_category := core.default_sub_category(NEW.category);
  END IF;
  RETURN NEW;
END $$;

ALTER TABLE core.product ADD COLUMN sub_category text;
CREATE TRIGGER sub_category_default BEFORE INSERT OR UPDATE OF category, sub_category ON core.product
  FOR EACH ROW EXECUTE FUNCTION core.product_sub_category_default();

-- backfill: seed products by keyword, every other product into its department's default
UPDATE core.product p
   SET sub_category = CASE WHEN p.seller_type = 'SEED'
                           THEN core.seed_sub_category(p.category, (SELECT v.name FROM core.product_version v
                                                                     WHERE v.id = p.current_version_id))
                           ELSE core.default_sub_category(p.category) END
 WHERE p.sub_category IS NULL;

ALTER TABLE core.product
  ADD CONSTRAINT product_sub_category_fk FOREIGN KEY (category, sub_category)
  REFERENCES core.sub_category (category_slug, slug);
CREATE INDEX product_sub_category ON core.product (category, sub_category) WHERE status = 'PUBLISHED';

-- ---------------------------------------------------------------- the owner's command
CREATE FUNCTION core.product_set_sub_category(p_product uuid, p_sub_category text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET lock_timeout = '2s'
  SET statement_timeout = '5s' AS $$
DECLARE
  v_company core.company := core.listing_studio();
  v_p       core.product := core.listing_own_locked(v_company.id, p_product);
BEGIN
  IF v_p.status = 'ARCHIVED' THEN
    PERFORM core.fail('NOT_EDITABLE', 'an archived listing is not changed');
  END IF;
  IF p_sub_category IS NULL OR NOT EXISTS (SELECT 1 FROM core.sub_category s
                                            WHERE s.category_slug = v_p.category AND s.slug = p_sub_category) THEN
    PERFORM core.fail('VALIDATION_FAILED', 'choose a sub-category of this listing''s category');
  END IF;
  UPDATE core.product p SET sub_category = p_sub_category, updated_at = clock_timestamp()
   WHERE p.id = v_p.id AND p.sub_category IS DISTINCT FROM p_sub_category;
  RETURN core.listing_result(v_p.id);
END $$;

-- ---------------------------------------------------------------- the owner's read (0084, plus subCategory)
CREATE OR REPLACE FUNCTION core.listing_json(p core.product) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT core.listing_json_base(p) || jsonb_build_object('subCategory', p.sub_category) || jsonb_build_object('sale', (
    SELECT jsonb_build_object(
             'active', s.id IS NOT NULL,
             'listPaise', s.list_paise::text,
             'salePaise', s.sale_paise::text,
             'startedAt', s.started_at,
             'referencePaise', core.reference_price(p.id)::text,
             'referenceCeilingPaise', ce.v::text,
             'canShowReference', ce.v IS NOT NULL AND ce.v > r.pmin,
             'rules', jsonb_build_object(
               'referenceMinHours', r.hours,
               'referenceLookbackDays', r.days,
               'priceChangesPerDay', r.cap,
               'priceChangeWindowHours', r.win,
               'changesRemaining', GREATEST(r.cap - (
                  SELECT count(*) FROM core.price_history h
                   WHERE h.product_id = p.id AND h.reason IN ('PRICE_CHANGE', 'SALE_START', 'SALE_CHANGE', 'SALE_END')
                     AND h.changed_at > clock_timestamp() - make_interval(hours => r.win)), 0),
               'priceMinPaise', r.pmin::text,
               'priceMaxPaise', r.pmax::text,
               'freeDeliveryMinPaise', core.min_free_delivery_price(r.cfg)::text))
      FROM (SELECT core.current_config_id() AS cfg) c
      CROSS JOIN LATERAL (SELECT c.cfg AS cfg,
             core.reference_min_hours() AS hours,
             core.reference_lookback_days() AS days,
             core.config_int(c.cfg, ARRAY['price_changes_per_product_per_day'], 20) AS cap,
             core.price_change_window_hours() AS win,
             core.config_paise(c.cfg, ARRAY['price_min_paise'], 10000) AS pmin,
             core.config_paise(c.cfg, ARRAY['price_max_paise'], 100000000000) AS pmax) r
      CROSS JOIN LATERAL (SELECT core.reference_ceiling(p.id) AS v) ce
      LEFT JOIN core.product_sale s ON s.product_id = p.id AND s.ended_at IS NULL))
$$;

-- ---------------------------------------------------------------- public reads (0043, plus the sub-category)
DROP FUNCTION core.catalog_product(uuid);
DROP FUNCTION core.catalog_products(text, uuid, int);
DROP FUNCTION core.store_products(text, uuid, int);

CREATE FUNCTION core.catalog_products(category_slug text, cursor uuid, page_size int, sub_slug text DEFAULT NULL)
RETURNS TABLE (product_id uuid, name text, hook text, description text, alt_text text, price_paise bigint,
               category text, template_id int, seller_name text, available boolean, zap boolean, seller_key text,
               store_handle text, inventory_mode text, stock_band text, edition_issued int, edition_supply int,
               reference_price_paise bigint, sub_category_slug text, sub_category_name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT r.*, core.reference_price(p.id), sc.slug, sc.name
    FROM core.product p
    CROSS JOIN LATERAL core.catalog_row(p) r
    LEFT JOIN core.sub_category sc ON sc.category_slug = p.category AND sc.slug = p.sub_category
   WHERE p.status = 'PUBLISHED' AND p.current_version_id IS NOT NULL
     AND (catalog_products.category_slug IS NULL OR p.category = catalog_products.category_slug)
     AND (catalog_products.sub_slug IS NULL OR p.sub_category = catalog_products.sub_slug)
     AND (catalog_products.cursor IS NULL OR p.id > catalog_products.cursor)
   ORDER BY p.id
   LIMIT core.page_size(catalog_products.page_size)
$$;

CREATE FUNCTION core.catalog_product(id uuid)
RETURNS TABLE (product_id uuid, name text, hook text, description text, alt_text text, price_paise bigint,
               category text, template_id int, seller_name text, available boolean, zap boolean, seller_key text,
               store_handle text, inventory_mode text, stock_band text, edition_issued int, edition_supply int,
               reference_price_paise bigint, sub_category_slug text, sub_category_name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT r.*, core.reference_price(p.id), sc.slug, sc.name
    FROM core.product p
    CROSS JOIN LATERAL core.catalog_row(p) r
    LEFT JOIN core.sub_category sc ON sc.category_slug = p.category AND sc.slug = p.sub_category
   WHERE p.id = catalog_product.id
$$;

CREATE FUNCTION core.store_products(p_handle text, p_cursor uuid, p_page_size int)
RETURNS TABLE (product_id uuid, name text, hook text, description text, alt_text text, price_paise bigint,
               category text, template_id int, seller_name text, available boolean, zap boolean, seller_key text,
               store_handle text, inventory_mode text, stock_band text, edition_issued int, edition_supply int,
               reference_price_paise bigint, sub_category_slug text, sub_category_name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT r.*, core.reference_price(p.id), sc.slug, sc.name
    FROM core.company c
    JOIN core.product p ON p.company_id = c.id
    CROSS JOIN LATERAL core.catalog_row(p) r
    LEFT JOIN core.sub_category sc ON sc.category_slug = p.category AND sc.slug = p.sub_category
   WHERE c.handle IS NOT NULL AND lower(c.handle) = lower(p_handle)
     AND p.status = 'PUBLISHED' AND p.current_version_id IS NOT NULL
     AND (p_cursor IS NULL OR p.id > p_cursor)
   ORDER BY p.id
   LIMIT core.page_size(p_page_size)
$$;

-- Departments in name order, each with its sub-categories in display order and the number of
-- published products (with a current version) in each: the set core.catalog_products lists.
CREATE FUNCTION core.catalog_departments() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'slug', c.slug, 'name', c.name, 'blurb', c.blurb,
           'count', (SELECT count(*) FROM core.product p
                      WHERE p.category = c.slug AND p.status = 'PUBLISHED' AND p.current_version_id IS NOT NULL),
           'subCategories', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                                      'slug', s.slug, 'name', s.name, 'isDefault', s.is_default,
                                      'count', (SELECT count(*) FROM core.product p
                                                 WHERE p.category = c.slug AND p.sub_category = s.slug
                                                   AND p.status = 'PUBLISHED' AND p.current_version_id IS NOT NULL))
                                    ORDER BY s.position), '[]'::jsonb)
                               FROM core.sub_category s WHERE s.category_slug = c.slug))
         ORDER BY c.name, c.slug), '[]'::jsonb)
    FROM core.category c
$$;

-- ---------------------------------------------------------------- privileges
REVOKE ALL ON FUNCTION core.default_sub_category(text), core.seed_sub_category(text, text),
  core.product_sub_category_default(), core.product_set_sub_category(uuid, text),
  core.catalog_products(text, uuid, int, text), core.catalog_product(uuid), core.store_products(text, uuid, int),
  core.catalog_departments()
  FROM PUBLIC, anon, authenticated, app_web, app_pay, app_jobs, npc_worker, research_ro;
GRANT EXECUTE ON FUNCTION core.catalog_products(text, uuid, int, text), core.catalog_product(uuid),
  core.store_products(text, uuid, int), core.catalog_departments(), core.product_set_sub_category(uuid, text)
  TO app_web;
