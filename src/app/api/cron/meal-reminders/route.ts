import { NextResponse } from "next/server";
import webpush from "web-push";
import { createClient } from "@supabase/supabase-js";
import { slotLabel } from "@/lib/meal-slots";

/**
 * Called every 10 minutes by the database's own timer (pg_cron). The token it
 * sends is known only to the database; due_meal_reminders() refuses without it,
 * hands out each alert once, and says whom to alert and on which phones.
 */
type Due = {
  r_user: string; r_slot: string; r_kind: "due" | "missed"; r_day: string;
  r_menu: string[] | null; r_endpoints: { endpoint: string; p256dh: string; auth: string }[];
};

export const maxDuration = 30;

export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as { token?: unknown } | null;
  const token = typeof body?.token === "string" ? body.token : "";
  if (!token) return NextResponse.json({ ok: false }, { status: 401 });

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL, anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const pub = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY, priv = process.env.VAPID_PRIVATE_KEY;
  if (!url || !anon || !pub || !priv) return NextResponse.json({ ok: false, why: "not set up" }, { status: 503 });

  const db = createClient(url, anon, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await db.rpc("due_meal_reminders", { p_token: token });
  if (error) return NextResponse.json({ ok: false }, { status: /not_permitted/.test(error.message) ? 401 : 500 });

  webpush.setVapidDetails(process.env.VAPID_SUBJECT ?? "mailto:hello@example.com", pub, priv);
  const gone: string[] = [];
  let sent = 0;

  await Promise.all(((data ?? []) as Due[]).map(async (d) => {
    const meal = slotLabel(d.r_slot);
    const menu = (d.r_menu ?? []).filter(Boolean);
    const sayUrl = `/log/say?slot=${d.r_slot}&date=${d.r_day}`;
    const payload = JSON.stringify(d.r_kind === "due"
      ? {
          title: `${meal} time`,
          body: menu.length
            ? `Today's menu: ${menu.join(", ")}. After you eat, log it with one tap.`
            : `After you eat, say what you had and it is logged.`,
          url: sayUrl, tag: `meal-${d.r_day}-${d.r_slot}`,
          actions: menu.length
            ? [{ action: "planned", title: "Ate as planned ✓" }, { action: "say", title: "🎤 Say what I ate" }]
            : [{ action: "say", title: "🎤 Say what I ate" }],
          slot: d.r_slot, date: d.r_day,
        }
      : {
          title: `${meal} is not logged yet`,
          body: `You missed logging ${meal.toLowerCase()}. Log it now so today's picture stays complete.`,
          url: sayUrl, tag: `meal-${d.r_day}-${d.r_slot}`,
          actions: menu.length
            ? [{ action: "planned", title: "Ate as planned ✓" }, { action: "say", title: "🎤 Say what I ate" }]
            : [{ action: "say", title: "🎤 Say what I ate" }],
          slot: d.r_slot, date: d.r_day,
        });

    await Promise.all((d.r_endpoints ?? []).map(async (t) => {
      try {
        await webpush.sendNotification({ endpoint: t.endpoint, keys: { p256dh: t.p256dh, auth: t.auth } }, payload, { TTL: 2700 });
        sent++;
      } catch (e) {
        const code = (e as { statusCode?: number }).statusCode;
        if (code === 404 || code === 410) gone.push(t.endpoint);
      }
    }));
  }));

  if (gone.length) await db.rpc("cron_drop_endpoints", { p_token: token, p_endpoints: gone });
  return NextResponse.json({ ok: true, alerts: (data ?? []).length, sent });
}
