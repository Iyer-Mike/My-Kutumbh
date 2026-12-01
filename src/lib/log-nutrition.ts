/**
 * What one logged portion is worth, shared by every way of logging: the Log page,
 * the one-screen voice log, and the "ate as planned" button on a meal alert.
 */
import { dishTypeOf } from "./food-taxonomy.ts";

export type LogFood = {
  id: string; name: string; category: string | null;
  calories: number | null; protein_g: number | null;
  serving_unit: string | null; serving_weight_g: number | null;
};

export const LOG_FOOD_COLS = "id, name, category, calories, protein_g, serving_unit, serving_weight_g";

export const unitOf = (f: Pick<LogFood, "serving_unit">) => f.serving_unit || "serving";
export const defaultQty = (unit: string) => (unit === "g" ? 100 : 1);
export const stepFor = (unit: string) => (unit === "g" ? 25 : unit === "tbsp" ? 1 : 0.5);

/** Real values when the dish has them; otherwise its type's usual serving, marked as an estimate. */
export function nutritionFor(food: LogFood, qty: number): { kcal: number; protein: number | null; estimated: boolean } {
  const unit = unitOf(food);
  if (food.calories != null) {
    const g = unit === "g" ? qty : Math.round(qty * (food.serving_weight_g || 100));
    return {
      kcal: Math.round((food.calories * g) / 100),
      protein: food.protein_g != null ? Math.round(((food.protein_g * g) / 100) * 10) / 10 : null,
      estimated: false,
    };
  }
  const d = dishTypeOf(food.category);
  const servings = unit === "g" ? qty / d.servingG : qty;
  return { kcal: Math.round(servings * d.kcalPerServing), protein: null, estimated: true };
}

/** A meal_logs row for one portion. */
export function logRow(o: { userId: string; food: LogFood; qty: number; slot: string; date: string }) {
  const n = nutritionFor(o.food, o.qty);
  return {
    user_id: o.userId,
    food_item_id: o.food.id,
    food_name: o.food.name,
    meal_slot: o.slot,
    quantity_g: o.qty,
    quantity_unit: unitOf(o.food),
    calories: n.kcal,
    protein_g: n.protein,
    nutrition_estimated: n.estimated,
    logged_date: o.date,
  };
}

/** The meals that get a reminder, with their usual times. */
export const REMINDER_SLOTS = [
  { slot: "breakfast",     column: "breakfast_at",     usual: "08:30" },
  { slot: "lunch",         column: "lunch_at",         usual: "13:00" },
  { slot: "evening_snack", column: "evening_snack_at", usual: "16:30" },
  { slot: "dinner",        column: "dinner_at",        usual: "20:00" },
] as const;

/** The meal to log now, from the clock: the latest reminder time already past (breakfast before that). */
export function slotForTime(hhmm: string): string {
  let pick: string = "breakfast";
  for (const s of REMINDER_SLOTS) if (hhmm >= s.usual) pick = s.slot;
  return pick;
}
