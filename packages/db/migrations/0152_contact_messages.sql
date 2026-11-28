-- The public "Contact us" form (wave 2; docs/decisions.md #27).
--
--  * private.contact_message: personal data, so in the private schema, with row-level security and no
--    policy and no privilege for any application role; every read and write is a definer function.
--    A message has a fixed topic (core.contact_topics(), CONTACT_TOPICS in core), a body of 1 to
--    `contact_body_max_chars` (1000) characters and the screening flags the web server found
--    (review-only codes; a REJECTED message never arrives). A signed-in sender is linked by user id
--    and gives no address (the account is the way back); a signed-out sender may give a reply address,
--    which the web server encrypts with FIELD_KEY (AES-256-GCM, bound to `contact_message:<message id>`)
--    before it reaches the database: the column holds ciphertext only and the database never sees the
--    address. Nothing about the address or the body is in any log, outbox row or audit row.
--  * The body backstop: no control or hidden characters (a newline allowed), no link, email, phone or
--    long digit run (so no card number), as for reviews (0079). The web server's screening is the
--    first check.
--  * Limits in the database (the web server also limits per address and per account, from
--    configuration): a signed-in account sends at most `contact_messages_per_account_per_day` (5) in 24
--    hours (under its own advisory lock, so parallel sends cannot pass it); all signed-out senders
--    together at most `contact_guest_messages_per_hour` (100) an hour, a flood backstop under one lock.
--  * The Super Admin's console: core.admin_contact_messages (list: topic, status, flags, an excerpt,
--    whether the sender was signed in and gave an address; never the address), core.admin_contact_message
--    (detail: the body and, for a signed-in sender, their public username; never the address),
--    core.admin_contact_reveal_email (the ciphertext, for the web server to decrypt: needs a sign-in
--    within the last five minutes and writes an audit row every time) and
--    core.admin_contact_mark_handled (OPEN -> HANDLED, audited). Rows are never edited otherwise; a
--    message is deleted with its account (ON DELETE CASCADE from auth.users).

-- ---------------------------------------------------------------- settings and allow-lists
CREATE FUNCTION core.contact_topics() RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT ARRAY['ORDER', 'PAYMENT', 'SELLING', 'ACCOUNT', 'BUG', 'FEEDBACK', 'OTHER']
$$;

CREATE FUNCTION core.contact_flag_codes() RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT ARRAY['OFFICIAL', 'BRAND', 'CAPS', 'WATCH']
$$;

CREATE FUNCTION core.contact_setting(p_key text) RETURNS int
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT GREATEST(d.lo, LEAST(core.config_int(core.current_config_id(), ARRAY[d.key], d.dflt), d.hi))::int
    FROM (VALUES ('contact_body_max_chars', 1000, 100, 1000),
                 ('contact_messages_per_account_per_day', 5, 1, 100),
                 ('contact_guest_messages_per_hour', 100, 1, 10000),
                 ('contact_admin_page_size', 50, 1, 100)) AS d(key, dflt, lo, hi)
   WHERE d.key = p_key
$$;

-- ---------------------------------------------------------------- the table
CREATE TABLE private.contact_message (
  id              uuid PRIMARY KEY,
  user_id         uuid REFERENCES auth.users (id) ON DELETE CASCADE,
  topic           text NOT NULL CHECK (topic IN ('ORDER', 'PAYMENT', 'SELLING', 'ACCOUNT', 'BUG', 'FEEDBACK', 'OTHER')),
  body            text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 1000),
  reply_email_enc bytea CHECK (reply_email_enc IS NULL OR octet_length(reply_email_enc) BETWEEN 32 AND 512),
  flags           text[] NOT NULL DEFAULT '{}' CHECK (flags <@ ARRAY['OFFICIAL', 'BRAND', 'CAPS', 'WATCH']),
  status          text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'HANDLED')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  handled_at      timestamptz,
  CHECK ((status = 'HANDLED') = (handled_at IS NOT NULL)),
  CHECK (user_id IS NULL OR reply_email_enc IS NULL)
);
CREATE INDEX contact_message_list ON private.contact_message (status, created_at DESC, id DESC);
CREATE INDEX contact_message_account ON private.contact_message (user_id, created_at) WHERE user_id IS NOT NULL;
CREATE INDEX contact_message_guest ON private.contact_message (created_at) WHERE user_id IS NULL;

-- Only the status moves, and only OPEN -> HANDLED; nothing else of a message ever changes.
CREATE FUNCTION private.guard_contact_message() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF (NEW.id, NEW.user_id, NEW.topic, NEW.body, NEW.reply_email_enc, NEW.flags, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.user_id, OLD.topic, OLD.body, OLD.reply_email_enc, OLD.flags, OLD.created_at)
     OR NOT (OLD.status = 'OPEN' AND NEW.status = 'HANDLED') THEN
    RAISE EXCEPTION 'a contact message only moves from OPEN to HANDLED' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard BEFORE UPDATE ON private.contact_message
  FOR EACH ROW EXECUTE FUNCTION private.guard_contact_message();

ALTER TABLE private.contact_message ENABLE ROW LEVEL SECURITY;
CREATE POLICY owner_only ON private.contact_message USING (false) WITH CHECK (false);
REVOKE ALL ON private.contact_message FROM PUBLIC, anon, authenticated, app_web, app_pay, app_jobs, npc_worker, research_ro;

-- ---------------------------------------------------------------- send
-- The sender is the session's actor, or nobody (signed out). Returns {id}.
CREATE FUNCTION core.contact_submit(p_id uuid, p_topic text, p_body text, p_reply_email_enc bytea, p_flags text[])
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET lock_timeout = '2s'
  SET statement_timeout = '5s' AS $$
DECLARE
  v_actor uuid := core.actor_id();
  v_body  text := btrim(COALESCE(p_body, ''));
  v_flags text[] := COALESCE(p_flags, '{}');
  v_text  text;
BEGIN
  IF p_id IS NULL THEN
    PERFORM core.fail('VALIDATION_FAILED', 'a message needs an id');
  END IF;
  IF p_topic IS NULL OR NOT (p_topic = ANY (core.contact_topics())) THEN
    PERFORM core.fail('VALIDATION_FAILED', 'choose one of the topics');
  END IF;
  IF char_length(v_body) NOT BETWEEN 1 AND core.contact_setting('contact_body_max_chars') THEN
    PERFORM core.fail('VALIDATION_FAILED', format('a message is 1 to %s characters', core.contact_setting('contact_body_max_chars')));
  END IF;
  IF replace(v_body, E'\n', '') ~ '[[:cntrl:]]' OR core.has_invisible(v_body) THEN
    PERFORM core.fail('VALIDATION_FAILED', 'a message may not contain control or hidden characters');
  END IF;
  v_text := core.ascii_digits(v_body);
  IF v_text ~* '(https?://|www\.)' OR v_text ~ '[^[:space:]@]+@[^[:space:]@]+\.[[:alpha:]]{2,}'
     OR v_text ~ '[[:alpha:]][[:alnum:]-]+\.[[:alpha:]]{2}'
     OR v_text ~* '\mdot\s+[[:alpha:]]{2,3}\s+slash\M'
     OR EXISTS (SELECT 1 FROM regexp_matches(v_text, '([0-9][0-9 ().+/-]*)', 'g') m
                 WHERE char_length(regexp_replace(m[1], '[^0-9]', '', 'g')) >= 10) THEN
    PERFORM core.fail('VALIDATION_FAILED', 'a message may not contain links, contact details or long numbers');
  END IF;
  IF NOT (v_flags <@ core.contact_flag_codes()) THEN
    PERFORM core.fail('VALIDATION_FAILED', 'unknown screening flag');
  END IF;
  IF p_reply_email_enc IS NOT NULL AND v_actor IS NOT NULL THEN
    PERFORM core.fail('VALIDATION_FAILED', 'signed in, the reply goes to your account');
  END IF;
  IF p_reply_email_enc IS NOT NULL AND octet_length(p_reply_email_enc) NOT BETWEEN 32 AND 512 THEN
    PERFORM core.fail('VALIDATION_FAILED', 'the reply address is not sealed');
  END IF;
  IF v_actor IS NOT NULL THEN
    PERFORM core.lock_actor('core.contact_message', v_actor);
    IF (SELECT count(*) FROM private.contact_message m
         WHERE m.user_id = v_actor AND m.created_at > clock_timestamp() - interval '24 hours')
       >= core.contact_setting('contact_messages_per_account_per_day') THEN
      PERFORM core.fail('RATE_LIMITED', 'you have sent the most messages for today; try again tomorrow');
    END IF;
  ELSE
    PERFORM pg_advisory_xact_lock(hashtextextended('core.contact_message.guest', 0));
    IF (SELECT count(*) FROM private.contact_message m
         WHERE m.user_id IS NULL AND m.created_at > clock_timestamp() - interval '1 hour')
       >= core.contact_setting('contact_guest_messages_per_hour') THEN
      PERFORM core.fail('RATE_LIMITED', 'too many messages right now; try again later');
    END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM private.contact_message m WHERE m.id = p_id) THEN
    PERFORM core.fail('CONFLICT', 'that message was already sent');
  END IF;
  INSERT INTO private.contact_message (id, user_id, topic, body, reply_email_enc, flags, created_at)
  VALUES (p_id, v_actor, p_topic, v_body, p_reply_email_enc,
          ARRAY(SELECT DISTINCT f FROM unnest(v_flags) f ORDER BY 1), clock_timestamp());
  -- ids and the topic only: no person, no address, no text (invariant 8)
  INSERT INTO audit.outbox (event_id, type, aggregate_id, payload, payload_version)
  VALUES (core.uuid_v7(), 'contact_message_received', p_id, jsonb_build_object('messageId', p_id, 'topic', p_topic), 1);
  RETURN jsonb_build_object('id', p_id);
END $$;

-- ---------------------------------------------------------------- the console (Super Admin only)
CREATE FUNCTION core.contact_message_json(m private.contact_message, p_detail boolean) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT jsonb_build_object(
    'id', m.id, 'topic', m.topic, 'status', m.status, 'flags', to_jsonb(m.flags),
    'signedIn', m.user_id IS NOT NULL, 'hasReplyEmail', m.reply_email_enc IS NOT NULL,
    'createdAt', m.created_at, 'handledAt', m.handled_at)
  || CASE WHEN p_detail
          THEN jsonb_build_object('body', m.body,
                                  'username', (SELECT up.handle FROM core.user_profile up WHERE up.id = m.user_id))
          ELSE jsonb_build_object('excerpt', left(m.body, 120)) END
$$;

CREATE FUNCTION core.admin_contact_messages(p_status text, p_page int) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_actor uuid := core.admin_actor();
  v_size  int := core.contact_setting('contact_admin_page_size');
  v_page  int := GREATEST(COALESCE(p_page, 1), 1);
  v_total bigint;
BEGIN
  IF p_status IS NULL OR p_status NOT IN ('OPEN', 'HANDLED', 'ALL') THEN
    PERFORM core.fail('VALIDATION_FAILED', 'status is OPEN, HANDLED or ALL');
  END IF;
  SELECT count(*) INTO v_total FROM private.contact_message m WHERE p_status = 'ALL' OR m.status = p_status;
  RETURN jsonb_build_object(
    'items', COALESCE((SELECT jsonb_agg(core.contact_message_json(x, false) ORDER BY x.created_at DESC, x.id DESC)
                         FROM (SELECT * FROM private.contact_message m
                                WHERE p_status = 'ALL' OR m.status = p_status
                                ORDER BY m.created_at DESC, m.id DESC
                                LIMIT v_size OFFSET (v_page - 1) * v_size) x), '[]'::jsonb),
    'page', v_page, 'pageSize', v_size, 'total', v_total,
    'totalPages', GREATEST(1, ceil(v_total::numeric / v_size))::int,
    'openCount', (SELECT count(*) FROM private.contact_message m WHERE m.status = 'OPEN'));
END $$;

CREATE FUNCTION core.admin_contact_message(p_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_actor uuid := core.admin_actor();
  v_m     private.contact_message;
BEGIN
  SELECT * INTO v_m FROM private.contact_message m WHERE m.id = p_id;
  IF NOT FOUND THEN
    PERFORM core.fail('NOT_FOUND', 'no such message');
  END IF;
  RETURN core.contact_message_json(v_m, true);
END $$;

-- The sealed reply address, for the web server to open: a recent sign-in, and an audit row every time.
CREATE FUNCTION core.admin_contact_reveal_email(p_id uuid) RETURNS bytea
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET lock_timeout = '2s' AS $$
DECLARE
  v_actor uuid := core.admin_actor();
  v_enc   bytea;
BEGIN
  PERFORM core.require_recent_sign_in();
  SELECT m.reply_email_enc INTO v_enc FROM private.contact_message m WHERE m.id = p_id;
  IF v_enc IS NULL THEN
    PERFORM core.fail('NOT_FOUND', 'this message has no reply address');
  END IF;
  PERFORM core.admin_audit(v_actor, 'contact_message.reveal_email', 'contact_message', p_id::text, NULL, '{}'::jsonb);
  RETURN v_enc;
END $$;

CREATE FUNCTION core.admin_contact_mark_handled(p_id uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET lock_timeout = '2s' AS $$
DECLARE
  v_actor uuid := core.admin_actor();
  v_m     private.contact_message;
BEGIN
  SELECT * INTO v_m FROM private.contact_message m WHERE m.id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM core.fail('NOT_FOUND', 'no such message');
  END IF;
  IF v_m.status <> 'OPEN' THEN
    PERFORM core.fail('CONFLICT', 'this message is already handled');
  END IF;
  UPDATE private.contact_message m SET status = 'HANDLED', handled_at = clock_timestamp() WHERE m.id = p_id
  RETURNING * INTO v_m;
  PERFORM core.admin_audit(v_actor, 'contact_message.handled', 'contact_message', p_id::text, NULL,
                           jsonb_build_object('topic', v_m.topic));
  RETURN core.contact_message_json(v_m, true);
END $$;

-- ---------------------------------------------------------------- privileges
REVOKE ALL ON FUNCTION core.contact_topics(), core.contact_flag_codes(), core.contact_setting(text),
  private.guard_contact_message(), core.contact_submit(uuid, text, text, bytea, text[]),
  core.contact_message_json(private.contact_message, boolean), core.admin_contact_messages(text, int),
  core.admin_contact_message(uuid), core.admin_contact_reveal_email(uuid), core.admin_contact_mark_handled(uuid)
  FROM PUBLIC, anon, authenticated, app_web, app_pay, app_jobs, npc_worker, research_ro;
GRANT EXECUTE ON FUNCTION core.contact_submit(uuid, text, text, bytea, text[]), core.admin_contact_messages(text, int),
  core.admin_contact_message(uuid), core.admin_contact_reveal_email(uuid), core.admin_contact_mark_handled(uuid)
  TO app_web;
