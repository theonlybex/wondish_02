// What GET/PUT /api/clara/ingredients answer with: the Good list (the catalog the diet
// allows, minus what the person marked "not for me") and the Bad block.
// Pure: no database.
import { ruleEntries, type BanRule } from "../ingredient-bans";
import type { CatalogRow } from "./kept-foods";

export interface BadItem { id: string; name: string; groupKey: string | null }
export interface BadRule { kind: string; label: string; entries: string[] }
export interface IngredientsPayload {
  groups: { key: string; title: string; items: { id: string; name: string; atHome: boolean; favorite: boolean }[] }[];
  bad: { yours: BadItem[]; rules: BadRule[] };
}

export function ingredientsPayload(
  rows: readonly CatalogRow[],
  dislikes: readonly { id: string; name: string }[],
  rules: readonly BanRule[],
): IngredientsPayload {
  const disliked = new Set(dislikes.map((d) => d.id));
  const groups = new Map<string, IngredientsPayload["groups"][number]>();
  for (const r of rows) {
    if (disliked.has(r.id)) continue;
    let g = groups.get(r.groupKey);
    if (!g) groups.set(r.groupKey, (g = { key: r.groupKey, title: r.groupTitle, items: [] }));
    g.items.push({ id: r.id, name: r.name, atHome: r.atHome, favorite: r.favorite });
  }
  const groupOf = new Map(rows.map((r) => [r.id, r.groupKey]));
  return {
    groups: [...groups.values()].filter((g) => g.items.length > 0),
    bad: {
      yours: dislikes
        .map((d) => ({ id: d.id, name: d.name, groupKey: groupOf.get(d.id) ?? null }))
        .sort((a, b) => a.name.localeCompare(b.name)),
      rules: rules
        .filter((r) => r.kind !== "dislike")
        .map((r) => ({ kind: r.kind, label: r.label, entries: ruleEntries(r) })),
    },
  };
}
