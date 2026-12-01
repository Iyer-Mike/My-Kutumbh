"use client";

import { useEffect, useMemo, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { REMINDER_SLOTS } from "@/lib/log-nutrition";
import { slotLabel } from "@/lib/meal-slots";

type Prefs = { enabled: boolean } & Record<(typeof REMINDER_SLOTS)[number]["column"], string>;
const usual = (): Prefs => ({
  enabled: true,
  ...Object.fromEntries(REMINDER_SLOTS.map((s) => [s.column, s.usual])),
} as Prefs);

/**
 * Each person's own meal times. At that time the phone says it is time to log;
 * if the meal is still not logged 1½ hours later, a second alert says it was missed.
 */
export default function MealReminderTimes({ userId }: { userId: string }) {
  const supabase = useMemo(() => createClient(), []);
  const [prefs, setPrefs] = useState<Prefs>(usual);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    supabase.from("meal_reminder_prefs").select("enabled, breakfast_at, lunch_at, evening_snack_at, dinner_at")
      .eq("user_id", userId).maybeSingle()
      .then(({ data }) => {
        if (data) {
          const p = usual();
          p.enabled = data.enabled !== false;
          for (const s of REMINDER_SLOTS) {
            const v = (data as Record<string, string | null>)[s.column];
            if (v) p[s.column] = v.slice(0, 5);
          }
          setPrefs(p);
        }
        setLoaded(true);
      });
  }, [supabase, userId]);

  async function save(next: Prefs) {
    setPrefs(next); setBusy(true); setNote(null);
    const row = { user_id: userId, enabled: next.enabled, updated_at: new Date().toISOString(),
      ...Object.fromEntries(REMINDER_SLOTS.map((s) => [s.column, next[s.column] || null])) };
    const { error } = await supabase.from("meal_reminder_prefs").upsert(row, { onConflict: "user_id" });
    setBusy(false);
    setNote(error ? "Not saved. Please try again." : "Saved.");
  }

  if (!loaded) return null;
  return (
    <section className="rounded-2xl px-4 py-4" style={{ background: "#FFFFFF", border: "1px solid #E4DAF3" }}>
      <div className="flex items-center justify-between gap-3">
        <p className="text-xs font-semibold uppercase tracking-widest m-0" style={{ color: "#6A6180" }}>Meal reminders</p>
        <label className="flex items-center gap-2 text-sm font-semibold" style={{ color: "#241C33" }}>
          <input type="checkbox" checked={prefs.enabled} disabled={busy} onChange={(e) => save({ ...prefs, enabled: e.target.checked })} className="w-5 h-5" />
          {prefs.enabled ? "On" : "Off"}
        </label>
      </div>
      <p className="text-sm m-0 mt-2" style={{ color: "#241C33", lineHeight: 1.5 }}>
        At each time, your phone reminds you to log the meal. If it is still not logged an hour and a half later, you get one more reminder. No reminder comes for a meal you have already logged.
      </p>
      {prefs.enabled && (
        <div className="grid grid-cols-2 gap-2 mt-3">
          {REMINDER_SLOTS.map((s) => (
            <label key={s.slot} className="grid gap-1 text-xs font-semibold" style={{ color: "#6A6180" }}>
              {slotLabel(s.slot)}
              <input type="time" value={prefs[s.column]} disabled={busy}
                onChange={(e) => setPrefs({ ...prefs, [s.column]: e.target.value })}
                onBlur={() => save(prefs)}
                className="rounded-lg px-2 py-2 text-sm" style={{ border: "1.5px solid #CBB4EE", color: "#241C33" }} />
            </label>
          ))}
        </div>
      )}
      <p className="text-xs m-0 mt-2" style={{ color: "#6A6180" }}>
        Reminders arrive only on phones where Phone alerts are turned on, above.{note ? ` ${note}` : ""}
      </p>
    </section>
  );
}
