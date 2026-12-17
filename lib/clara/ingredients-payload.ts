// What GET/PUT /api/clara/ingredients answer with: the Good list (the catalog the diet
// allows, minus what the person marked "not for me", by id or by name) and the Bad block.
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
  // A legacy dislike can point at an ingredient outside the catalog that has a
  // catalog item's name: that food is in Bad, so it is not shown in Good too.
  const dislikedNames = new Set(dislikes.map((d) => nameKey(d.name)));
  const groups = new Map<string, IngredientsPayload["groups"][number]>();
  for (const r of rows) {
    if (disliked.has(r.id) || dislikedNames.has(nameKey(r.name))) continue;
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
      rules: mergeRules(
        rules.filter((r) => r.kind !== "dislike").map((r) => ({ kind: r.kind, label: r.label, entries: ruleEntries(r) })),
      ),
    },
  };
}

export const nameKey = (name: string) => name.trim().toLowerCase();

/**
 * One rule per kind + label (the app keys rules by "kind:label"): two trials in one
 * category, or two "Your profile" fallbacks, become one. Entries are de-duplicated
 * case-insensitively; first-seen order is kept for rules and entries.
 */
function mergeRules(rules: readonly BadRule[]): BadRule[] {
  const merged = new Map<string, { rule: BadRule; seen: Set<string> }>();
  for (const r of rules) {
    const key = `${r.kind}:${r.label}`;
    let m = merged.get(key);
    if (!m) merged.set(key, (m = { rule: { kind: r.kind, label: r.label, entries: [] }, seen: new Set() }));
    for (const e of r.entries) {
      const k = nameKey(e);
      if (m.seen.has(k)) continue;
      m.seen.add(k);
      m.rule.entries.push(e);
    }
  }
  return [...merged.values()].map((m) => m.rule);
}
