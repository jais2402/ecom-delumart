-- Review fixes for seller analytics (0120) and the shop team (0121, 0122); decisions.md #23 and #24.
--
-- B1  core.my_seller_analytics summed core.coupon_redemption.discount_paise over EVERY redemption ever made
--     (the redemption join carried no window, status or source), so a coupon's discount climbed the moment
--     someone bought with it today. It now sums the seller discount of the same windowed, completed PLAYER
--     orders the counts use (as the orders export does), so today's purchases change nothing in it.
-- M1  core.company_party_ids goes back to its 0039 meaning, the OWNER (reports, blocks and brand progress
--     name the people who own the company; a worker's block or report is not the owner's). The party rule of
--     0122 (owner, current worker, excluded former worker) stays in core.is_company_party and is used for
--     buying, carting, redeeming and reviewing only. core.company_owner_ids is the explicit name of the
--     owner-only list.
-- M2  Because of M1 a person's purchases from the company before they joined keep counting in brand progress
--     whether or not they later join, and none can happen after (a party cannot buy), so an acceptance
--     changes no figure and reveals no past purchase.
-- M3  core.team_invite answers the same ("SENT") whether or not the person can be invited. A person who
--     cannot be invited (no such handle, the owner, suspended, an owner of a company, already on a team,
--     declined this company within `team_decline_cooldown_days`, or has blocked invitations from it) gets
--     a silent no-op: a core.team_invite_noop row that shows in the owner's waiting list, takes a seat and
--     expires like a real invitation. Every attempt counts toward `team_invites_per_day`. The invitee can
--     decline AND block invitations from a company (core.team_block_inviter) and lift it again.
-- M4  The company insert trigger takes the same per-person lock as core.team_respond ('core.team', person),
--     so accepting a place and registering a company cannot both succeed for one person.
-- M6  core.team_decide_proposal writes an audit row and an outbox event for the SUPERSEDED outcome too
--     (action PRICE_SUPERSEDED); every team function gets statement_timeout 5 s (LLD §4).

CREATE FUNCTION core.team_decline_cooldown_days() RETURNS int
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT LEAST(GREATEST(core.config_int(core.current_config_id(), ARRAY['team_decline_cooldown_days'], 7), 0), 365)::int
$$;

-- ---------------------------------------------------------------- silent no-op invitations
CREATE TABLE core.team_invite_noop (
  id         uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES core.company (id),
  handle     text NOT NULL CHECK (handle ~ '^[a-z0-9-]{3,24}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  CONSTRAINT team_invite_noop_expiry CHECK (expires_at > created_at)
);
CREATE INDEX team_invite_noop_company ON core.team_invite_noop (company_id, created_at);
ALTER TABLE core.team_invite_noop ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON core.team_invite_noop FROM PUBLIC, anon, authenticated, app_web, app_pay, app_jobs, npc_worker, research_ro;
CREATE POLICY owner_only ON core.team_invite_noop USING (false) WITH CHECK (false);
CREATE FUNCTION core.guard_team_invite_noop() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.company_id IS DISTINCT FROM OLD.company_id OR NEW.handle IS DISTINCT FROM OLD.handle
     OR NEW.created_at IS DISTINCT FROM OLD.created_at OR NEW.expires_at IS DISTINCT FROM OLD.expires_at
     OR OLD.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'core.team_invite_noop: only a waiting one may be withdrawn, once' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION core.guard_team_invite_noop() FROM PUBLIC;
CREATE TRIGGER guard BEFORE UPDATE ON core.team_invite_noop FOR EACH ROW EXECUTE FUNCTION core.guard_team_invite_noop();
CREATE TRIGGER no_delete BEFORE DELETE ON core.team_invite_noop FOR EACH ROW EXECUTE FUNCTION core.refuse_delete();
CREATE TRIGGER no_truncate BEFORE TRUNCATE ON core.team_invite_noop FOR EACH STATEMENT EXECUTE FUNCTION core.refuse_delete();

-- A person's block of invitations from a company (the person writes it; lifting it deletes the row).
CREATE TABLE core.team_invite_block (
  user_id    uuid NOT NULL REFERENCES core.user_profile (id),
  company_id uuid NOT NULL REFERENCES core.company (id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (user_id, company_id)
);
ALTER TABLE core.team_invite_block ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON core.team_invite_block FROM PUBLIC, anon, authenticated, app_web, app_pay, app_jobs, npc_worker, research_ro;
CREATE POLICY owner_only ON core.team_invite_block USING (false) WITH CHECK (false);

ALTER TABLE core.team_audit DROP CONSTRAINT team_audit_action_check;
ALTER TABLE core.team_audit ADD CONSTRAINT team_audit_action_check
  CHECK (action IN ('INVITED', 'INVITE_REVOKED', 'ACCEPTED', 'DECLINED', 'REMOVED', 'LEFT', 'DRAFT_ASSIGNED',
                    'DRAFT_UNASSIGNED', 'PRICE_PROPOSED', 'PRICE_WITHDRAWN', 'PRICE_APPROVED', 'PRICE_REJECTED',
                    'PRICE_SUPERSEDED'));

-- ---------------------------------------------------------------- M1: owners for reports, blocks, brand progress
CREATE FUNCTION core.company_owner_ids(p_company uuid) RETURNS uuid[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT COALESCE(array_agg(c.owner_user_id), '{}'::uuid[]) FROM core.company c WHERE c.id = p_company
$$;
-- the callers of 0039, 0040, 0042, 0054, 0060 keep the name; it names the owner again (0122 widened it by mistake)
CREATE OR REPLACE FUNCTION core.company_party_ids(p_company uuid) RETURNS uuid[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT core.company_owner_ids(p_company)
$$;

-- ---------------------------------------------------------------- M4: one person, one place or one company
CREATE OR REPLACE FUNCTION core.guard_company_owner_not_worker() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  -- the same lock core.team_respond takes: an acceptance and a registration of one person are serialised, and the
  -- later of the two sees the earlier one's committed row (READ COMMITTED)
  PERFORM core.lock_actor('core.team', NEW.owner_user_id);
  IF EXISTS (SELECT 1 FROM core.team_member m WHERE m.user_id = NEW.owner_user_id AND m.state = 'ACTIVE') THEN
    PERFORM core.fail('CONFLICT', 'leave your team before registering a company');
  END IF;
  RETURN NEW;
END $$;

-- ---------------------------------------------------------------- B1 (core.my_seller_analytics, from 0120)


CREATE OR REPLACE FUNCTION core.my_seller_analytics(p_days int DEFAULT 7) RETURNS jsonb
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
           COALESCE(SUM(so.seller_discount_paise), 0) AS discount,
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

CREATE OR REPLACE FUNCTION core.my_team() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_company uuid := core.merchant_company();
  v_actor   uuid := core.require_actor();
BEGIN
  RETURN jsonb_build_object(
    'limits', jsonb_build_object(
      'maxMembers', core.team_max_members(),
      'seatsUsed', (SELECT count(*) FROM core.team_member m WHERE m.company_id = v_company
                      AND (m.state = 'ACTIVE' OR (m.state = 'PENDING' AND m.expires_at > clock_timestamp())))
                  + (SELECT count(*) FROM core.team_invite_noop n WHERE n.company_id = v_company
                      AND n.revoked_at IS NULL AND n.expires_at > clock_timestamp()),
      'inviteTtlDays', core.team_invite_ttl_days()),
    'members', COALESCE((SELECT jsonb_agg(jsonb_build_object(
                  'memberId', m.id, 'handle', u.handle, 'since', m.accepted_at,
                  'drafts', COALESCE((SELECT jsonb_agg(jsonb_build_object('productId', p.id, 'name', v.name) ORDER BY p.id DESC)
                                        FROM core.draft_assignment a JOIN core.product p ON p.id = a.product_id
                                        JOIN core.product_version v ON v.id = p.current_version_id
                                       WHERE a.member_id = m.id AND a.ended_at IS NULL), '[]'::jsonb)) ORDER BY m.accepted_at, m.id)
                  FROM core.team_member m JOIN core.user_profile u ON u.id = m.user_id
                 WHERE m.company_id = v_company AND m.state = 'ACTIVE'), '[]'::jsonb),
    'pending', COALESCE((SELECT jsonb_agg(jsonb_build_object(
                  'memberId', x.id, 'handle', x.handle, 'invitedAt', x.at, 'expiresAt', x.exp) ORDER BY x.at DESC, x.id)
                  FROM (SELECT m.id, u.handle, m.invited_at AS at, m.expires_at AS exp
                          FROM core.team_member m JOIN core.user_profile u ON u.id = m.user_id
                         WHERE m.company_id = v_company AND m.state = 'PENDING' AND m.expires_at > clock_timestamp()
                        UNION ALL
                        SELECT n.id, n.handle, n.created_at, n.expires_at FROM core.team_invite_noop n
                         WHERE n.company_id = v_company AND n.revoked_at IS NULL AND n.expires_at > clock_timestamp()) x), '[]'::jsonb),
    'former', COALESCE((SELECT jsonb_agg(jsonb_build_object(
                  'memberId', m.id, 'handle', u.handle, 'state', m.state, 'endedAt', m.ended_at)
                  ORDER BY m.ended_at DESC, m.id)
                  FROM core.team_member m JOIN core.user_profile u ON u.id = m.user_id
                 WHERE m.company_id = v_company AND m.state IN ('REMOVED', 'LEFT')), '[]'::jsonb),
    'proposals', COALESCE((SELECT jsonb_agg(jsonb_build_object(
                  'proposalId', pp.id, 'productId', p.id, 'name', v.name, 'currentPricePaise', v.price_paise::text,
                  'proposedPricePaise', pp.price_paise::text, 'workerHandle', u.handle, 'proposedAt', pp.proposed_at)
                  ORDER BY pp.proposed_at, pp.id)
                  FROM core.price_proposal pp
                  JOIN core.product p ON p.id = pp.product_id
                  JOIN core.product_version v ON v.id = p.current_version_id
                  JOIN core.team_member m ON m.id = pp.member_id
                  JOIN core.user_profile u ON u.id = m.user_id
                 WHERE p.company_id = v_company AND pp.state = 'PENDING' AND p.status = 'DRAFT' AND p.published_at IS NULL), '[]'::jsonb),
    'drafts', COALESCE((SELECT jsonb_agg(jsonb_build_object(
                  'productId', p.id, 'name', v.name, 'pricePaise', v.price_paise::text,
                  'memberId', a.member_id, 'assignedTo', u.handle) ORDER BY p.id DESC)
                  FROM core.product p JOIN core.product_version v ON v.id = p.current_version_id
                  LEFT JOIN core.draft_assignment a ON a.product_id = p.id AND a.ended_at IS NULL
                  LEFT JOIN core.team_member m ON m.id = a.member_id
                  LEFT JOIN core.user_profile u ON u.id = m.user_id
                 WHERE p.company_id = v_company AND p.seller_type = 'USER' AND p.status = 'DRAFT' AND p.published_at IS NULL), '[]'::jsonb),
    'audit', COALESCE((SELECT jsonb_agg(jsonb_build_object(
                  'at', t.at, 'action', t.action, 'byOwner', t.actor_id = v_actor, 'actorHandle', au.handle,
                  'memberId', t.member_id,
                  'memberHandle', CASE WHEN t.action IN ('INVITED', 'INVITE_REVOKED') THEN COALESCE(t.detail ->> 'handle', mu.handle) ELSE mu.handle END, 'productId', t.product_id, 'detail', t.detail)
                  ORDER BY t.id DESC)
                  FROM (SELECT * FROM core.team_audit x WHERE x.company_id = v_company ORDER BY x.id DESC
                         LIMIT core.team_audit_rows()) t
                  JOIN core.user_profile au ON au.id = t.actor_id
                  LEFT JOIN core.team_member m ON m.id = t.member_id
                  LEFT JOIN core.user_profile mu ON mu.id = m.user_id), '[]'::jsonb));
END $$;

CREATE OR REPLACE FUNCTION core.team_decide_proposal(p_proposal uuid, p_approve boolean) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET lock_timeout = '2s' AS $$
DECLARE
  v_company core.company := core.listing_studio();
  v_actor   uuid := core.require_actor();
  v_pp      core.price_proposal;
  v_p       core.product;
BEGIN
  IF p_approve IS NULL THEN
    PERFORM core.fail('VALIDATION_FAILED', 'approve or reject');
  END IF;
  SELECT pp.* INTO v_pp FROM core.price_proposal pp JOIN core.product p ON p.id = pp.product_id
   WHERE pp.id = p_proposal AND p.company_id = v_company.id;
  IF NOT FOUND THEN
    PERFORM core.fail('NOT_FOUND', 'no such proposal');
  END IF;
  v_p := core.listing_own_locked(v_company.id, v_pp.product_id);     -- #4, #5, #6
  SELECT * INTO v_pp FROM core.price_proposal pp WHERE pp.id = p_proposal FOR UPDATE;
  IF v_pp.state <> 'PENDING' THEN
    PERFORM core.fail('CONFLICT', 'that proposal has already been decided');
  END IF;
  IF NOT p_approve THEN
    UPDATE core.price_proposal pp SET state = 'REJECTED', decided_at = clock_timestamp(), decided_by = v_actor WHERE pp.id = v_pp.id;
    PERFORM core.team_record(v_company.id, v_actor, 'PRICE_REJECTED', v_pp.member_id, v_pp.product_id,
                             jsonb_build_object('pricePaise', v_pp.price_paise::text));
    RETURN jsonb_build_object('proposalId', v_pp.id, 'state', 'REJECTED');
  END IF;
  IF v_p.published_at IS NOT NULL OR v_p.status <> 'DRAFT' THEN
    -- the draft went on without this price: it can never be applied to a live listing
    UPDATE core.price_proposal pp SET state = 'SUPERSEDED', decided_at = clock_timestamp(), decided_by = v_actor WHERE pp.id = v_pp.id;
    PERFORM core.team_record(v_company.id, v_actor, 'PRICE_SUPERSEDED', v_pp.member_id, v_pp.product_id,
                             jsonb_build_object('pricePaise', v_pp.price_paise::text));
    RETURN jsonb_build_object('proposalId', v_pp.id, 'state', 'SUPERSEDED');
  END IF;
  PERFORM core.draft_update(v_p.id, NULL, NULL, NULL, NULL, NULL, NULL, v_pp.price_paise, NULL, NULL, NULL, NULL);
  UPDATE core.price_proposal pp SET state = 'APPROVED', decided_at = clock_timestamp(), decided_by = v_actor WHERE pp.id = v_pp.id;
  PERFORM core.team_record(v_company.id, v_actor, 'PRICE_APPROVED', v_pp.member_id, v_pp.product_id,
                           jsonb_build_object('pricePaise', v_pp.price_paise::text));
  RETURN jsonb_build_object('proposalId', v_pp.id, 'state', 'APPROVED', 'pricePaise', v_pp.price_paise::text);
END $$;

-- ---------------------------------------------------------------- M3: the invitation commands
CREATE OR REPLACE FUNCTION core.team_invite(p_handle text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET lock_timeout = '2s' AS $$
DECLARE
  v_actor   uuid := core.require_actor();
  v_company uuid;
  v_handle  text := lower(btrim(COALESCE(p_handle, '')));
  v_user    uuid;
  v_id      uuid := core.uuid_v7();
  v_expires timestamptz;
  v_ok      boolean;
BEGIN
  PERFORM ledger.require_read_committed();
  v_company := core.merchant_company();
  PERFORM core.lock_actor('core.team', v_actor);
  PERFORM 1 FROM core.company c WHERE c.id = v_company FOR NO KEY UPDATE;   -- #4
  IF v_handle !~ '^[a-z0-9-]{3,24}$' THEN
    PERFORM core.fail('VALIDATION_FAILED', 'a handle is 3-24 lowercase letters, digits or hyphens');
  END IF;
  UPDATE core.team_member m SET state = 'EXPIRED', ended_at = clock_timestamp()
   WHERE m.company_id = v_company AND m.state = 'PENDING' AND m.expires_at <= clock_timestamp();
  -- every attempt counts, whether or not it can take effect
  IF (SELECT count(*) FROM core.team_member m WHERE m.company_id = v_company AND m.invited_at > clock_timestamp() - interval '1 day')
     + (SELECT count(*) FROM core.team_invite_noop n WHERE n.company_id = v_company AND n.created_at > clock_timestamp() - interval '1 day')
     >= core.team_invites_per_day() THEN
    PERFORM core.fail('RATE_LIMITED', 'too many invitations today; try again tomorrow');
  END IF;
  SELECT up.id INTO v_user FROM core.user_profile up WHERE lower(up.handle) = v_handle;
  -- the owner's own team and waiting list: the answer says nothing about anyone else
  IF v_user IS NOT NULL AND EXISTS (SELECT 1 FROM core.team_member m WHERE m.company_id = v_company AND m.user_id = v_user AND m.state = 'ACTIVE') THEN
    PERFORM core.fail('CONFLICT', 'that person is already on your team');
  END IF;
  IF EXISTS (SELECT 1 FROM core.team_invite_noop n WHERE n.company_id = v_company AND n.handle = v_handle
              AND n.revoked_at IS NULL AND n.expires_at > clock_timestamp())
     OR (v_user IS NOT NULL AND EXISTS (SELECT 1 FROM core.team_member m WHERE m.company_id = v_company AND m.user_id = v_user AND m.state = 'PENDING')) THEN
    PERFORM core.fail('CONFLICT', 'that person already has an invitation from you');
  END IF;
  IF (SELECT count(*) FROM core.team_member m WHERE m.company_id = v_company
         AND (m.state = 'ACTIVE' OR (m.state = 'PENDING' AND m.expires_at > clock_timestamp())))
     + (SELECT count(*) FROM core.team_invite_noop n WHERE n.company_id = v_company AND n.revoked_at IS NULL AND n.expires_at > clock_timestamp())
     >= core.team_max_members() THEN
    PERFORM core.fail('TEAM_FULL', 'your team has as many people and invitations as it may');
  END IF;
  v_expires := clock_timestamp() + make_interval(days => core.team_invite_ttl_days());
  v_ok := v_user IS NOT NULL AND v_user <> v_actor
          AND EXISTS (SELECT 1 FROM core.user_profile up WHERE up.id = v_user AND up.status = 'ACTIVE' AND up.role = 'PLAYER')
          AND NOT EXISTS (SELECT 1 FROM core.company c WHERE c.owner_user_id = v_user)
          AND NOT EXISTS (SELECT 1 FROM core.team_member m WHERE m.user_id = v_user AND m.state = 'ACTIVE')
          AND NOT EXISTS (SELECT 1 FROM core.team_invite_block b WHERE b.user_id = v_user AND b.company_id = v_company)
          AND NOT EXISTS (SELECT 1 FROM core.team_member m WHERE m.company_id = v_company AND m.user_id = v_user AND m.state = 'DECLINED'
                           AND m.ended_at > clock_timestamp() - make_interval(days => core.team_decline_cooldown_days()));
  IF v_ok THEN
    INSERT INTO core.team_member (id, company_id, user_id, invited_by, expires_at) VALUES (v_id, v_company, v_user, v_actor, v_expires);
    PERFORM core.team_record(v_company, v_actor, 'INVITED', v_id, NULL, jsonb_build_object('handle', v_handle));
  ELSE
    INSERT INTO core.team_invite_noop (id, company_id, handle, expires_at) VALUES (v_id, v_company, v_handle, v_expires);
    PERFORM core.team_record(v_company, v_actor, 'INVITED', NULL, NULL, jsonb_build_object('handle', v_handle));
  END IF;
  RETURN jsonb_build_object('status', 'SENT', 'expiresAt', v_expires);
END $$;

CREATE OR REPLACE FUNCTION core.team_revoke_invite(p_member uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET lock_timeout = '2s' AS $$
DECLARE
  v_actor   uuid := core.require_actor();
  v_company uuid;
  v_m       core.team_member;
  v_n       core.team_invite_noop;
BEGIN
  PERFORM ledger.require_read_committed();
  v_company := core.merchant_company();
  PERFORM core.lock_actor('core.team', v_actor);
  PERFORM 1 FROM core.company c WHERE c.id = v_company FOR NO KEY UPDATE;
  SELECT * INTO v_m FROM core.team_member m
   WHERE m.id = p_member AND m.company_id = v_company AND m.state = 'PENDING' FOR UPDATE;
  IF FOUND THEN
    UPDATE core.team_member m SET state = 'REVOKED', ended_at = clock_timestamp(), ended_by = v_actor WHERE m.id = v_m.id;
    PERFORM core.team_record(v_company, v_actor, 'INVITE_REVOKED', v_m.id, NULL,
                             jsonb_build_object('handle', (SELECT lower(u.handle) FROM core.user_profile u WHERE u.id = v_m.user_id)));
    RETURN jsonb_build_object('memberId', v_m.id, 'state', 'REVOKED');
  END IF;
  SELECT * INTO v_n FROM core.team_invite_noop n
   WHERE n.id = p_member AND n.company_id = v_company AND n.revoked_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM core.fail('NOT_FOUND', 'no such invitation');
  END IF;
  UPDATE core.team_invite_noop n SET revoked_at = clock_timestamp() WHERE n.id = v_n.id;
  PERFORM core.team_record(v_company, v_actor, 'INVITE_REVOKED', NULL, NULL, jsonb_build_object('handle', v_n.handle));
  RETURN jsonb_build_object('memberId', v_n.id, 'state', 'REVOKED');
END $$;

-- Declines an invitation and blocks every later invitation from that company (they become silent no-ops).
CREATE FUNCTION core.team_block_inviter(p_invite uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET lock_timeout = '2s' AS $$
DECLARE
  v_actor uuid := core.require_actor();
  v_m     core.team_member;
BEGIN
  PERFORM ledger.require_read_committed();
  PERFORM core.lock_actor('core.team', v_actor);
  SELECT * INTO v_m FROM core.team_member m WHERE m.id = p_invite AND m.user_id = v_actor;
  IF NOT FOUND THEN
    PERFORM core.fail('NOT_FOUND', 'no such invitation');
  END IF;
  PERFORM 1 FROM core.company c WHERE c.id = v_m.company_id FOR NO KEY UPDATE;     -- #4
  SELECT * INTO v_m FROM core.team_member m WHERE m.id = p_invite FOR UPDATE;
  IF v_m.state = 'PENDING' THEN
    UPDATE core.team_member m SET state = 'DECLINED', ended_at = clock_timestamp(), ended_by = v_actor WHERE m.id = v_m.id;
    PERFORM core.team_record(v_m.company_id, v_actor, 'DECLINED', v_m.id, NULL, '{}'::jsonb);
  END IF;
  INSERT INTO core.team_invite_block (user_id, company_id) VALUES (v_actor, v_m.company_id) ON CONFLICT DO NOTHING;
  RETURN jsonb_build_object('companyId', v_m.company_id, 'blocked', true);
END $$;

CREATE FUNCTION core.team_unblock_inviter(p_company uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET lock_timeout = '2s' AS $$
DECLARE
  v_actor uuid := core.require_actor();
BEGIN
  DELETE FROM core.team_invite_block b WHERE b.user_id = v_actor AND b.company_id = p_company;
  RETURN jsonb_build_object('companyId', p_company, 'blocked', false);
END $$;

CREATE OR REPLACE FUNCTION core.my_team_invitations() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  WITH me AS (SELECT core.require_actor() AS id)
  SELECT jsonb_build_object(
    'invitations', COALESCE((SELECT jsonb_agg(jsonb_build_object(
                        'inviteId', m.id, 'storeName', c.name, 'storeHandle', c.handle,
                        'invitedAt', m.invited_at, 'expiresAt', m.expires_at) ORDER BY m.invited_at DESC, m.id)
                      FROM core.team_member m JOIN core.company c ON c.id = m.company_id
                     WHERE m.user_id = (SELECT id FROM me) AND m.state = 'PENDING' AND m.expires_at > clock_timestamp()), '[]'::jsonb),
    'membership', (SELECT jsonb_build_object('memberId', m.id, 'storeName', c.name, 'storeHandle', c.handle,
                                             'since', m.accepted_at)
                     FROM core.team_member m JOIN core.company c ON c.id = m.company_id
                    WHERE m.user_id = (SELECT id FROM me) AND m.state = 'ACTIVE'),
    'blocked', COALESCE((SELECT jsonb_agg(jsonb_build_object('companyId', c.id, 'storeName', c.name, 'storeHandle', c.handle)
                                          ORDER BY b.created_at DESC, c.id)
                           FROM core.team_invite_block b JOIN core.company c ON c.id = b.company_id
                          WHERE b.user_id = (SELECT id FROM me)), '[]'::jsonb))
$$;

-- ---------------------------------------------------------------- privileges and timeouts
REVOKE ALL ON FUNCTION core.team_decline_cooldown_days(), core.company_owner_ids(uuid), core.guard_team_invite_noop(),
  core.team_block_inviter(uuid), core.team_unblock_inviter(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.team_block_inviter(uuid), core.team_unblock_inviter(uuid) TO app_web;

-- LLD §4: every transaction that takes locks runs under a statement timeout (the lock timeout is on each already)
ALTER FUNCTION core.team_invite(text) SET statement_timeout = '5s';
ALTER FUNCTION core.team_revoke_invite(uuid) SET statement_timeout = '5s';
ALTER FUNCTION core.team_remove(uuid) SET statement_timeout = '5s';
ALTER FUNCTION core.team_assign_draft(uuid, uuid) SET statement_timeout = '5s';
ALTER FUNCTION core.team_decide_proposal(uuid, boolean) SET statement_timeout = '5s';
ALTER FUNCTION core.team_respond(uuid, boolean) SET statement_timeout = '5s';
ALTER FUNCTION core.team_leave() SET statement_timeout = '5s';
ALTER FUNCTION core.team_block_inviter(uuid) SET statement_timeout = '5s';
ALTER FUNCTION core.team_unblock_inviter(uuid) SET statement_timeout = '5s';
ALTER FUNCTION core.worker_propose_price(uuid, bigint) SET statement_timeout = '5s';
ALTER FUNCTION core.worker_withdraw_proposal(uuid) SET statement_timeout = '5s';
