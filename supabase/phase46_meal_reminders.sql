-- Meal reminders.
--
-- At each meal time the phone says it is time to eat and to log; if the meal is
-- still not logged later on, a second alert says it was missed. Each person sets
-- their own times. A timer in the database calls the app every 10 minutes; the app
-- asks due_meal_reminders() whom to alert, sends the alerts, and nothing repeats.
-- Safe to run more than once.

-- ── Each person's meal times (empty = the usual time) ────────────
CREATE TABLE IF NOT EXISTS public.meal_reminder_prefs (
  user_id          uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  enabled          boolean NOT NULL DEFAULT true,
  breakfast_at     time,
  lunch_at         time,
  evening_snack_at time,
  dinner_at        time,
  updated_at       timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.meal_reminder_prefs ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'meal_reminder_prefs' AND policyname = 'reminder_prefs_own') THEN
    CREATE POLICY reminder_prefs_own ON public.meal_reminder_prefs FOR ALL TO authenticated
      USING (user_id = (SELECT auth.uid())) WITH CHECK (user_id = (SELECT auth.uid()));
  END IF;
END $$;
REVOKE ALL ON public.meal_reminder_prefs FROM anon;
GRANT SELECT, INSERT, UPDATE ON public.meal_reminder_prefs TO authenticated;

-- ── What has been sent, so nothing repeats ───────────────────────
CREATE TABLE IF NOT EXISTS public.meal_reminders_sent (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  day     date NOT NULL,
  slot    text NOT NULL,
  kind    text NOT NULL CHECK (kind IN ('due', 'missed')),
  sent_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, day, slot, kind)
);
ALTER TABLE public.meal_reminders_sent ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.meal_reminders_sent FROM anon, authenticated;

-- ── The timer's pass: a random token known only to the database ──
CREATE TABLE IF NOT EXISTS public.app_cron_token (
  id    int PRIMARY KEY CHECK (id = 1),
  token text NOT NULL
);
ALTER TABLE public.app_cron_token ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.app_cron_token FROM anon, authenticated;
INSERT INTO public.app_cron_token (id, token)
VALUES (1, replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''))
ON CONFLICT (id) DO NOTHING;

-- ── Whom to alert now ────────────────────────────────────────────
-- 'due'    : from the meal time to 45 minutes after, if the meal is not logged yet
-- 'missed' : from 90 minutes to 150 minutes after, if it is still not logged
-- Only people whose phone has alerts on; never a paused family. Each alert is
-- recorded as sent the moment it is handed out, so it can never repeat.
CREATE OR REPLACE FUNCTION public.due_meal_reminders(p_token text)
RETURNS TABLE (r_user uuid, r_slot text, r_kind text, r_day date, r_menu text[], r_endpoints jsonb)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  rec record;
BEGIN
  IF p_token IS NULL OR NOT EXISTS (SELECT 1 FROM app_cron_token t WHERE t.id = 1 AND t.token = p_token) THEN
    RAISE EXCEPTION 'not_permitted';
  END IF;

  FOR rec IN
    WITH people AS (
      SELECT DISTINCT ON (s.user_id) s.user_id AS uid, m.kutumbh_id AS kid,
             (now() AT TIME ZONE COALESCE(NULLIF(k.time_zone, ''), 'Asia/Kolkata')) AS local_now,
             p.breakfast_at, p.lunch_at, p.evening_snack_at, p.dinner_at
      FROM push_subscriptions s
      JOIN kutumbh_members m ON m.user_id = s.user_id
      JOIN kutumbhs k ON k.id = m.kutumbh_id
      LEFT JOIN kutumbh_limits l ON l.kutumbh_id = m.kutumbh_id
      LEFT JOIN meal_reminder_prefs p ON p.user_id = s.user_id
      WHERE COALESCE(p.enabled, true) AND NOT COALESCE(l.blocked, false)
    ),
    slots AS (
      SELECT pe.uid, pe.kid, pe.local_now, v.slot,
             (pe.local_now::date + v.at) AS at_ts
      FROM people pe
      CROSS JOIN LATERAL (VALUES
        ('breakfast',     COALESCE(pe.breakfast_at,     time '08:30')),
        ('lunch',         COALESCE(pe.lunch_at,         time '13:00')),
        ('evening_snack', COALESCE(pe.evening_snack_at, time '16:30')),
        ('dinner',        COALESCE(pe.dinner_at,        time '20:00'))
      ) AS v(slot, at)
    ),
    due AS (
      SELECT sl.uid, sl.kid, sl.slot, sl.local_now::date AS day,
             CASE
               WHEN sl.local_now >= sl.at_ts AND sl.local_now < sl.at_ts + interval '45 minutes' THEN 'due'
               WHEN sl.local_now >= sl.at_ts + interval '90 minutes' AND sl.local_now < sl.at_ts + interval '150 minutes' THEN 'missed'
             END AS kind
      FROM slots sl
    )
    SELECT d.uid, d.kid, d.slot, d.kind, d.day
    FROM due d
    WHERE d.kind IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM meal_logs ml
                      WHERE ml.user_id = d.uid AND ml.logged_date = d.day AND ml.meal_slot = d.slot)
      AND NOT EXISTS (SELECT 1 FROM meal_reminders_sent x
                      WHERE x.user_id = d.uid AND x.day = d.day AND x.slot = d.slot AND x.kind = d.kind)
  LOOP
    INSERT INTO meal_reminders_sent (user_id, day, slot, kind)
    VALUES (rec.uid, rec.day, rec.slot, rec.kind)
    ON CONFLICT DO NOTHING;

    r_user := rec.uid;
    r_slot := rec.slot;
    r_kind := rec.kind;
    r_day  := rec.day;
    r_menu := ARRAY(SELECT mp.food_name FROM meal_plans mp
                    WHERE mp.kutumbh_id = rec.kid AND mp.planned_date = rec.day AND mp.meal_slot = rec.slot
                    ORDER BY mp.created_at LIMIT 6);
    r_endpoints := (SELECT COALESCE(jsonb_agg(jsonb_build_object('endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth)), '[]'::jsonb)
                    FROM push_subscriptions s WHERE s.user_id = rec.uid);
    RETURN NEXT;
  END LOOP;
END;
$$;
REVOKE ALL ON FUNCTION public.due_meal_reminders(text) FROM public;
GRANT EXECUTE ON FUNCTION public.due_meal_reminders(text) TO anon, authenticated;

-- ── Phones that no longer exist are forgotten ────────────────────
CREATE OR REPLACE FUNCTION public.cron_drop_endpoints(p_token text, p_endpoints text[])
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_token IS NULL OR NOT EXISTS (SELECT 1 FROM app_cron_token t WHERE t.id = 1 AND t.token = p_token) THEN
    RAISE EXCEPTION 'not_permitted';
  END IF;
  DELETE FROM push_subscriptions WHERE endpoint = ANY (p_endpoints);
END;
$$;
REVOKE ALL ON FUNCTION public.cron_drop_endpoints(text, text[]) FROM public;
GRANT EXECUTE ON FUNCTION public.cron_drop_endpoints(text, text[]) TO anon, authenticated;

-- ── The timer: every 10 minutes ──────────────────────────────────
CREATE EXTENSION IF NOT EXISTS pg_cron;
CREATE EXTENSION IF NOT EXISTS pg_net;

SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname = 'meal-reminders';
SELECT cron.schedule(
  'meal-reminders',
  '*/10 * * * *',
  $job$
    SELECT net.http_post(
      url := 'https://my-kutumbh.vercel.app/api/cron/meal-reminders',
      body := jsonb_build_object('token', (SELECT token FROM public.app_cron_token WHERE id = 1)),
      headers := '{"Content-Type": "application/json"}'::jsonb,
      timeout_milliseconds := 25000
    );
  $job$
);
