-- The Super Admin's view of the daily reconciliation (PRD R16 data operations: reconciliation history; decisions.md #20).
--
--  * core.admin_reconciliation(limit) (app_web, Super Admin only, FORBIDDEN for anyone else before anything is read):
--    the purchases switch (enabled, since when, and whether it is off BECAUSE of a reconciliation run: the switch is
--    off and its updated_at is the moment a run switched it off, so a later manual change clears the claim) and the
--    most recent runs with their totals and failing terms. No person anywhere.
--  * core.admin_status() (0057's) gains `purchases` so the console's other pages can show the banner.
--  * core.admin_health() (0072's) gains `reconciliation`: the last run's time and status ('ok', 'mismatch' or 'never')
--    and the failing term names.
-- Turning purchases back on stays core.admin_set_switch (0037), a Super Admin action that is audited like any switch.

CREATE FUNCTION core.purchases_switch_view() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT jsonb_build_object(
    'enabled', COALESCE(sw.enabled, false),
    'updatedAt', sw.updated_at,
    'offByReconciliation', COALESCE(NOT sw.enabled, false)
      AND EXISTS (SELECT 1 FROM core.reconciliation_run r WHERE r.purchases_switched_off AND r.switch_off_at = sw.updated_at))
    FROM (SELECT 1) one LEFT JOIN core.system_switch sw ON sw.name = 'purchases'
$$;

CREATE FUNCTION core.admin_reconciliation(p_limit int DEFAULT 30) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_actor uuid := core.admin_actor();   -- FORBIDDEN for anyone else, before anything is read
  v_limit int := GREATEST(1, LEAST(COALESCE(p_limit, 30), 100));
BEGIN
  RETURN jsonb_build_object(
    'purchases', core.purchases_switch_view(),
    'runs', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'id', r.id, 'ranAt', r.ran_at, 'ok', r.ok, 'failingTerms', to_jsonb(r.failing_terms),
               'switchedOff', r.purchases_switched_off, 'totals', r.totals) ORDER BY r.ran_at DESC, r.id DESC)
        FROM (SELECT * FROM core.reconciliation_run x ORDER BY x.ran_at DESC, x.id DESC LIMIT v_limit) r), '[]'::jsonb));
END $$;

CREATE OR REPLACE FUNCTION core.admin_status() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_actor uuid := core.admin_actor();   -- FORBIDDEN for anyone else, before anything is read
  v_sw    core.system_switch;
BEGIN
  SELECT * INTO v_sw FROM core.system_switch sw WHERE sw.name = 'publication';
  RETURN jsonb_build_object(
    'publication', jsonb_build_object('enabled', COALESCE(v_sw.enabled, false), 'updatedAt', v_sw.updated_at),
    'purchases', core.purchases_switch_view(),
    'moderationOverdue', core.moderation_overdue(),
    'screeningStalled', core.moderation_screening_stalled(),
    'needsReview', (SELECT count(*) FROM core.listing_submission s WHERE s.state = 'NEEDS_REVIEW'),
    'openReportCases', (SELECT count(*) FROM core.report_case rc WHERE rc.status = 'OPEN'),
    'openAppeals', (SELECT count(*) FROM core.appeal a WHERE a.status = 'OPEN'));
END $$;

CREATE OR REPLACE FUNCTION core.admin_health() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_migration text;
  v_run       core.reconciliation_run;
BEGIN
  PERFORM core.admin_actor();   -- FORBIDDEN unless the signed-in Super Admin
  IF to_regclass('public.schema_migrations') IS NOT NULL THEN
    EXECUTE 'SELECT max(version) FROM public.schema_migrations' INTO v_migration;
  END IF;
  SELECT * INTO v_run FROM core.reconciliation_run r ORDER BY r.ran_at DESC, r.id DESC LIMIT 1;
  RETURN jsonb_build_object(
    'migrationVersion', v_migration,
    'phoneVerification', core.phone_verification_mode(),
    'sessionMaxAgeSeconds', core.session_max_age_seconds(),
    'jobsLastRunAt', (SELECT to_char(h.last_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
                        FROM core.jobs_heartbeat h WHERE h.kind = 'run'),
    'jobsRuns', (SELECT h.runs FROM core.jobs_heartbeat h WHERE h.kind = 'run'),
    'reconciliation', jsonb_build_object(
      'lastRunAt', CASE WHEN v_run.id IS NULL THEN NULL
                        ELSE to_char(v_run.ran_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') END,
      'status', CASE WHEN v_run.id IS NULL THEN 'never' WHEN v_run.ok THEN 'ok' ELSE 'mismatch' END,
      'failingTerms', COALESCE(to_jsonb(v_run.failing_terms), '[]'::jsonb),
      'purchasesEnabled', core.switch_on('purchases')));
END $$;

REVOKE ALL ON FUNCTION core.purchases_switch_view(), core.admin_reconciliation(int)
  FROM PUBLIC, anon, authenticated, app_web, app_pay, app_jobs, npc_worker, research_ro;
GRANT EXECUTE ON FUNCTION core.admin_reconciliation(int) TO app_web;
-- admin_status and admin_health keep their grants (CREATE OR REPLACE does not change them)
