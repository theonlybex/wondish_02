// Saving a person's "at home" and favourite foods: the pure part.
export interface SavePlan { pantryAdd: string[]; pantryRemove: string[]; likeUpsert: string[]; likeDelete: string[]; badUpsert: string[]; badDelete: string[] }

/** Pure. `visible`: ids the screen shows. `current`: pantry ids and every preference row for the patient. */
export function planSave(
  visible: ReadonlySet<string>,
  current: { pantry: ReadonlySet<string>; liked: ReadonlyMap<string, boolean> },
  body: { atHome: readonly string[]; favorites: readonly string[]; bad?: readonly string[] },
): SavePlan {
  const atHome = new Set(body.atHome);
  const favorites = new Set(body.favorites);
  // `bad` absent (an older app build) leaves the person's bans untouched.
  const bad = body.bad ? new Set(body.bad) : null;
  const plan: SavePlan = { pantryAdd: [], pantryRemove: [], likeUpsert: [], likeDelete: [], badUpsert: [], badDelete: [] };
  for (const id of visible) {
    const inPantry = current.pantry.has(id);
    const isBanned = current.liked.get(id) === false;
    if (bad) {
      if (bad.has(id)) {
        // A ban wins over "at home" and favourite.
        if (!isBanned) plan.badUpsert.push(id);
        if (inPantry) plan.pantryRemove.push(id);
        continue;
      }
      if (isBanned) plan.badDelete.push(id);
    } else if (isBanned) {
      // Without `bad` a ban stands: a stale screen's tick or heart must not undo it.
      continue;
    }
    if (atHome.has(id) && !inPantry) plan.pantryAdd.push(id);
    if (!atHome.has(id) && inPantry) plan.pantryRemove.push(id);
    const isLiked = current.liked.get(id) === true;
    if (favorites.has(id) && !isLiked) plan.likeUpsert.push(id);
    if (!favorites.has(id) && isLiked) plan.likeDelete.push(id);
  }
  return plan;
}

const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");

/** null when the body is not `{ atHome: string[], favorites: string[], bad?: string[] }`. */
export function parseSaveBody(raw: unknown): { atHome: string[]; favorites: string[]; bad?: string[] } | null {
  if (!raw || typeof raw !== "object") return null;
  const { atHome, favorites, bad } = raw as { atHome?: unknown; favorites?: unknown; bad?: unknown };
  if (!isStrings(atHome) || !isStrings(favorites)) return null;
  if (bad === undefined) return { atHome, favorites };
  if (!isStrings(bad)) return null;
  return { atHome, favorites, bad };
}
