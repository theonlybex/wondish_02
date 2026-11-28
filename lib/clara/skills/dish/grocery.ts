/**
 * The Grocery list for the app's Grocery tab.
 * Moved out of lib/clara/skills/dish.ts unchanged; dish.ts re-exports what it exported before.
 */
import { loadCatalogRows } from "@/lib/clara/kept-foods-db";
import { groceryGroups, type GroceryGroup } from "@/lib/clara/grocery";
import { ruleFoodMatches } from "@/lib/clara/dish-rules";
import type { ClaraContext } from "../../types";
import { personFor } from "./person";

// ─── The Grocery list (lib/clara/grocery.ts) ─────────────────────────────────

/**
 * What to buy, for the app's Grocery tab: the same person the dishes are made for (their week on
 * the Numbers list, their first-run answers, their diet) and the catalog with their marks. No
 * model call. null when there is no such patient.
 */
export async function groceryListFor(patientId: string, today: string): Promise<{ groups: GroceryGroup[]; visibleIds: Set<string> } | null> {
  const person = await personFor({ patientId, today } as ClaraContext);
  if (!person) return null;
  const all = await loadCatalogRows(patientId, person.matchers);
  // Never a food their own rule rules out: "no salmon" and "For omega-3: Salmon fillets" (review, 2026-11-22).
  const rows = all.filter((r) => !person.brain.ruleFoods.some((f) => ruleFoodMatches(f, r.name)));
  return {
    groups: groceryGroups({ rows, week: person.brain.week, picture: person.brain.picture }),
    visibleIds: new Set(rows.map((r) => r.id)),
  };
}
