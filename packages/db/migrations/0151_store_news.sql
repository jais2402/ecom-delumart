-- The Super Admin's store announcement ("store news", wave 2; docs/decisions.md #27).
--
--  * Two new kinds in the 24-hour delayed, cancellable queue of decision #16: 'store_news.publish'
--    ({key: 'store_news', text, link, endsAt}) and 'store_news.clear' ({key: 'store_news'}). Both are
--    proposed by the Super Admin with a recent sign-in and a reason, validated when proposed and again
--    when run, cancellable while queued (core.admin_action_cancel, unchanged), audited at every step
--    and notified through the outbox (ids, kind and key only: never the text or the reason). At most
--    one store news change waits at a time, of either kind.
--  * The text: 1 to `store_news_max_chars` (160, clamped 20..160) characters, no control or hidden
--    characters, and (as the backstop of the web server's screening, which refuses anything not OK)
--    no link, email, phone or long digit run. The link: an INTERNAL path only (one leading slash,
--    path characters, no "//", no dot segment, no query or fragment, never /api). The end date: when
--    given, after the 24 hours are over and at most `store_news_max_days` (90, clamped 1..365) after
--    the proposal; an action that runs after its end date fails (CONFIG_VALUE_INVALID).
--  * core.store_news: append-only (no update, delete or truncate, even for the owner): one row per
--    executed action, PUBLISH (text, link, end) or CLEAR. The live announcement is the newest row
--    when it is a PUBLISH whose end has not passed. Row-level security with no policy; no application
--    privilege; read through core.public_store_news() (public: the live text and link only, nothing
--    else) and core.admin_store_news() (Super Admin only).
--  * Re-created from their latest definitions with the smallest change: core.admin_action_kinds
--    (0111) gains the two kinds; core.admin_action_validate (0111) delegates them to
--    core.store_news_validate; core.admin_action_json (0111) shows a publish's terms as `details`;
--    core.admin_action_propose (0112) takes the store-news lock, refuses a second waiting change and
--    checks the end date; core.admin_action_run (0111) runs them through core.admin_action_apply_store_news.
--  * Locks: the global store-news advisory lock (proposal and execution), then the queue's own order
--    of 0090. No money, stock or permission table is touched.

-- ---------------------------------------------------------------- settings and rules
CREATE FUNCTION core.store_news_setting(p_key text) RETURNS int
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT GREATEST(d.lo, LEAST(core.config_int(core.current_config_id(), ARRAY[d.key], d.dflt), d.hi))::int
    FROM (VALUES ('store_news_max_chars', 160, 20, 160),
                 ('store_news_max_days', 90, 1, 365)) AS d(key, dflt, lo, hi)
   WHERE d.key = p_key
$$;

-- An internal path (isInternalPath in core).
CREATE FUNCTION core.store_news_link_ok(p_link text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT p_link IS NOT NULL AND char_length(p_link) BETWEEN 1 AND 200
     AND p_link ~ '^/[A-Za-z0-9._~/-]*$'
     AND position('//' in p_link) = 0
     AND NOT EXISTS (SELECT 1 FROM regexp_split_to_table(p_link, '/') seg WHERE seg IN ('.', '..'))
     AND p_link !~* '^/api(/|$)'
$$;

-- The text backstop: NULL when the text may be stored, else the refusal message.
CREATE FUNCTION core.store_news_text_problem(p_text text) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_text text;
BEGIN
  IF p_text IS NULL OR char_length(p_text) NOT BETWEEN 1 AND core.store_news_setting('store_news_max_chars') THEN
    RETURN format('an announcement is 1 to %s characters', core.store_news_setting('store_news_max_chars'));
  END IF;
  IF p_text ~ '[[:cntrl:]]' OR core.has_invisible(p_text) THEN
    RETURN 'an announcement is one line with no hidden characters';
  END IF;
  v_text := core.ascii_digits(p_text);
  IF v_text ~* '(https?://|www\.)' OR v_text ~ '[^[:space:]@]+@[^[:space:]@]+\.[[:alpha:]]{2,}'
     OR v_text ~ '[[:alpha:]][[:alnum:]-]+\.[[:alpha:]]{2}'
     OR v_text ~* '\mdot\s+[[:alpha:]]{2,3}\s+slash\M'
     OR EXISTS (SELECT 1 FROM regexp_matches(v_text, '([0-9][0-9 ().+/-]*)', 'g') m
                 WHERE char_length(regexp_replace(m[1], '[^0-9]', '', 'g')) >= 10) THEN
    RETURN 'an announcement may not contain links, contact details or long numbers (use the link field)';
  END IF;
  RETURN NULL;
END $$;

-- Validates a store news payload and returns it in canonical form (idempotent, so the payload hash of a
-- proposal is the hash of what runs).
CREATE FUNCTION core.store_news_validate(p_kind text, p_payload jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_text    text;
  v_link    text;
  v_ends    text;
  v_ts      timestamptz;
  v_problem text;
BEGIN
  IF p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object' OR p_payload ->> 'key' IS DISTINCT FROM 'store_news' THEN
    PERFORM core.fail('VALIDATION_FAILED', 'a store news change names the key store_news');
  END IF;
  IF p_kind = 'store_news.clear' THEN
    IF EXISTS (SELECT 1 FROM jsonb_object_keys(p_payload) k WHERE k <> 'key') THEN
      PERFORM core.fail('VALIDATION_FAILED', 'clearing the store news takes nothing but the key');
    END IF;
    RETURN jsonb_build_object('key', 'store_news');
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_object_keys(p_payload) k WHERE k NOT IN ('key', 'text', 'link', 'endsAt'))
     OR jsonb_typeof(p_payload -> 'text') IS DISTINCT FROM 'string'
     OR jsonb_typeof(COALESCE(p_payload -> 'link', 'null'::jsonb)) NOT IN ('string', 'null')
     OR jsonb_typeof(COALESCE(p_payload -> 'endsAt', 'null'::jsonb)) NOT IN ('string', 'null') THEN
    PERFORM core.fail('VALIDATION_FAILED', 'store news is a text, an optional link and an optional end date');
  END IF;
  v_text := btrim(p_payload ->> 'text');
  v_problem := core.store_news_text_problem(v_text);
  IF v_problem IS NOT NULL THEN
    PERFORM core.fail('VALIDATION_FAILED', v_problem);
  END IF;
  v_link := NULLIF(btrim(COALESCE(p_payload ->> 'link', '')), '');
  IF v_link IS NOT NULL AND NOT core.store_news_link_ok(v_link) THEN
    PERFORM core.fail('VALIDATION_FAILED', 'the link is a path on this site, such as /deals');
  END IF;
  v_ends := NULLIF(p_payload ->> 'endsAt', '');
  IF v_ends IS NOT NULL THEN
    IF v_ends !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2}(\.[0-9]+)?)?(Z|[+-][0-9]{2}:?[0-9]{2})$' THEN
      PERFORM core.fail('VALIDATION_FAILED', 'the end date is an ISO date and time with a zone');
    END IF;
    BEGIN
      v_ts := v_ends::timestamptz;
    EXCEPTION WHEN OTHERS THEN
      PERFORM core.fail('VALIDATION_FAILED', 'the end date is an ISO date and time with a zone');
    END;
    v_ends := to_char(date_trunc('second', v_ts) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"');
  END IF;
  RETURN jsonb_build_object('key', 'store_news', 'text', v_text, 'link', v_link, 'endsAt', v_ends);
END $$;

-- ---------------------------------------------------------------- the record
CREATE TABLE core.store_news (
  id           uuid PRIMARY KEY,
  action_id    uuid NOT NULL UNIQUE REFERENCES audit.pending_action (id),
  kind         text NOT NULL CHECK (kind IN ('PUBLISH', 'CLEAR')),
  body         text CHECK (body IS NULL OR char_length(body) BETWEEN 1 AND 160),
  link         text CHECK (link IS NULL OR core.store_news_link_ok(link)),
  ends_at      timestamptz,
  published_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind = 'PUBLISH') = (body IS NOT NULL)),
  CHECK (kind = 'PUBLISH' OR (link IS NULL AND ends_at IS NULL))
);
CREATE INDEX store_news_newest ON core.store_news (published_at DESC, id DESC);
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE ON core.store_news
  FOR EACH ROW EXECUTE FUNCTION audit.forbid_change();
CREATE TRIGGER no_truncate BEFORE TRUNCATE ON core.store_news
  FOR EACH STATEMENT EXECUTE FUNCTION audit.forbid_change();
ALTER TABLE core.store_news ENABLE ROW LEVEL SECURITY;
CREATE POLICY owner_only ON core.store_news USING (false) WITH CHECK (false);
REVOKE ALL ON core.store_news FROM PUBLIC, anon, authenticated, app_web, app_pay, app_jobs, npc_worker, research_ro;

-- The live announcement row, if any: the newest row, when it publishes and has not ended.
CREATE FUNCTION core.store_news_live() RETURNS core.store_news
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT n.* FROM (SELECT * FROM core.store_news s ORDER BY s.published_at DESC, s.id DESC LIMIT 1) n
   WHERE n.kind = 'PUBLISH' AND (n.ends_at IS NULL OR n.ends_at > clock_timestamp())
$$;

-- Public: the live text and link only ({text, link}), or JSON null. No time, no person, no reason.
CREATE FUNCTION core.public_store_news() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT CASE WHEN l.id IS NULL THEN 'null'::jsonb
              ELSE jsonb_build_object('text', l.body, 'link', l.link) END
    FROM core.store_news_live() l
$$;

-- ---------------------------------------------------------------- the queue's allow-list (0111, plus two kinds)
CREATE OR REPLACE FUNCTION core.admin_action_kinds() RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT ARRAY['config.set', 'payment_method.set', 'promo_campaign.create', 'promo_campaign.pause', 'promo_campaign.end',
               'store_news.publish', 'store_news.clear']
$$;

-- ---------------------------------------------------------------- validate (0111, plus store news)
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
  IF p_kind LIKE 'store_news.%' THEN
    RETURN core.store_news_validate(p_kind, p_payload);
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

-- ---------------------------------------------------------------- the console's view (0111, plus a publish's terms)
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
    || CASE WHEN a.action IN ('payment_method.set', 'promo_campaign.create', 'store_news.publish')
            THEN jsonb_build_object('details', a.payload - 'key')
            WHEN a.action IN ('promo_campaign.pause', 'promo_campaign.end')
            THEN jsonb_build_object('details', (a.payload - 'key') || jsonb_build_object(
                   'campaignName', (SELECT pc.name FROM core.promo_campaign pc WHERE pc.id = (a.payload ->> 'campaignId')::uuid)))
            ELSE '{}'::jsonb END
$$;

-- ---------------------------------------------------------------- propose (0112, plus store news)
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
  ELSIF p_kind LIKE 'store_news.%' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('core.store_news', 0));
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
  ELSIF p_kind LIKE 'store_news.%' THEN
    -- one waiting store news change at a time, of either kind
    IF EXISTS (SELECT 1 FROM audit.pending_action a WHERE a.state = 'QUEUED' AND a.action IN ('store_news.publish', 'store_news.clear')) THEN
      PERFORM core.fail('CONFLICT', 'a store news change is already waiting; cancel it first');
    END IF;
    IF p_kind = 'store_news.clear' AND (SELECT l.id FROM core.store_news_live() l) IS NULL THEN
      PERFORM core.fail('CONFLICT', 'there is no store news to clear');
    END IF;
    IF v_payload ->> 'endsAt' IS NOT NULL AND (
         (v_payload ->> 'endsAt')::timestamptz <= v_when
         OR (v_payload ->> 'endsAt')::timestamptz > clock_timestamp() + make_interval(days => core.store_news_setting('store_news_max_days'))) THEN
      PERFORM core.fail('VALIDATION_FAILED', format('the end date falls after this change takes effect and within %s days',
                                                     core.store_news_setting('store_news_max_days')));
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
                                   THEN jsonb_build_object('proposed', v_payload - 'key' - 'code') ELSE '{}'::jsonb END
                           || CASE WHEN p_kind = 'store_news.publish'
                                   THEN jsonb_build_object('proposed', v_payload - 'key') ELSE '{}'::jsonb END);
  PERFORM core.admin_action_notify('admin_action_proposed', v_id, p_kind, v_payload ->> 'key', v_when);
  RETURN core.admin_action_json(v_row);
END $$;


-- ---------------------------------------------------------------- run one action (0111, plus store news)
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
  ELSIF a.action IN ('store_news.publish', 'store_news.clear') THEN
    RETURN core.admin_action_apply_store_news(a.id, a.action, v_payload, a.requested_by, COALESCE(a.reason, ''));
  END IF;
  PERFORM core.fail('ADMIN_ACTION_UNKNOWN', 'that kind of action is not allowed');
  RETURN NULL;
END $$;

-- ---------------------------------------------------------------- execute
-- Applies a validated store news change: a new PUBLISH or CLEAR row (never an update). A publish whose end
-- date has passed fails; a clear with nothing live changes nothing.
CREATE FUNCTION core.admin_action_apply_store_news(p_action uuid, p_kind text, p_payload jsonb, p_requested_by uuid,
                                                   p_reason text)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET lock_timeout = '2s' AS $$
DECLARE
  v_ends timestamptz := (p_payload ->> 'endsAt')::timestamptz;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('core.store_news', 0));
  IF p_kind = 'store_news.clear' THEN
    IF (SELECT l.id FROM core.store_news_live() l) IS NULL THEN
      RETURN jsonb_build_object('changed', false);
    END IF;
    INSERT INTO core.store_news (id, action_id, kind) VALUES (core.uuid_v7(), p_action, 'CLEAR');
  ELSE
    IF v_ends IS NOT NULL AND v_ends <= clock_timestamp() THEN
      PERFORM core.fail('CONFIG_VALUE_INVALID', 'the end date has passed');
    END IF;
    INSERT INTO core.store_news (id, action_id, kind, body, link, ends_at)
    VALUES (core.uuid_v7(), p_action, 'PUBLISH', p_payload ->> 'text', p_payload ->> 'link', v_ends);
  END IF;
  PERFORM audit.append_chained(NULL, 'SYSTEM', 'admin_action.execute', 'admin_action', p_action::text, p_reason,
    jsonb_build_object('kind', p_kind, 'key', 'store_news', 'requestedBy', p_requested_by)
    || CASE WHEN p_kind = 'store_news.publish' THEN jsonb_build_object('published', p_payload - 'key') ELSE '{}'::jsonb END);
  RETURN jsonb_build_object('changed', true);
END $$;

-- ---------------------------------------------------------------- the console's read (Super Admin only)
CREATE FUNCTION core.admin_store_news() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_actor uuid := core.admin_actor();
BEGIN
  RETURN jsonb_build_object(
    'serverNow', clock_timestamp(),
    'delaySeconds', core.admin_action_setting('admin_action_delay_seconds'),
    'rules', jsonb_build_object('maxChars', core.store_news_setting('store_news_max_chars'),
                                'maxDays', core.store_news_setting('store_news_max_days')),
    'current', (SELECT CASE WHEN l.id IS NULL THEN NULL
                            ELSE jsonb_build_object('text', l.body, 'link', l.link, 'endsAt', l.ends_at,
                                                    'publishedAt', l.published_at) END
                  FROM core.store_news_live() l),
    'pending', COALESCE((SELECT jsonb_agg(core.admin_action_json(a) ORDER BY a.not_before, a.id)
                           FROM audit.pending_action a
                          WHERE a.state = 'QUEUED' AND a.action IN ('store_news.publish', 'store_news.clear')), '[]'::jsonb));
END $$;

-- ---------------------------------------------------------------- privileges
REVOKE ALL ON FUNCTION core.store_news_setting(text), core.store_news_link_ok(text), core.store_news_text_problem(text),
  core.store_news_validate(text, jsonb), core.store_news_live(), core.public_store_news(),
  core.admin_action_apply_store_news(uuid, text, jsonb, uuid, text), core.admin_store_news()
  FROM PUBLIC, anon, authenticated, app_web, app_pay, app_jobs, npc_worker, research_ro;
GRANT EXECUTE ON FUNCTION core.public_store_news(), core.admin_store_news() TO app_web;
