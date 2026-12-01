import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { logRow, nutritionFor, slotForTime } from "./log-nutrition.ts";

const idli = { id: "a", name: "Idli", category: "breakfast", calories: 140, protein_g: 4, serving_unit: "piece", serving_weight_g: 50, };

describe("logging a portion", () => {
  test("a dish with figures is counted by weight", () => {
    assert.deepEqual(nutritionFor(idli, 2), { kcal: 140, protein: 4, estimated: false });
  });
  test("grams are grams", () => {
    assert.equal(nutritionFor({ ...idli, serving_unit: "g" }, 150).kcal, 210);
  });
  test("a dish without figures is estimated from its type", () => {
    const n = nutritionFor({ ...idli, calories: null, protein_g: null }, 1);
    assert.equal(n.estimated, true);
    assert.ok(n.kcal > 0);
  });
  test("the row carries the slot, date and unit", () => {
    const r = logRow({ userId: "u", food: idli, qty: 2, slot: "breakfast", date: "2026-12-01" });
    assert.equal(r.meal_slot, "breakfast"); assert.equal(r.logged_date, "2026-12-01");
    assert.equal(r.quantity_unit, "piece"); assert.equal(r.calories, 140);
  });
});

describe("which meal it is now", () => {
  test("by the usual times", () => {
    assert.equal(slotForTime("07:10"), "breakfast");
    assert.equal(slotForTime("09:00"), "breakfast");
    assert.equal(slotForTime("13:20"), "lunch");
    assert.equal(slotForTime("17:00"), "evening_snack");
    assert.equal(slotForTime("21:45"), "dinner");
  });
});
