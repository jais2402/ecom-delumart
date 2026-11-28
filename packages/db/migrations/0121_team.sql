-- The shop team (PRD R8 Worker column, R6.3, §7.14-§7.16 of v1.4 as the revision cites them, US-45;
-- decisions.md #21). The v1.4 text is not in the repository, so the minimum was inferred from the
-- revision and the safer reading taken wherever it is silent; every such choice is in decisions.md.
--
-- WHO. The company OWNER invites a person by their public handle (never by email or phone; no
-- personal data is stored or returned), the invitee accepts or declines in their own account, and
-- the owner can remove a worker (a worker can also leave). A worker who ever accepted, and was then
-- removed or left, is an EXCLUDED FORMER WORKER: for the self-purchase, coupon, review and report
-- rules they stay a party of the company for good (0122).
--
-- WHAT A WORKER CAN DO (R8): see the drafts the owner ASSIGNED to them, whether such a draft's stock
-- plan supports Zap, and propose a price on it. The owner approves or rejects a proposal; only an
-- approval changes the draft's price, and only while it is still an unpublished DRAFT. A worker can
-- never change a live price, create a coupon, change shipping, see orders, finances or analytics, or
-- spend: every one of those functions finds the company by `owner_user_id`, which a worker is not,
-- so they refuse a worker exactly as they refuse a stranger (tested for every owner function).
--
-- TABLES (owner-only: no application role has any privilege on them; everything goes through the
-- definer functions below):
--   core.team_member      one row per invitation; its state is the membership
--   core.draft_assignment which worker a draft is assigned to (one open assignment per draft)
--   core.price_proposal   a worker's proposed price for an assigned draft
--   core.team_audit       append-only record of every team action (actor, target, draft, prices; ids
--                         and prices only, never contact data); each action also writes an outbox row
-- LOCK ORDER (LLD §4): the actor's advisory lock, then the company row (#4), the company's warehouses
-- (#5) and the product (#6) through core.listing_lock, then the team rows (not a canonical class: they
-- are only ever taken last, and never together with a higher class).

-- ---------------------------------------------------------------- configuration (clamped)
CREATE FUNCTION core.team_max_members() RETURNS int
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT LEAST(GREATEST(core.config_int(core.current_config_id(), ARRAY['team_max_members'], 5), 1), 25)::int
$$;
CREATE FUNCTION core.team_invite_ttl_days() RETURNS int
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT LEAST(GREATEST(core.config_int(core.current_config_id(), ARRAY['team_invite_ttl_days'], 7), 1), 30)::int
$$;
CREATE FUNCTION core.team_invites_per_day() RETURNS int
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT LEAST(GREATEST(core.config_int(core.current_config_id(), ARRAY['team_invites_per_day'], 20), 1), 200)::int
$$;
CREATE FUNCTION core.team_proposals_per_day() RETURNS int
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT LEAST(GREATEST(core.config_int(core.current_config_id(), ARRAY['team_proposals_per_draft_per_day'], 10), 1), 100)::int
$$;
CREATE FUNCTION core.team_audit_rows() RETURNS int
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT LEAST(GREATEST(core.config_int(core.current_config_id(), ARRAY['team_audit_rows'], 50), 10), 200)::int
$$;

-- ---------------------------------------------------------------- core.team_member
CREATE TABLE core.team_member (
  id          uuid PRIMARY KEY,
  company_id  uuid NOT NULL REFERENCES core.company (id),
  user_id     uuid NOT NULL REFERENCES core.user_profile (id),
  invited_by  uuid NOT NULL REFERENCES core.user_profile (id),
  state       text NOT NULL DEFAULT 'PENDING'
              CHECK (state IN ('PENDING', 'ACTIVE', 'DECLINED', 'REVOKED', 'EXPIRED', 'REMOVED', 'LEFT')),
  invited_at  timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at  timestamptz NOT NULL,
  accepted_at timestamptz,
  ended_at    timestamptz,
  ended_by    uuid REFERENCES core.user_profile (id),
  CONSTRAINT team_member_accepted CHECK ((accepted_at IS NOT NULL) = (state IN ('ACTIVE', 'REMOVED', 'LEFT'))),
  CONSTRAINT team_member_ended CHECK ((ended_at IS NULL) = (state IN ('PENDING', 'ACTIVE'))),
  CONSTRAINT team_member_not_self CHECK (user_id <> invited_by),
  CONSTRAINT team_member_expiry CHECK (expires_at > invited_at)
);
CREATE UNIQUE INDEX team_member_one_pending ON core.team_member (company_id, user_id) WHERE state = 'PENDING';
CREATE UNIQUE INDEX team_member_one_active ON core.team_member (company_id, user_id) WHERE state = 'ACTIVE';
-- one workplace per person at a time
CREATE UNIQUE INDEX team_member_one_workplace ON core.team_member (user_id) WHERE state = 'ACTIVE';
CREATE INDEX team_member_company ON core.team_member (company_id, invited_at);
CREATE INDEX team_member_user ON core.team_member (user_id) WHERE accepted_at IS NOT NULL;
CREATE INDEX team_member_invitee ON core.team_member (user_id, state);

ALTER TABLE core.team_member ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON core.team_member FROM PUBLIC, anon, authenticated, app_web, app_pay, app_jobs, npc_worker, research_ro;
CREATE POLICY owner_only ON core.team_member USING (false) WITH CHECK (false);

-- What may change on a membership row, whoever writes: its state along the allowed transitions, and
-- the times and the ender that go with them. Never the company, the person, the inviter, the invitation
-- time or its expiry. A company owner (or a person with a company) can never be invited.
CREATE FUNCTION core.guard_team_member() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.state <> 'PENDING' OR NEW.accepted_at IS NOT NULL OR NEW.ended_at IS NOT NULL THEN
      RAISE EXCEPTION 'core.team_member: an invitation starts pending' USING ERRCODE = 'check_violation';
    END IF;
    IF EXISTS (SELECT 1 FROM core.company c WHERE c.owner_user_id = NEW.user_id) THEN
      RAISE EXCEPTION 'core.team_member: a company owner cannot join a team' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM core.company c WHERE c.id = NEW.company_id AND c.owner_user_id = NEW.invited_by) THEN
      RAISE EXCEPTION 'core.team_member: only the company owner invites' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.company_id IS DISTINCT FROM OLD.company_id
     OR NEW.user_id IS DISTINCT FROM OLD.user_id OR NEW.invited_by IS DISTINCT FROM OLD.invited_by
     OR NEW.invited_at IS DISTINCT FROM OLD.invited_at OR NEW.expires_at IS DISTINCT FROM OLD.expires_at THEN
    RAISE EXCEPTION 'core.team_member: the company, person, inviter and times of an invitation never change'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NOT ((OLD.state = 'PENDING' AND NEW.state IN ('ACTIVE', 'DECLINED', 'REVOKED', 'EXPIRED'))
       OR (OLD.state = 'ACTIVE' AND NEW.state IN ('REMOVED', 'LEFT'))) THEN
    RAISE EXCEPTION 'core.team_member: % -> % is not a membership transition', OLD.state, NEW.state
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.state = 'ACTIVE' AND EXISTS (SELECT 1 FROM core.company c WHERE c.owner_user_id = NEW.user_id) THEN
    RAISE EXCEPTION 'core.team_member: a company owner cannot join a team' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.accepted_at IS NOT NULL AND NEW.accepted_at IS DISTINCT FROM OLD.accepted_at THEN
    RAISE EXCEPTION 'core.team_member: the acceptance time never changes' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION core.guard_team_member() FROM PUBLIC;
CREATE TRIGGER guard BEFORE INSERT OR UPDATE ON core.team_member
  FOR EACH ROW EXECUTE FUNCTION core.guard_team_member();
CREATE TRIGGER no_delete BEFORE DELETE ON core.team_member FOR EACH ROW EXECUTE FUNCTION core.refuse_delete();
CREATE TRIGGER no_truncate BEFORE TRUNCATE ON core.team_member FOR EACH STATEMENT EXECUTE FUNCTION core.refuse_delete();

-- A company owner cannot be a worker anywhere: registering a company is refused for an active worker
-- (they leave first), so one person is never both. A waiting invitation does not block registering: it can
-- no longer be accepted once its invitee owns a company (core.team_respond).
CREATE FUNCTION core.guard_company_owner_not_worker() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM core.team_member m WHERE m.user_id = NEW.owner_user_id AND m.state = 'ACTIVE') THEN
    PERFORM core.fail('CONFLICT', 'leave your team before registering a company');
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION core.guard_company_owner_not_worker() FROM PUBLIC;
CREATE TRIGGER owner_not_worker BEFORE INSERT ON core.company
  FOR EACH ROW EXECUTE FUNCTION core.guard_company_owner_not_worker();

-- ---------------------------------------------------------------- core.draft_assignment
CREATE TABLE core.draft_assignment (
  id           uuid PRIMARY KEY,
  product_id   uuid NOT NULL REFERENCES core.product (id),
  member_id    uuid NOT NULL REFERENCES core.team_member (id),
  assigned_by  uuid NOT NULL REFERENCES core.user_profile (id),
  assigned_at  timestamptz NOT NULL DEFAULT clock_timestamp(),
  ended_at     timestamptz,
  ended_reason text CHECK (ended_reason IN ('UNASSIGNED', 'REASSIGNED', 'MEMBER_ENDED', 'NO_LONGER_DRAFT')),
  CONSTRAINT draft_assignment_ended CHECK ((ended_at IS NULL) = (ended_reason IS NULL))
);
CREATE UNIQUE INDEX draft_assignment_one_open ON core.draft_assignment (product_id) WHERE ended_at IS NULL;
CREATE INDEX draft_assignment_member ON core.draft_assignment (member_id) WHERE ended_at IS NULL;

ALTER TABLE core.draft_assignment ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON core.draft_assignment FROM PUBLIC, anon, authenticated, app_web, app_pay, app_jobs, npc_worker, research_ro;
CREATE POLICY owner_only ON core.draft_assignment USING (false) WITH CHECK (false);

-- Only the end of an open assignment may be written, once.
CREATE FUNCTION core.guard_draft_assignment() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_company uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT m.company_id INTO v_company FROM core.team_member m WHERE m.id = NEW.member_id AND m.state = 'ACTIVE';
    IF v_company IS NULL OR NEW.ended_at IS NOT NULL
       OR NOT EXISTS (SELECT 1 FROM core.product p WHERE p.id = NEW.product_id AND p.company_id = v_company
                       AND p.seller_type = 'USER' AND p.status = 'DRAFT' AND p.published_at IS NULL) THEN
      RAISE EXCEPTION 'core.draft_assignment: an open assignment is of an unpublished draft of the worker''s company to an active worker'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.product_id IS DISTINCT FROM OLD.product_id
     OR NEW.member_id IS DISTINCT FROM OLD.member_id OR NEW.assigned_by IS DISTINCT FROM OLD.assigned_by
     OR NEW.assigned_at IS DISTINCT FROM OLD.assigned_at OR OLD.ended_at IS NOT NULL THEN
    RAISE EXCEPTION 'core.draft_assignment: only an open assignment may end, once' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION core.guard_draft_assignment() FROM PUBLIC;
CREATE TRIGGER guard BEFORE INSERT OR UPDATE ON core.draft_assignment
  FOR EACH ROW EXECUTE FUNCTION core.guard_draft_assignment();
CREATE TRIGGER no_delete BEFORE DELETE ON core.draft_assignment FOR EACH ROW EXECUTE FUNCTION core.refuse_delete();
CREATE TRIGGER no_truncate BEFORE TRUNCATE ON core.draft_assignment FOR EACH STATEMENT EXECUTE FUNCTION core.refuse_delete();

-- ---------------------------------------------------------------- core.price_proposal
CREATE TABLE core.price_proposal (
  id          uuid PRIMARY KEY,
  product_id  uuid NOT NULL REFERENCES core.product (id),
  member_id   uuid NOT NULL REFERENCES core.team_member (id),
  price_paise bigint NOT NULL CHECK (price_paise BETWEEN 10000 AND 100000000000 AND price_paise % 100 = 0),
  state       text NOT NULL DEFAULT 'PENDING'
              CHECK (state IN ('PENDING', 'APPROVED', 'REJECTED', 'WITHDRAWN', 'SUPERSEDED')),
  proposed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  decided_at  timestamptz,
  decided_by  uuid REFERENCES core.user_profile (id),
  CONSTRAINT price_proposal_decided CHECK ((decided_at IS NULL) = (state = 'PENDING'))
);
CREATE UNIQUE INDEX price_proposal_one_pending ON core.price_proposal (product_id) WHERE state = 'PENDING';
CREATE INDEX price_proposal_member ON core.price_proposal (member_id, proposed_at);

ALTER TABLE core.price_proposal ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON core.price_proposal FROM PUBLIC, anon, authenticated, app_web, app_pay, app_jobs, npc_worker, research_ro;
CREATE POLICY owner_only ON core.price_proposal USING (false) WITH CHECK (false);

CREATE FUNCTION core.guard_price_proposal() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.state <> 'PENDING' OR NOT EXISTS (
         SELECT 1 FROM core.draft_assignment a
          WHERE a.product_id = NEW.product_id AND a.member_id = NEW.member_id AND a.ended_at IS NULL) THEN
      RAISE EXCEPTION 'core.price_proposal: a proposal is for a draft assigned to the proposing worker'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.product_id IS DISTINCT FROM OLD.product_id
     OR NEW.member_id IS DISTINCT FROM OLD.member_id OR NEW.price_paise IS DISTINCT FROM OLD.price_paise
     OR NEW.proposed_at IS DISTINCT FROM OLD.proposed_at OR OLD.state <> 'PENDING' THEN
    RAISE EXCEPTION 'core.price_proposal: only a pending proposal may be decided, once' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION core.guard_price_proposal() FROM PUBLIC;
CREATE TRIGGER guard BEFORE INSERT OR UPDATE ON core.price_proposal
  FOR EACH ROW EXECUTE FUNCTION core.guard_price_proposal();
CREATE TRIGGER no_delete BEFORE DELETE ON core.price_proposal FOR EACH ROW EXECUTE FUNCTION core.refuse_delete();
CREATE TRIGGER no_truncate BEFORE TRUNCATE ON core.price_proposal FOR EACH STATEMENT EXECUTE FUNCTION core.refuse_delete();

-- ---------------------------------------------------------------- core.team_audit (append-only)
CREATE TABLE core.team_audit (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES core.company (id),
  actor_id   uuid NOT NULL REFERENCES core.user_profile (id),
  action     text NOT NULL CHECK (action IN ('INVITED', 'INVITE_REVOKED', 'ACCEPTED', 'DECLINED', 'REMOVED', 'LEFT',
                                             'DRAFT_ASSIGNED', 'DRAFT_UNASSIGNED', 'PRICE_PROPOSED', 'PRICE_WITHDRAWN',
                                             'PRICE_APPROVED', 'PRICE_REJECTED')),
  member_id  uuid REFERENCES core.team_member (id),
  product_id uuid REFERENCES core.product (id),
  detail     jsonb NOT NULL DEFAULT '{}',
  at         timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX team_audit_company ON core.team_audit (company_id, id DESC);

ALTER TABLE core.team_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON core.team_audit FROM PUBLIC, anon, authenticated, app_web, app_pay, app_jobs, npc_worker, research_ro;
CREATE POLICY owner_only ON core.team_audit USING (false) WITH CHECK (false);
CREATE TRIGGER no_update BEFORE UPDATE ON core.team_audit FOR EACH ROW EXECUTE FUNCTION core.refuse_change();
CREATE TRIGGER no_delete BEFORE DELETE ON core.team_audit FOR EACH ROW EXECUTE FUNCTION core.refuse_delete();
CREATE TRIGGER no_truncate BEFORE TRUNCATE ON core.team_audit FOR EACH STATEMENT EXECUTE FUNCTION core.refuse_delete();

-- One audited action: the audit row and an outbox event (ids only, no handle and no contact data).
CREATE FUNCTION core.team_record(p_company uuid, p_actor uuid, p_action text, p_member uuid, p_product uuid,
                                 p_detail jsonb) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  INSERT INTO core.team_audit (company_id, actor_id, action, member_id, product_id, detail)
  VALUES (p_company, p_actor, p_action, p_member, p_product, COALESCE(p_detail, '{}'::jsonb));
  INSERT INTO audit.outbox (event_id, type, aggregate_id, payload, payload_version)
  VALUES (core.uuid_v7(), 'team_' || lower(p_action), p_company,
          jsonb_build_object('companyId', p_company, 'memberId', p_member, 'productId', p_product), 1);
END $$;

-- ---------------------------------------------------------------- relationship helpers
-- Whether the person is a party of the company: its owner, a current worker or an excluded former worker
-- (anyone who ever accepted a place on its team).
CREATE FUNCTION core.is_company_party(p_company uuid, p_user uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM core.company c WHERE c.id = p_company AND c.owner_user_id = p_user)
      OR EXISTS (SELECT 1 FROM core.team_member m
                  WHERE m.company_id = p_company AND m.user_id = p_user AND m.accepted_at IS NOT NULL)
$$;

-- Ends a member's open assignments and withdraws their pending proposals (the member left or was removed).
CREATE FUNCTION core.team_end_member_work(p_member uuid, p_reason text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  UPDATE core.price_proposal pp SET state = 'WITHDRAWN', decided_at = clock_timestamp()
   WHERE pp.member_id = p_member AND pp.state = 'PENDING';
  UPDATE core.draft_assignment a SET ended_at = clock_timestamp(), ended_reason = p_reason
   WHERE a.member_id = p_member AND a.ended_at IS NULL;
END $$;

-- Whether an assigned draft's stock plan supports Zap (R8, Shipping row, worker): the company has a Zap hub
-- that is the warehouse new stock is allocated to (the starter warehouse), the draft has a quantity plan, and
-- the hub has room for it. Room is read the way the owner's stock view reads it: units sold in the current
-- minute are not yet counted (0060), so the answer cannot tick at a sale.
CREATE FUNCTION core.draft_zap_support(p_product uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  p     core.product;
  v_qty int;
  w     core.warehouse;
  v_used int;
BEGIN
  SELECT * INTO p FROM core.product WHERE id = p_product;
  v_qty := CASE WHEN p.inventory_mode = 'EXCLUSIVE' THEN p.exclusive_supply ELSE p.planned_quantity END;
  IF v_qty IS NULL THEN
    RETURN jsonb_build_object('supported', false, 'reason', 'NO_STOCK_PLAN');
  END IF;
  SELECT * INTO w FROM core.warehouse x WHERE x.company_id = p.company_id AND x.zap_hub;
  IF w.id IS NULL THEN
    RETURN jsonb_build_object('supported', false, 'reason', 'NO_ZAP_HUB');
  END IF;
  IF w.kind <> 'STARTER' THEN
    RETURN jsonb_build_object('supported', false, 'reason', 'HUB_NOT_STOCK_WAREHOUSE');
  END IF;
  SELECT w.used + count(*) INTO v_used
    FROM core.inventory_unit u
    JOIN core.order_line l ON l.id = u.order_line_id
    JOIN core.seller_order so ON so.id = l.seller_order_id
    JOIN core.order_group g ON g.id = so.order_group_id
   WHERE u.warehouse_id = w.id AND u.state = 'ISSUED' AND g.created_at >= core.seller_visible_before();
  IF w.capacity - v_used < v_qty THEN
    RETURN jsonb_build_object('supported', false, 'reason', 'NO_ROOM_IN_HUB');
  END IF;
  RETURN jsonb_build_object('supported', true, 'reason', 'SUPPORTED');
END $$;

-- ---------------------------------------------------------------- the owner's commands
-- Invites a person by their public handle. Anyone who cannot be invited (no such handle, the owner
-- themselves, a suspended account, a company owner, someone already on another team) is the same answer,
-- NOT_FOUND, so the call cannot be used to find out who owns a company or works for one; invitations per
-- company per day are limited.
CREATE FUNCTION core.team_invite(p_handle text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET lock_timeout = '2s' AS $$
DECLARE
  v_actor   uuid := core.require_actor();
  v_company uuid;
  v_handle  text := lower(btrim(COALESCE(p_handle, '')));
  v_user    uuid;
  v_id      uuid := core.uuid_v7();
  v_expires timestamptz;
BEGIN
  PERFORM ledger.require_read_committed();
  v_company := core.merchant_company();                              -- the owner's company, or COMPANY_FEE_REQUIRED
  PERFORM core.lock_actor('core.team', v_actor);
  PERFORM 1 FROM core.company c WHERE c.id = v_company FOR NO KEY UPDATE;   -- #4
  IF v_handle !~ '^[a-z0-9-]{3,24}$' THEN
    PERFORM core.fail('VALIDATION_FAILED', 'a handle is 3-24 lowercase letters, digits or hyphens');
  END IF;
  IF (SELECT count(*) FROM core.team_member m
       WHERE m.company_id = v_company AND m.invited_at > clock_timestamp() - interval '1 day') >= core.team_invites_per_day() THEN
    PERFORM core.fail('RATE_LIMITED', 'too many invitations today; try again tomorrow');
  END IF;
  -- stale invitations to this person fall to EXPIRED so a new one can be sent
  UPDATE core.team_member m SET state = 'EXPIRED', ended_at = clock_timestamp()
   WHERE m.company_id = v_company AND m.state = 'PENDING' AND m.expires_at <= clock_timestamp();
  SELECT up.id INTO v_user FROM core.user_profile up WHERE lower(up.handle) = v_handle;
  IF v_user IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM core.team_member m WHERE m.company_id = v_company AND m.user_id = v_user AND m.state = 'ACTIVE') THEN
      PERFORM core.fail('CONFLICT', 'that person is already on your team');
    END IF;
    IF EXISTS (SELECT 1 FROM core.team_member m WHERE m.company_id = v_company AND m.user_id = v_user AND m.state = 'PENDING') THEN
      PERFORM core.fail('CONFLICT', 'that person already has an invitation from you');
    END IF;
  END IF;
  IF v_user IS NULL OR v_user = v_actor
     OR NOT EXISTS (SELECT 1 FROM core.user_profile up WHERE up.id = v_user AND up.status = 'ACTIVE' AND up.role = 'PLAYER')
     OR EXISTS (SELECT 1 FROM core.company c WHERE c.owner_user_id = v_user)
     OR EXISTS (SELECT 1 FROM core.team_member m WHERE m.user_id = v_user AND m.state = 'ACTIVE') THEN
    PERFORM core.fail('NOT_FOUND', 'no one with that handle can be invited');
  END IF;
  IF (SELECT count(*) FROM core.team_member m WHERE m.company_id = v_company
         AND (m.state = 'ACTIVE' OR (m.state = 'PENDING' AND m.expires_at > clock_timestamp()))) >= core.team_max_members() THEN
    PERFORM core.fail('TEAM_FULL', 'your team has as many people and invitations as it may');
  END IF;
  v_expires := clock_timestamp() + make_interval(days => core.team_invite_ttl_days());
  INSERT INTO core.team_member (id, company_id, user_id, invited_by, expires_at)
  VALUES (v_id, v_company, v_user, v_actor, v_expires);
  PERFORM core.team_record(v_company, v_actor, 'INVITED', v_id, NULL, '{}'::jsonb);
  RETURN jsonb_build_object('memberId', v_id, 'expiresAt', v_expires);
END $$;

CREATE FUNCTION core.team_revoke_invite(p_member uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET lock_timeout = '2s' AS $$
DECLARE
  v_actor   uuid := core.require_actor();
  v_company uuid;
  v_m       core.team_member;
BEGIN
  PERFORM ledger.require_read_committed();
  v_company := core.merchant_company();
  PERFORM core.lock_actor('core.team', v_actor);
  PERFORM 1 FROM core.company c WHERE c.id = v_company FOR NO KEY UPDATE;
  SELECT * INTO v_m FROM core.team_member m
   WHERE m.id = p_member AND m.company_id = v_company AND m.state = 'PENDING' FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM core.fail('NOT_FOUND', 'no such invitation');
  END IF;
  UPDATE core.team_member m SET state = 'REVOKED', ended_at = clock_timestamp(), ended_by = v_actor WHERE m.id = v_m.id;
  PERFORM core.team_record(v_company, v_actor, 'INVITE_REVOKED', v_m.id, NULL, '{}'::jsonb);
  RETURN jsonb_build_object('memberId', v_m.id, 'state', 'REVOKED');
END $$;

-- Removes a worker: they become an excluded former worker; their assignments end and their pending proposals are withdrawn.
CREATE FUNCTION core.team_remove(p_member uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET lock_timeout = '2s' AS $$
DECLARE
  v_actor   uuid := core.require_actor();
  v_company uuid;
  v_m       core.team_member;
BEGIN
  PERFORM ledger.require_read_committed();
  v_company := core.merchant_company();
  PERFORM core.lock_actor('core.team', v_actor);
  PERFORM 1 FROM core.company c WHERE c.id = v_company FOR NO KEY UPDATE;
  SELECT * INTO v_m FROM core.team_member m
   WHERE m.id = p_member AND m.company_id = v_company AND m.state = 'ACTIVE' FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM core.fail('NOT_FOUND', 'no such team member');
  END IF;
  PERFORM core.team_end_member_work(v_m.id, 'MEMBER_ENDED');
  UPDATE core.team_member m SET state = 'REMOVED', ended_at = clock_timestamp(), ended_by = v_actor WHERE m.id = v_m.id;
  PERFORM core.team_record(v_company, v_actor, 'REMOVED', v_m.id, NULL, '{}'::jsonb);
  RETURN jsonb_build_object('memberId', v_m.id, 'state', 'REMOVED');
END $$;

-- Assigns an unpublished draft of the owner's company to an active worker, or (p_member NULL) takes it back.
-- Reassigning ends the earlier assignment and withdraws the earlier worker's pending proposal.
CREATE FUNCTION core.team_assign_draft(p_product uuid, p_member uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET lock_timeout = '2s' AS $$
DECLARE
  v_company core.company := core.listing_studio();                  -- the owner's company, under the studio lock
  v_actor   uuid := core.require_actor();
  v_p       core.product := core.listing_own_locked(v_company.id, p_product);   -- #4, #5, #6
  v_m       core.team_member;
  v_open    core.draft_assignment;
BEGIN
  IF v_p.published_at IS NOT NULL OR v_p.status <> 'DRAFT' THEN
    PERFORM core.fail('NOT_EDITABLE', 'only an unpublished draft is assigned');
  END IF;
  SELECT * INTO v_open FROM core.draft_assignment a WHERE a.product_id = v_p.id AND a.ended_at IS NULL FOR UPDATE;
  IF p_member IS NULL THEN
    IF v_open.id IS NOT NULL THEN
      UPDATE core.price_proposal pp SET state = 'WITHDRAWN', decided_at = clock_timestamp()
       WHERE pp.product_id = v_p.id AND pp.state = 'PENDING';
      UPDATE core.draft_assignment a SET ended_at = clock_timestamp(), ended_reason = 'UNASSIGNED' WHERE a.id = v_open.id;
      PERFORM core.team_record(v_company.id, v_actor, 'DRAFT_UNASSIGNED', v_open.member_id, v_p.id, '{}'::jsonb);
    END IF;
    RETURN jsonb_build_object('productId', v_p.id, 'memberId', NULL);
  END IF;
  SELECT * INTO v_m FROM core.team_member m
   WHERE m.id = p_member AND m.company_id = v_company.id AND m.state = 'ACTIVE' FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM core.fail('NOT_FOUND', 'no such team member');
  END IF;
  IF v_open.id IS NOT NULL THEN
    IF v_open.member_id = v_m.id THEN
      RETURN jsonb_build_object('productId', v_p.id, 'memberId', v_m.id);
    END IF;
    UPDATE core.price_proposal pp SET state = 'WITHDRAWN', decided_at = clock_timestamp()
     WHERE pp.product_id = v_p.id AND pp.state = 'PENDING';
    UPDATE core.draft_assignment a SET ended_at = clock_timestamp(), ended_reason = 'REASSIGNED' WHERE a.id = v_open.id;
  END IF;
  INSERT INTO core.draft_assignment (id, product_id, member_id, assigned_by)
  VALUES (core.uuid_v7(), v_p.id, v_m.id, v_actor);
  PERFORM core.team_record(v_company.id, v_actor, 'DRAFT_ASSIGNED', v_m.id, v_p.id, '{}'::jsonb);
  RETURN jsonb_build_object('productId', v_p.id, 'memberId', v_m.id);
END $$;

-- The owner approves or rejects a worker's price proposal. Approval is the only way a proposal changes
-- anything: it sets the draft's price through the owner's own draft command (all its checks apply), and
-- only while the draft is still unpublished.
CREATE FUNCTION core.team_decide_proposal(p_proposal uuid, p_approve boolean) RETURNS jsonb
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
    RETURN jsonb_build_object('proposalId', v_pp.id, 'state', 'SUPERSEDED');
  END IF;
  PERFORM core.draft_update(v_p.id, NULL, NULL, NULL, NULL, NULL, NULL, v_pp.price_paise, NULL, NULL, NULL, NULL);
  UPDATE core.price_proposal pp SET state = 'APPROVED', decided_at = clock_timestamp(), decided_by = v_actor WHERE pp.id = v_pp.id;
  PERFORM core.team_record(v_company.id, v_actor, 'PRICE_APPROVED', v_pp.member_id, v_pp.product_id,
                           jsonb_build_object('pricePaise', v_pp.price_paise::text));
  RETURN jsonb_build_object('proposalId', v_pp.id, 'state', 'APPROVED', 'pricePaise', v_pp.price_paise::text);
END $$;

-- ---------------------------------------------------------------- the invitee's commands
-- Accepts or declines an invitation addressed to the signed-in person. An expired invitation can no longer
-- be accepted. Accepting takes the company lock (#4), so it cannot interleave with a purchase from that company.
CREATE FUNCTION core.team_respond(p_invite uuid, p_accept boolean) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET lock_timeout = '2s' AS $$
DECLARE
  v_actor uuid := core.require_actor();
  v_m     core.team_member;
BEGIN
  PERFORM ledger.require_read_committed();
  IF p_accept IS NULL THEN
    PERFORM core.fail('VALIDATION_FAILED', 'accept or decline');
  END IF;
  PERFORM core.lock_actor('core.team', v_actor);
  SELECT * INTO v_m FROM core.team_member m WHERE m.id = p_invite AND m.user_id = v_actor AND m.state = 'PENDING';
  IF NOT FOUND THEN
    PERFORM core.fail('NOT_FOUND', 'no such invitation');
  END IF;
  PERFORM 1 FROM core.company c WHERE c.id = v_m.company_id FOR NO KEY UPDATE;     -- #4
  SELECT * INTO v_m FROM core.team_member m WHERE m.id = p_invite AND m.state = 'PENDING' FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM core.fail('NOT_FOUND', 'no such invitation');
  END IF;
  IF v_m.expires_at <= clock_timestamp() THEN
    UPDATE core.team_member m SET state = 'EXPIRED', ended_at = clock_timestamp() WHERE m.id = v_m.id;
    RETURN jsonb_build_object('memberId', v_m.id, 'state', 'EXPIRED');
  END IF;
  IF NOT p_accept THEN
    UPDATE core.team_member m SET state = 'DECLINED', ended_at = clock_timestamp(), ended_by = v_actor WHERE m.id = v_m.id;
    PERFORM core.team_record(v_m.company_id, v_actor, 'DECLINED', v_m.id, NULL, '{}'::jsonb);
    RETURN jsonb_build_object('memberId', v_m.id, 'state', 'DECLINED');
  END IF;
  IF EXISTS (SELECT 1 FROM core.company c WHERE c.owner_user_id = v_actor) THEN
    PERFORM core.fail('CONFLICT', 'a company owner cannot join a team');
  END IF;
  IF EXISTS (SELECT 1 FROM core.team_member m WHERE m.user_id = v_actor AND m.state = 'ACTIVE') THEN
    PERFORM core.fail('CONFLICT', 'you already work with a company; leave it first');
  END IF;
  IF (SELECT count(*) FROM core.team_member m WHERE m.company_id = v_m.company_id AND m.state = 'ACTIVE') >= core.team_max_members() THEN
    PERFORM core.fail('TEAM_FULL', 'that team is full');
  END IF;
  UPDATE core.team_member m SET state = 'ACTIVE', accepted_at = clock_timestamp() WHERE m.id = v_m.id;
  PERFORM core.team_record(v_m.company_id, v_actor, 'ACCEPTED', v_m.id, NULL, '{}'::jsonb);
  RETURN jsonb_build_object('memberId', v_m.id, 'state', 'ACTIVE');
END $$;

-- A worker leaves their team: an excluded former worker, like a removed one.
CREATE FUNCTION core.team_leave() RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET lock_timeout = '2s' AS $$
DECLARE
  v_actor uuid := core.require_actor();
  v_m     core.team_member;
BEGIN
  PERFORM ledger.require_read_committed();
  PERFORM core.lock_actor('core.team', v_actor);
  SELECT * INTO v_m FROM core.team_member m WHERE m.user_id = v_actor AND m.state = 'ACTIVE';
  IF NOT FOUND THEN
    PERFORM core.fail('NOT_FOUND', 'you are not on a team');
  END IF;
  PERFORM 1 FROM core.company c WHERE c.id = v_m.company_id FOR NO KEY UPDATE;     -- #4
  SELECT * INTO v_m FROM core.team_member m WHERE m.id = v_m.id AND m.state = 'ACTIVE' FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM core.fail('NOT_FOUND', 'you are not on a team');
  END IF;
  PERFORM core.team_end_member_work(v_m.id, 'MEMBER_ENDED');
  UPDATE core.team_member m SET state = 'LEFT', ended_at = clock_timestamp(), ended_by = v_actor WHERE m.id = v_m.id;
  PERFORM core.team_record(v_m.company_id, v_actor, 'LEFT', v_m.id, NULL, '{}'::jsonb);
  RETURN jsonb_build_object('memberId', v_m.id, 'state', 'LEFT');
END $$;

-- ---------------------------------------------------------------- the worker's commands
-- Proposes a price for a draft assigned to the signed-in worker. Every way this can be refused for a draft that
-- is not the worker's (another company's, unassigned, not a draft, not there) is the same NOT_FOUND.
CREATE FUNCTION core.worker_propose_price(p_product uuid, p_price_paise bigint) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET lock_timeout = '2s' AS $$
DECLARE
  v_actor   uuid := core.require_actor();
  v_m       core.team_member;
  v_p       core.product;
  v_problem text[];
  v_id      uuid := core.uuid_v7();
BEGIN
  PERFORM ledger.require_read_committed();
  PERFORM core.lock_actor('core.team', v_actor);
  SELECT * INTO v_m FROM core.team_member m WHERE m.user_id = v_actor AND m.state = 'ACTIVE';
  IF NOT FOUND OR NOT EXISTS (
       SELECT 1 FROM core.draft_assignment a JOIN core.product p ON p.id = a.product_id
        WHERE a.member_id = v_m.id AND a.product_id = p_product AND a.ended_at IS NULL AND p.company_id = v_m.company_id) THEN
    PERFORM core.fail('NOT_FOUND', 'no such draft');
  END IF;
  PERFORM core.listing_lock(v_m.company_id, p_product);              -- #4, #5, #6
  -- re-validate under the locks: the owner may have removed the worker or taken the draft back
  SELECT * INTO v_m FROM core.team_member m WHERE m.id = v_m.id AND m.state = 'ACTIVE' FOR SHARE;
  IF NOT FOUND OR NOT EXISTS (
       SELECT 1 FROM core.draft_assignment a WHERE a.member_id = v_m.id AND a.product_id = p_product AND a.ended_at IS NULL) THEN
    PERFORM core.fail('NOT_FOUND', 'no such draft');
  END IF;
  SELECT * INTO v_p FROM core.product p WHERE p.id = p_product;
  IF v_p.published_at IS NOT NULL OR v_p.status <> 'DRAFT' THEN
    PERFORM core.fail('NOT_EDITABLE', 'only a price for a draft can be proposed; a live price is the owner''s to change');
  END IF;
  v_problem := core.listing_price_problem(p_price_paise);
  IF v_problem IS NOT NULL THEN PERFORM core.fail(v_problem[1], v_problem[2]); END IF;
  IF v_p.free_standard_delivery THEN
    PERFORM core.free_delivery_check(p_price_paise);
  END IF;
  IF (SELECT count(*) FROM core.price_proposal pp
       WHERE pp.product_id = p_product AND pp.proposed_at > clock_timestamp() - interval '1 day') >= core.team_proposals_per_day() THEN
    PERFORM core.fail('RATE_LIMITED', 'too many proposals for this draft today');
  END IF;
  UPDATE core.price_proposal pp SET state = 'SUPERSEDED', decided_at = clock_timestamp()
   WHERE pp.product_id = p_product AND pp.state = 'PENDING';
  INSERT INTO core.price_proposal (id, product_id, member_id, price_paise) VALUES (v_id, p_product, v_m.id, p_price_paise);
  PERFORM core.team_record(v_m.company_id, v_actor, 'PRICE_PROPOSED', v_m.id, p_product,
                           jsonb_build_object('pricePaise', p_price_paise::text));
  RETURN jsonb_build_object('proposalId', v_id, 'productId', p_product, 'pricePaise', p_price_paise::text, 'state', 'PENDING');
END $$;

CREATE FUNCTION core.worker_withdraw_proposal(p_proposal uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET lock_timeout = '2s' AS $$
DECLARE
  v_actor uuid := core.require_actor();
  v_m     core.team_member;
  v_pp    core.price_proposal;
BEGIN
  PERFORM ledger.require_read_committed();
  PERFORM core.lock_actor('core.team', v_actor);
  SELECT * INTO v_m FROM core.team_member m WHERE m.user_id = v_actor AND m.state = 'ACTIVE';
  IF NOT FOUND THEN
    PERFORM core.fail('NOT_FOUND', 'no such proposal');
  END IF;
  PERFORM 1 FROM core.company c WHERE c.id = v_m.company_id FOR NO KEY UPDATE;     -- #4
  SELECT * INTO v_pp FROM core.price_proposal pp
   WHERE pp.id = p_proposal AND pp.member_id = v_m.id AND pp.state = 'PENDING' FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM core.fail('NOT_FOUND', 'no such proposal');
  END IF;
  UPDATE core.price_proposal pp SET state = 'WITHDRAWN', decided_at = clock_timestamp() WHERE pp.id = v_pp.id;
  PERFORM core.team_record(v_m.company_id, v_actor, 'PRICE_WITHDRAWN', v_m.id, v_pp.product_id,
                           jsonb_build_object('pricePaise', v_pp.price_paise::text));
  RETURN jsonb_build_object('proposalId', v_pp.id, 'state', 'WITHDRAWN');
END $$;

-- ---------------------------------------------------------------- reads
-- The invitee's own account: invitations waiting for them and their current place, if any. Store name and
-- handle are public; nothing about the inviter, the rest of the team or the shop's figures.
CREATE FUNCTION core.my_team_invitations() RETURNS jsonb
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
                    WHERE m.user_id = (SELECT id FROM me) AND m.state = 'ACTIVE'))
$$;

-- The worker's limited view: only the drafts assigned to them, each with its price, stock plan, whether the plan
-- supports Zap, and their own proposal. No orders, finances, coupons, shipping settings, other drafts or people.
CREATE FUNCTION core.worker_drafts() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_actor uuid := core.require_actor();
  v_m     core.team_member;
BEGIN
  SELECT * INTO v_m FROM core.team_member m WHERE m.user_id = v_actor AND m.state = 'ACTIVE';
  IF NOT FOUND THEN
    PERFORM core.fail('NOT_FOUND', 'you are not on a team');
  END IF;
  RETURN jsonb_build_object(
    'store', (SELECT jsonb_build_object('name', c.name, 'handle', c.handle) FROM core.company c WHERE c.id = v_m.company_id),
    'drafts', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'productId', p.id, 'name', v.name, 'hook', v.hook, 'category', p.category,
               'inventoryMode', p.inventory_mode,
               'quantity', CASE WHEN p.inventory_mode = 'EXCLUSIVE' THEN p.exclusive_supply ELSE p.planned_quantity END,
               'pricePaise', v.price_paise::text,
               'zap', core.draft_zap_support(p.id),
               'proposal', (SELECT jsonb_build_object('proposalId', pp.id, 'pricePaise', pp.price_paise::text,
                                                      'proposedAt', pp.proposed_at)
                              FROM core.price_proposal pp WHERE pp.product_id = p.id AND pp.state = 'PENDING'),
               'lastDecision', (SELECT jsonb_build_object('state', pp.state, 'pricePaise', pp.price_paise::text,
                                                          'decidedAt', pp.decided_at)
                                  FROM core.price_proposal pp
                                 WHERE pp.product_id = p.id AND pp.member_id = v_m.id AND pp.state IN ('APPROVED', 'REJECTED')
                                 ORDER BY pp.decided_at DESC, pp.id DESC LIMIT 1)
             ) ORDER BY p.id DESC)
        FROM core.draft_assignment a
        JOIN core.product p ON p.id = a.product_id
        JOIN core.product_version v ON v.id = p.current_version_id
       WHERE a.member_id = v_m.id AND a.ended_at IS NULL AND p.status = 'DRAFT' AND p.published_at IS NULL), '[]'::jsonb));
END $$;

-- The owner's Team page: limits, current members with their drafts, invitations, excluded former workers,
-- the pending proposals, the unpublished drafts and the latest audit rows. Handles only; no user id.
CREATE FUNCTION core.my_team() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_company uuid := core.merchant_company();
  v_actor   uuid := core.require_actor();
BEGIN
  RETURN jsonb_build_object(
    'limits', jsonb_build_object(
      'maxMembers', core.team_max_members(),
      'seatsUsed', (SELECT count(*) FROM core.team_member m WHERE m.company_id = v_company
                      AND (m.state = 'ACTIVE' OR (m.state = 'PENDING' AND m.expires_at > clock_timestamp()))),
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
                  'memberId', m.id, 'handle', u.handle, 'invitedAt', m.invited_at, 'expiresAt', m.expires_at)
                  ORDER BY m.invited_at DESC, m.id)
                  FROM core.team_member m JOIN core.user_profile u ON u.id = m.user_id
                 WHERE m.company_id = v_company AND m.state = 'PENDING' AND m.expires_at > clock_timestamp()), '[]'::jsonb),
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
                  'memberId', t.member_id, 'memberHandle', mu.handle, 'productId', t.product_id, 'detail', t.detail)
                  ORDER BY t.id DESC)
                  FROM (SELECT * FROM core.team_audit x WHERE x.company_id = v_company ORDER BY x.id DESC
                         LIMIT core.team_audit_rows()) t
                  JOIN core.user_profile au ON au.id = t.actor_id
                  LEFT JOIN core.team_member m ON m.id = t.member_id
                  LEFT JOIN core.user_profile mu ON mu.id = m.user_id), '[]'::jsonb));
END $$;

-- ---------------------------------------------------------------- privileges
REVOKE ALL ON FUNCTION core.team_max_members(), core.team_invite_ttl_days(), core.team_invites_per_day(),
  core.team_proposals_per_day(), core.team_audit_rows(),
  core.team_record(uuid, uuid, text, uuid, uuid, jsonb), core.is_company_party(uuid, uuid),
  core.team_end_member_work(uuid, text), core.draft_zap_support(uuid),
  core.team_invite(text), core.team_revoke_invite(uuid), core.team_remove(uuid), core.team_assign_draft(uuid, uuid),
  core.team_decide_proposal(uuid, boolean), core.team_respond(uuid, boolean), core.team_leave(),
  core.worker_propose_price(uuid, bigint), core.worker_withdraw_proposal(uuid), core.my_team_invitations(),
  core.worker_drafts(), core.my_team() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.team_invite(text), core.team_revoke_invite(uuid), core.team_remove(uuid),
  core.team_assign_draft(uuid, uuid), core.team_decide_proposal(uuid, boolean), core.team_respond(uuid, boolean),
  core.team_leave(), core.worker_propose_price(uuid, bigint), core.worker_withdraw_proposal(uuid),
  core.my_team_invitations(), core.worker_drafts(), core.my_team() TO app_web;
