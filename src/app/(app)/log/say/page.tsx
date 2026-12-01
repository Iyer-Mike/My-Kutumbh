"use client";

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { SLOTS, isSlot, slotLabel, type Slot } from "@/lib/meal-slots";
import { VOICE_LANGS, MAX_MEAL_TEXT } from "@/lib/meal-parse";
import { dayLabel, todayLocal } from "@/lib/dates";
import { useFamilyTimeZone } from "@/lib/family-time";
import { DISH_TYPES, dishTypeOf, type DishType } from "@/lib/food-taxonomy";
import { LOG_FOOD_COLS, defaultQty, logRow, nutritionFor, slotForTime, stepFor, unitOf, type LogFood } from "@/lib/log-nutrition";

// The browser's own speech recogniser; not every browser has one
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function recogniser(): any | null {
  if (typeof window === "undefined") return null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const w = window as any;
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

type Line = { food: LogFood; qty: number };
const LANG_KEY = "mk-voice-lang";
const fmt = (q: number) => (q === 0.5 ? "½" : q === 1.5 ? "1½" : String(q));

/**
 * Logging a meal in one go, on one screen: speak, check and correct the dishes,
 * save. Opened from a meal alert, from Home, or from the Log page.
 */
function SayMeal() {
  const params = useSearchParams();
  const router = useRouter();
  const tz = useFamilyTimeZone();
  const supabase = useMemo(() => createClient(), []);

  const today = todayLocal(tz);
  const date = /^\d{4}-\d{2}-\d{2}$/.test(params.get("date") ?? "") ? params.get("date")! : today;
  const nowHHMM = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: tz }).format(new Date());
  const [slot, setSlot] = useState<Slot>(() => {
    const s = params.get("slot");
    return isSlot(s) ? s : (slotForTime(nowHHMM) as Slot);
  });

  const [userId, setUserId] = useState<string | null>(null);
  const [kutumbhId, setKutumbhId] = useState<string | null>(null);
  const [adding, setAdding] = useState<string | null>(null);   // the phrase being added as a family dish
  const [already, setAlready] = useState(0);
  const [lang, setLang] = useState<string>(VOICE_LANGS[0].code);
  const [text, setText] = useState("");
  const [listening, setListening] = useState(false);
  const [busy, setBusy] = useState(false);
  const [lines, setLines] = useState<Line[]>([]);
  const [missed, setMissed] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string[] | null>(null);
  const [search, setSearch] = useState("");
  const [found, setFound] = useState<LogFood[]>([]);
  const rec = useRef<{ stop: () => void } | null>(null);
  const heard = useRef("");
  const [canListen, setCanListen] = useState(false);

  useEffect(() => {
    setCanListen(recogniser() != null);
    try { const l = localStorage.getItem(LANG_KEY); if (l && VOICE_LANGS.some((v) => v.code === l)) setLang(l); } catch { /* private mode */ }
    supabase.auth.getUser().then(async ({ data: { user } }) => {
      setUserId(user?.id ?? null);
      if (!user) return;
      const { data } = await supabase.from("kutumbh_members").select("kutumbh_id").eq("user_id", user.id).limit(1).maybeSingle();
      setKutumbhId((data?.kutumbh_id as string | undefined) ?? null);
    });
  }, [supabase]);

  // What is already logged for this meal, so nothing is entered twice without knowing
  useEffect(() => {
    if (!userId) return;
    supabase.from("meal_logs").select("id", { count: "exact", head: true })
      .eq("user_id", userId).eq("logged_date", date).eq("meal_slot", slot)
      .then(({ count }) => setAlready(count ?? 0));
  }, [supabase, userId, date, slot, saved]);

  /** Words → dishes from the family's list; added to what is already on the screen. */
  const find = useCallback(async (words: string) => {
    if (!words.trim()) return;
    setBusy(true); setError(null);
    try {
      const res = await fetch("/api/parse-meal", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: words }) });
      const data = await res.json();
      if (!res.ok) { setError(data.error ?? "Couldn't read that. Please try again."); return; }
      const items = (data.items ?? []) as { phrase: string; quantity: number; food: LogFood | null }[];
      setLines((prev) => {
        const next = [...prev];
        for (const i of items) {
          if (!i.food) continue;
          const at = next.findIndex((l) => l.food.id === i.food!.id);
          const q = i.quantity > 0 ? i.quantity : defaultQty(unitOf(i.food));
          if (at >= 0) next[at] = { ...next[at], qty: next[at].qty + q }; else next.push({ food: i.food, qty: q });
        }
        return next;
      });
      setMissed((prev) => [...prev, ...items.filter((i) => !i.food).map((i) => i.phrase)]);
    } catch {
      setError("No connection. Please try again.");
    } finally { setBusy(false); }
  }, []);

  function listen() {
    const R = recogniser();
    if (!R) return;
    if (listening) { rec.current?.stop(); return; }
    const r = new R();
    r.lang = lang; r.interimResults = false; r.maxAlternatives = 1;
    heard.current = "";
    r.onresult = (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => {
      heard.current = Array.from(e.results).map((x) => x[0].transcript).join(" ").trim();
      setText((t) => `${t} ${heard.current}`.trim().slice(0, MAX_MEAL_TEXT));
    };
    r.onerror = (e: { error?: string }) => {
      setListening(false);
      setError(e.error === "not-allowed"
        ? "The microphone is not allowed. Allow it for this site, or type the meal instead."
        : "Couldn't hear that. Tap the mic and try again, or type it.");
    };
    // As soon as they stop speaking, the dishes are looked up
    r.onend = () => { setListening(false); if (heard.current) void find(heard.current); };
    rec.current = r;
    setError(null); setListening(true);
    try { r.start(); } catch { setListening(false); }
  }

  // Look up dishes by name, for anything the voice missed
  useEffect(() => {
    const q = search.trim();
    if (q.length < 2) { setFound([]); return; }
    const t = setTimeout(async () => {
      const { data } = await supabase.from("food_items").select(LOG_FOOD_COLS).ilike("name", `%${q}%`).order("name").limit(6);
      setFound((data ?? []) as LogFood[]);
    }, 250);
    return () => clearTimeout(t);
  }, [search, supabase]);

  function add(f: LogFood) {
    setLines((prev) => prev.some((l) => l.food.id === f.id) ? prev : [...prev, { food: f, qty: defaultQty(unitOf(f)) }]);
    setSearch(""); setFound([]);
  }
  const change = (id: string, by: number) =>
    setLines((prev) => prev.map((l) => l.food.id === id ? { ...l, qty: Math.max(stepFor(unitOf(l.food)), Math.round((l.qty + by) * 100) / 100) } : l));
  const remove = (id: string) => setLines((prev) => prev.filter((l) => l.food.id !== id));

  /** Something said that the list doesn't have: made a family dish on the spot, and put on the plate. */
  async function addAsFamilyDish(phrase: string, category: DishType) {
    if (!kutumbhId || !userId || busy) return;
    const name = phrase.trim().replace(/^\w/, (c) => c.toUpperCase()).slice(0, 60);
    if (!name) return;
    setBusy(true); setError(null);
    const { data: existing } = await supabase.from("food_items").select(LOG_FOOD_COLS)
      .eq("kutumbh_id", kutumbhId).ilike("name", name).limit(1).maybeSingle();
    let dish = existing as LogFood | null;
    if (!dish) {
      const d = dishTypeOf(category);
      const { data, error: e } = await supabase.from("food_items").insert({
        name, kutumbh_id: kutumbhId, created_by: userId, needs_review: true,
        category, serving_unit: d.unit, serving_weight_g: d.servingG, meal_hint: [slot],
      }).select(LOG_FOOD_COLS).single();
      if (e || !data) { setBusy(false); setError(`Couldn't add it: ${e?.message ?? "please try again"}`); return; }
      dish = data as LogFood;
    }
    setBusy(false);
    add(dish);
    setMissed((prev) => prev.filter((m) => m !== phrase));
    setAdding(null);
  }

  async function save() {
    if (!userId || !lines.length || busy) return;
    setBusy(true); setError(null);
    const rows = lines.map((l) => logRow({ userId, food: l.food, qty: l.qty, slot, date }));
    const { error: e } = await supabase.from("meal_logs").insert(rows);
    setBusy(false);
    if (e) { setError(`Not saved: ${e.message}`); return; }
    setSaved(lines.map((l) => l.food.name));
    setLines([]); setMissed([]); setText("");
  }

  const total = lines.reduce((s, l) => s + nutritionFor(l.food, l.qty).kcal, 0);
  const purple = "#6B46B8", ink = "#241C33", muted = "#6A6180";

  if (saved) {
    return (
      <main className="min-h-screen px-5 py-10 grid content-start gap-4" style={{ background: "#F3EEFA" }}>
        <div className="rounded-3xl px-6 py-7 text-center" style={{ background: "#E6F4EA", border: "2px solid #2F6B34" }}>
          <p className="m-0 text-4xl" aria-hidden>✓</p>
          <h1 className="m-0 mt-2 text-xl font-bold" style={{ color: "#1E4D23" }}>{slotLabel(slot)} logged</h1>
          <p className="m-0 mt-2 text-sm" style={{ color: "#1E4D23" }}>{saved.join(", ")}</p>
        </div>
        <button onClick={() => router.push("/dashboard")} className="w-full rounded-2xl py-3.5 text-base font-bold text-white" style={{ background: "#241238" }}>Done</button>
        <button onClick={() => setSaved(null)} className="w-full rounded-2xl py-3 text-sm font-semibold" style={{ border: `2px solid ${purple}`, color: purple }}>Log another meal</button>
      </main>
    );
  }

  return (
    <main className="min-h-screen px-4 pt-4 pb-32 grid content-start gap-4" style={{ background: "#F3EEFA" }}>
      <div className="flex items-center justify-between">
        <Link href="/log" className="text-sm font-semibold" style={{ color: purple }}>← Log page</Link>
        <span className="text-xs" style={{ color: muted }}>{dayLabel(date, tz)}</span>
      </div>

      <div>
        <h1 className="m-0 text-2xl" style={{ fontFamily: "var(--font-dm-serif)", color: ink }}>What did you eat?</h1>
        <div className="flex flex-wrap gap-1.5 mt-2" role="radiogroup" aria-label="Which meal">
          {SLOTS.map((s) => (
            <button key={s.key} role="radio" aria-checked={slot === s.key} onClick={() => setSlot(s.key)}
              className="px-3 py-1.5 rounded-full text-xs font-semibold min-h-9"
              style={slot === s.key ? { background: purple, color: "#fff" } : { background: "#fff", color: purple, border: "1.5px solid #CBB4EE" }}>
              {s.icon} {s.label}
            </button>
          ))}
        </div>
        {already > 0 && (
          <p className="m-0 mt-2 text-xs rounded-lg px-3 py-2" style={{ background: "#FBF3DC", border: "1.5px solid #E2C15A", color: "#6B4A0A" }}>
            {slotLabel(slot)} already has {already} {already === 1 ? "dish" : "dishes"} logged. What you save now is added to it.
          </p>
        )}
      </div>

      {/* 1 · Speak */}
      <section className="rounded-2xl px-4 py-4 grid gap-3 justify-items-center" style={{ background: "#fff", border: `2px solid ${purple}` }}>
        <p className="m-0 text-xs font-bold uppercase tracking-wide justify-self-start" style={{ color: purple }}>1 · Speak</p>
        {canListen ? (
          <>
            <button onClick={listen} aria-label={listening ? "Stop listening" : "Speak your meal"}
              className="rounded-full flex items-center justify-center text-4xl"
              style={{ width: 96, height: 96, background: listening ? "#B42318" : purple, color: "#fff", boxShadow: listening ? "0 0 0 10px rgba(180,35,24,0.15)" : "0 0 0 8px rgba(107,70,184,0.12)" }}>
              {listening ? "■" : "🎤"}
            </button>
            <p className="m-0 text-sm text-center" style={{ color: ink }}>
              {listening ? "Listening… say the whole meal, then pause." : busy ? "Finding your dishes…" : lines.length ? "Tap to add more" : "Tap and say, for example: “two idli, sambar and a coffee”"}
            </p>
            <select value={lang} onChange={(e) => { setLang(e.target.value); try { localStorage.setItem(LANG_KEY, e.target.value); } catch { /* private */ } }}
              aria-label="Language you speak in" className="rounded-lg px-2 py-1.5 text-sm" style={{ border: "1.5px solid #CBB4EE", background: "#fff" }}>
              {VOICE_LANGS.map((l) => <option key={l.code} value={l.code}>{l.label}</option>)}
            </select>
          </>
        ) : (
          <p className="m-0 text-sm" style={{ color: muted }}>This browser cannot listen. Type the meal below instead.</p>
        )}
        <div className="w-full flex gap-2">
          <input value={text} onChange={(e) => setText(e.target.value.slice(0, MAX_MEAL_TEXT))} aria-label="Or type what you ate"
            placeholder="Or type it here" className="flex-1 min-w-0 rounded-xl px-3 py-2 text-sm" style={{ border: "1.5px solid #CBB4EE" }} />
          <button onClick={() => { const t = text; setText(""); void find(t); }} disabled={busy || !text.trim()}
            className="rounded-xl px-3 text-sm font-semibold disabled:opacity-50" style={{ background: "#EDE7F7", color: purple }}>Find</button>
        </div>
      </section>

      {/* 2 · Check and edit */}
      <section className="rounded-2xl px-4 py-4 grid gap-2" style={{ background: "#fff", border: "2px solid #CBB4EE" }}>
        <p className="m-0 text-xs font-bold uppercase tracking-wide" style={{ color: purple }}>2 · Check and edit</p>
        {lines.length === 0 && <p className="m-0 text-sm" style={{ color: muted }}>The dishes you say appear here. Correct anything before saving.</p>}
        {lines.map((l) => {
          const unit = unitOf(l.food), step = stepFor(unit);
          return (
            <div key={l.food.id} className="flex items-center gap-2 py-1.5" style={{ borderTop: "1px solid #EEE7F8" }}>
              <div className="flex-1 min-w-0">
                <p className="m-0 text-sm font-semibold truncate" style={{ color: ink }}>{l.food.name}</p>
                <p className="m-0 text-xs" style={{ color: muted }}>{nutritionFor(l.food, l.qty).kcal} kcal</p>
              </div>
              <button onClick={() => change(l.food.id, -step)} aria-label={`Less ${l.food.name}`} className="w-9 h-9 rounded-full text-lg font-bold" style={{ background: "#EDE7F7", color: purple }}>−</button>
              <span className="text-sm font-semibold tabular-nums text-center" style={{ minWidth: 56, color: ink }}>{fmt(l.qty)} {unit === "serving" ? "" : unit}</span>
              <button onClick={() => change(l.food.id, step)} aria-label={`More ${l.food.name}`} className="w-9 h-9 rounded-full text-lg font-bold" style={{ background: "#EDE7F7", color: purple }}>+</button>
              <button onClick={() => remove(l.food.id)} aria-label={`Remove ${l.food.name}`} className="w-9 h-9 rounded-full text-sm font-bold" style={{ color: "#B42318", border: "1.5px solid #E7B4AE" }}>✕</button>
            </div>
          );
        })}
        {missed.map((m) => (
          <div key={m} className="rounded-lg px-3 py-2 grid gap-2" style={{ background: "#FBF3DC", border: "1.5px solid #E2C15A" }}>
            <div className="flex items-center justify-between gap-2">
              <p className="m-0 text-sm" style={{ color: "#6B4A0A" }}>“{m}” is not in your list</p>
              <div className="flex gap-1.5 flex-shrink-0">
                <button onClick={() => setAdding(adding === m ? null : m)} className="text-xs font-semibold px-2.5 py-1.5 rounded-full" style={{ background: "#6B4A0A", color: "#fff" }}>
                  ＋ Add as family dish
                </button>
                <button onClick={() => setMissed((prev) => prev.filter((x) => x !== m))} aria-label={`Ignore ${m}`} className="text-xs px-2 py-1.5" style={{ color: "#6B4A0A" }}>✕</button>
              </div>
            </div>
            {adding === m && (
              <div className="grid gap-1.5">
                <p className="m-0 text-xs" style={{ color: "#6B4A0A" }}>What kind of dish is it? The Key Member can fill in its details later.</p>
                <div className="flex flex-wrap gap-1.5">
                  {DISH_TYPES.map((t) => (
                    <button key={t.key} onClick={() => addAsFamilyDish(m, t.key)} disabled={busy}
                      className="text-xs font-semibold px-2.5 py-1.5 rounded-full disabled:opacity-50" style={{ background: "#fff", border: "1.5px solid #E2C15A", color: "#6B4A0A" }}>
                      {t.icon} {t.label}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        ))}
        <div className="mt-1">
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="＋ Add a dish by name" aria-label="Add a dish by name"
            className="w-full rounded-xl px-3 py-2 text-sm" style={{ border: "1.5px solid #CBB4EE" }} />
          {found.length > 0 && (
            <ul className="m-0 mt-1 p-0 list-none grid gap-1">
              {found.map((f) => (
                <li key={f.id}>
                  <button onClick={() => add(f)} className="w-full text-left rounded-lg px-3 py-2 text-sm" style={{ background: "#F7F3FD", color: ink }}>{f.name}</button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      {error && <p role="alert" className="m-0 text-sm font-semibold" style={{ color: "#B42318" }}>{error}</p>}

      {/* 3 · Save */}
      <div className="fixed left-0 right-0 bottom-0 px-4 pb-5 pt-3" style={{ background: "linear-gradient(to top, #F3EEFA 70%, rgba(243,238,250,0))" }}>
        <button onClick={save} disabled={!lines.length || busy || !userId}
          className="w-full rounded-2xl py-4 text-base font-bold text-white disabled:opacity-50" style={{ background: "#2E8B57" }}>
          {busy ? "One moment…" : lines.length ? `3 · Save ${lines.length} ${lines.length === 1 ? "dish" : "dishes"} to ${slotLabel(slot)} · ${total} kcal` : "3 · Save"}
        </button>
      </div>
    </main>
  );
}

export default function SayMealPage() {
  return <Suspense><SayMeal /></Suspense>;
}
