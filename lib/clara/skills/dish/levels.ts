/**
 * The levels Clara may speak from.
 * Moved out of lib/clara/skills/dish.ts unchanged; dish.ts re-exports what it exported before.
 */
import type { LevelSummary } from "@/lib/levels";

/**
 * The levels Clara may speak from. Without enough logs (the same rule that
 * keeps Numbers' words null) there is no "little / a lot" claim: the lists are
 * emptied, so no chip row, no reason and no prompt lean-in is built from a
 * day or two of logs. The starting picture, when there is one, replaces them.
 */
export function claimableSummary(summary: LevelSummary): LevelSummary {
  return summary.enoughLogs ? summary : { ...summary, little: [], aLot: [] };
}
