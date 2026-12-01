import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { familyOf } from "@/lib/family";
import { isSlot } from "@/lib/meal-slots";
import { LOG_FOOD_COLS, defaultQty, logRow, unitOf, type LogFood } from "@/lib/log-nutrition";

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * "Ate as planned ✓" on a meal alert: logs the day's planned menu for that meal,
 * for the person holding the phone. Nothing is logged twice.
 */
export async function POST(req: Request) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ ok: false, error: "Please sign in." }, { status: 401 });

  const body = (await req.json().catch(() => null)) as { slot?: string; date?: string } | null;
  if (!body || !isSlot(body.slot) || !body.date || !DAY.test(body.date)) {
    return NextResponse.json({ ok: false, error: "Which meal?" }, { status: 400 });
  }
  const { kutumbhId } = await familyOf(supabase, user.id);
  if (!kutumbhId) return NextResponse.json({ ok: false, error: "No Kutumbh yet." }, { status: 400 });

  // Already logged: nothing to do
  const { count } = await supabase.from("meal_logs").select("id", { count: "exact", head: true })
    .eq("user_id", user.id).eq("logged_date", body.date).eq("meal_slot", body.slot);
  if ((count ?? 0) > 0) return NextResponse.json({ ok: true, already: true, logged: 0 });

  const { data: plan } = await supabase.from("meal_plans").select("food_item_id, quantity_g")
    .eq("kutumbh_id", kutumbhId).eq("planned_date", body.date).eq("meal_slot", body.slot);
  const ids = [...new Set((plan ?? []).map((p) => p.food_item_id).filter(Boolean))] as string[];
  if (!ids.length) return NextResponse.json({ ok: false, error: "No menu was planned for this meal." }, { status: 404 });

  const { data: foods } = await supabase.from("food_items").select(LOG_FOOD_COLS).in("id", ids);
  const byId = new Map(((foods ?? []) as LogFood[]).map((f) => [f.id, f]));
  const rows = (plan ?? []).flatMap((p) => {
    const f = p.food_item_id ? byId.get(p.food_item_id) : null;
    if (!f) return [];
    const q = Number(p.quantity_g);
    return [logRow({ userId: user.id, food: f, qty: q > 0 ? q : defaultQty(unitOf(f)), slot: body.slot!, date: body.date! })];
  });
  if (!rows.length) return NextResponse.json({ ok: false, error: "No menu was planned for this meal." }, { status: 404 });

  const { error } = await supabase.from("meal_logs").insert(rows);
  if (error) return NextResponse.json({ ok: false, error: "It didn't save. Please log it in the app." }, { status: 500 });
  return NextResponse.json({ ok: true, logged: rows.length, names: rows.map((r) => r.food_name) });
}
