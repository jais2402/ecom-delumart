-- Wave 2 review fixes (docs/decisions.md #27).
--
--  M1. Long digit runs hid behind other punctuation: "4111,1111,1111,1111" and "98765_43210" passed the
--      text backstops, whose pattern joined digits only across spaces, dashes, dots, brackets, plus and
--      slash. core.has_long_digit_run joins digits across ANY non-letter separator (any whitespace and at
--      most three other characters between two digits; a currency sign starts a new run, so a list of
--      prices is not one number) with the same threshold (10 digits). core.has_payment_code refuses an
--      explicit CVV, CVC, PIN or OTP with its 3 to 6 digits. Both are the rules of screenText in core
--      (DIGIT_RUN, PAYMENT_CODE).
--  m1. core.has_spelled_link: single letters spaced around a dot ("e v i l . c o m"), a bracketed dot
--      ("evil(.)com") and a middle dot between letters with no space ("evil·com") (SPELLED_LINK in core).
--  Every backstop that used the old digit-run pattern is re-created from its LATEST definition with only
--  that clause replaced: core.admin_reason (0037), core.review_check_input (0079),
--  core.store_news_text_problem (0151) and core.contact_submit (0152). Listing and shop text have no SQL
--  digit-run backstop; the screening job screens them with screenText (fixed in core).
--  m2. core.contact_submit: when the signed-out cap refuses, one `contact_guest_cap_reached` outbox alert per
--      clock hour (hour and cap only); the refusal is returned as {refused: 'RATE_LIMITED'} instead of raised
--      so the alert commits (the pattern of core.record_handle, 0142).

-- ---------------------------------------------------------------- the shared rules
CREATE FUNCTION core.has_long_digit_run(p text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1
      FROM regexp_matches(core.ascii_digits(COALESCE(p, '')),
                          '([0-9]([[:space:]]*[^[:alpha:][:space:]0-9₹$€£]{0,3}[[:space:]]*[0-9])*)', 'g') m
     WHERE char_length(regexp_replace(m[1], '[^0-9]', '', 'g')) >= 10)
$$;

CREATE FUNCTION core.has_payment_code(p text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT core.ascii_digits(lower(COALESCE(p, '')))
         ~ '(^|[^[:alnum:]])(cvv2?|cvc2?|pin|otp)([[:space:]]+(is|was|no|number|code))?[^[:alpha:]0-9]{0,5}[0-9]{3,6}([^0-9]|$)'
$$;

CREATE FUNCTION core.has_spelled_link(p text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT COALESCE(p, '') ~ '(^|[^[:alnum:]])([[:alpha:]][[:space:]]+){2,}\.([[:space:]]*[[:alpha:]]([^[:alnum:]]|$)){2,}'
      OR COALESCE(p, '') ~ '[[:alnum:]][[:space:]]*[([{][[:space:]]*\.[[:space:]]*[])}][[:space:]]*[[:alpha:]]{2}'
      OR COALESCE(p, '') ~ '[[:alpha:]][·•∙⋅][[:alpha:]]{2}'
$$;

-- ---------------------------------------------------------------- moderation reasons (0037, new rules)
CREATE OR REPLACE FUNCTION core.admin_reason(p_reason text) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_reason text := btrim(COALESCE(p_reason, ''));
BEGIN
  IF char_length(v_reason) NOT BETWEEN 5 AND 500 THEN
    PERFORM core.fail('VALIDATION_FAILED', 'a reason is 5 to 500 characters');
  END IF;
  IF v_reason ~ '[[:cntrl:]]' THEN
    PERFORM core.fail('VALIDATION_FAILED', 'a reason may not contain control characters');
  END IF;
  IF v_reason ~ '@' OR v_reason ~* '(https?://|www\.)'
     OR core.has_long_digit_run(v_reason) OR core.has_payment_code(v_reason) OR core.has_spelled_link(v_reason) THEN
    PERFORM core.fail('VALIDATION_FAILED', 'a reason may not contain contact details or links');
  END IF;
  RETURN v_reason;
END $$;


-- ---------------------------------------------------------------- reviews (0079, new rules)
CREATE OR REPLACE FUNCTION core.review_check_input(p_rating int, p_title text, p_body text) RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_title_max int := core.review_limit('review_title_max_chars');
  v_body_max  int := core.review_limit('review_body_max_chars');
  v_text      text;
BEGIN
  IF p_rating IS NULL OR p_rating NOT BETWEEN 1 AND 5 THEN
    PERFORM core.fail('REVIEW_INVALID', 'a rating is a whole number from 1 to 5');
  END IF;
  IF p_title IS NOT NULL AND (char_length(p_title) > v_title_max OR p_title ~ '[[:cntrl:]]') THEN
    PERFORM core.fail('REVIEW_INVALID', format('a title is at most %s characters on one line', v_title_max));
  END IF;
  IF p_body IS NOT NULL AND (char_length(p_body) > v_body_max OR replace(p_body, E'\n', '') ~ '[[:cntrl:]]') THEN
    PERFORM core.fail('REVIEW_INVALID', format('a review is at most %s characters', v_body_max));
  END IF;
  v_text := COALESCE(p_title, '') || E'\n' || COALESCE(p_body, '');
  IF core.has_invisible(v_text) THEN
    PERFORM core.fail('REVIEW_INVALID', 'a review may not contain invisible or formatting characters');
  END IF;
  v_text := core.ascii_digits(v_text);
  IF v_text ~* '(https?://|www\.)' OR v_text ~ '[^[:space:]@]+@[^[:space:]@]+\.[[:alpha:]]{2,}'
     OR v_text ~ '[[:alpha:]][[:alnum:]-]+\.[[:alpha:]]{2}'
     OR v_text ~* '\mdot\s+[[:alpha:]]{2,3}\s+slash\M'
     OR core.has_long_digit_run(v_text) OR core.has_payment_code(v_text) OR core.has_spelled_link(v_text) THEN
    PERFORM core.fail('REVIEW_INVALID', 'a review may not contain links, contact details or long numbers');
  END IF;
END $$;


-- ---------------------------------------------------------------- store news text (0151, new rules)
CREATE OR REPLACE FUNCTION core.store_news_text_problem(p_text text) RETURNS text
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
     OR core.has_long_digit_run(v_text) OR core.has_payment_code(v_text) OR core.has_spelled_link(v_text) THEN
    RETURN 'an announcement may not contain links, contact details or long numbers (use the link field)';
  END IF;
  RETURN NULL;
END $$;


-- ---------------------------------------------------------------- contact messages (0152, new rules and the flood alert)
CREATE OR REPLACE FUNCTION core.contact_submit(p_id uuid, p_topic text, p_body text, p_reply_email_enc bytea, p_flags text[])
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
     OR core.has_long_digit_run(v_text) OR core.has_payment_code(v_text) OR core.has_spelled_link(v_text) THEN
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
      -- m2: the flood is noticed: one alert per clock hour (the event id is derived from the hour, so a second
      -- refusal in the same hour adds nothing); no person, no text. Answered, not raised, so the alert commits.
      INSERT INTO audit.outbox (event_id, type, aggregate_id, payload, payload_version)
      VALUES (md5('contact_guest_cap:' || to_char(date_trunc('hour', clock_timestamp() AT TIME ZONE 'UTC'),
                                                  'YYYY-MM-DD"T"HH24'))::uuid,
              'contact_guest_cap_reached', NULL,
              jsonb_build_object('hour', date_trunc('hour', clock_timestamp() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC',
                                 'cap', core.contact_setting('contact_guest_messages_per_hour')), 1)
      ON CONFLICT (event_id) DO NOTHING;
      RETURN jsonb_build_object('refused', 'RATE_LIMITED');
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


-- ---------------------------------------------------------------- privileges
REVOKE ALL ON FUNCTION core.has_long_digit_run(text), core.has_payment_code(text), core.has_spelled_link(text)
  FROM PUBLIC, anon, authenticated, app_web, app_pay, app_jobs, npc_worker, research_ro;
