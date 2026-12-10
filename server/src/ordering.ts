import type { DB } from './db';
import { HttpError } from './errors';

// ---------------------------------------------------------------------------
// Fractional indexing.
//
// Every list and card has a `position` STRING. Items are shown sorted by
// (position, id). To put an item between two neighbours we invent a string
// that sorts between their positions. Nobody else's position ever changes,
// so two people reordering different items never overwrite each other.
//
// Digits are in ASCII order ('0'-'9' < 'A'-'Z' < 'a'-'z'), so plain string
// comparison (JavaScript and SQLite) gives the right order.
// Rule: a position never ends in '0', which guarantees there is always room
// between any two positions.
// ---------------------------------------------------------------------------
const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

// Returns a string strictly between `a` and `b`. `a` = '' means "the very start",
// `b` = null means "the very end".
function midpoint(a: string, b: string | null): string {
  if (b !== null) {
    // Skip the shared prefix, solve the rest, and put the prefix back.
    let n = 0;
    while ((a[n] ?? '0') === b[n]) n++;
    if (n > 0) return b.slice(0, n) + midpoint(a.slice(n), b.slice(n));
  }
  const digitA = a ? DIGITS.indexOf(a[0]) : 0;
  const digitB = b !== null ? DIGITS.indexOf(b[0]) : DIGITS.length;
  if (digitB - digitA > 1) {
    // There is a whole digit between them: use the middle one.
    return DIGITS[Math.round(0.5 * (digitA + digitB))];
  }
  // The first digits are neighbours (like 'A' and 'B').
  if (b !== null && b.length > 1) return b.slice(0, 1);
  // Otherwise keep a's digit and look for room in the remaining characters.
  return DIGITS[digitA] + midpoint(a.slice(1), null);
}

export function positionBetween(before: string | null, after: string | null): string {
  if (before !== null && after !== null && before >= after) {
    throw new Error(`Cannot order between "${before}" and "${after}"`);
  }
  return midpoint(before ?? '', after);
}

type Scope = { table: 'lists'; column: 'board_id' } | { table: 'cards'; column: 'list_id' };

// Works out the position for "put this item right after `afterId`"
// (or at the very top when afterId is null).
//
// The CLIENT only says which item it wants to follow. The SERVER looks up who
// currently comes next and squeezes the item in between, so two people inserting
// after the same item get two different positions and never collide.
// Archived rows count as neighbours too, which keeps every position unique.
export function insertPosition(
  db: DB,
  scope: Scope,
  scopeId: string,
  afterId: string | null,
  movingId: string | null = null,
): string {
  const { table, column } = scope; // fixed values from the type above, never user input
  const moving = movingId ?? ''; // real ids are never '', so this excludes nothing

  if (afterId === null) {
    const first = db
      .prepare(`SELECT position FROM ${table} WHERE ${column} = ? AND id != ? ORDER BY position, id LIMIT 1`)
      .get(scopeId, moving) as { position: string } | undefined;
    return positionBetween(null, first?.position ?? null);
  }

  const after = db
    .prepare(`SELECT position FROM ${table} WHERE id = ? AND ${column} = ? AND id != ? AND archived_at IS NULL`)
    .get(afterId, scopeId, moving) as { position: string } | undefined;
  if (!after) {
    throw new HttpError(409, 'The item you placed this after no longer exists here');
  }
  const next = db
    .prepare(
      `SELECT position FROM ${table}
       WHERE ${column} = ? AND id != ? AND (position > ? OR (position = ? AND id > ?))
       ORDER BY position, id LIMIT 1`,
    )
    .get(scopeId, moving, after.position, after.position, afterId) as { position: string } | undefined;
  // Defensive: positions are unique, but never crash if two ever match.
  const nextPos = next && next.position > after.position ? next.position : null;
  return positionBetween(after.position, nextPos);
}
