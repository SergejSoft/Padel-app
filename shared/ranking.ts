/**
 * The one ranking rule used by every standings view and by the stored results.
 *
 * Order: total points (desc), then matches won (desc). Players equal on both
 * share a rank (1, 2, 2, 4) and are listed alphabetically; the name never
 * decides a place.
 */

export interface RankableRow {
  player: string;
  totalPoints: number;
  matchesWon: number;
}

export type Ranked<T> = T & { rank: number };

/** Human-readable statement of the rule, for leaderboards and the rules page. */
export const RANKING_RULE =
  "Players are ranked by total points. Equal points are separated by matches won; players level on both share the place.";

/** Number of players in each finals group (championship, then consolation). */
export const FINALS_GROUP_SIZE = 4;

/** Whether two rows are level under the ranking rule (and so share a rank). */
export function isTied(a: RankableRow, b: RankableRow): boolean {
  return a.totalPoints === b.totalPoints && a.matchesWon === b.matchesWon;
}

/** Sort comparator: the ranking rule, then name for a stable display order. */
export function compareStandings(a: RankableRow, b: RankableRow): number {
  return (
    b.totalPoints - a.totalPoints ||
    b.matchesWon - a.matchesWon ||
    a.player.localeCompare(b.player)
  );
}

/**
 * Sorts rows by the ranking rule and gives each its competition rank. Any
 * `rank` already on a row is ignored and recomputed, so older stored results
 * without a rank (or with an index-based one) rank the same way.
 */
export function assignRanks<T extends RankableRow>(rows: readonly T[]): Array<Ranked<T>> {
  const sorted = [...rows].sort(compareStandings);
  const ranked: Array<Ranked<T>> = [];
  sorted.forEach((row, index) => {
    const previous = ranked[index - 1];
    const rank = previous && isTied(previous, row) ? previous.rank : index + 1;
    ranked.push({ ...row, rank });
  });
  return ranked;
}

/** "1st", "2nd", "3rd", "4th", "11th", "22nd" ... */
export function ordinal(n: number): string {
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  switch (n % 10) {
    case 1: return `${n}st`;
    case 2: return `${n}nd`;
    case 3: return `${n}rd`;
    default: return `${n}th`;
  }
}

export interface CutTie {
  /** The last place of the group the tie straddles (4 or 8). */
  cut: number;
  /** The shared rank of the tied players. */
  rank: number;
  players: string[];
}

export interface FinalsGroups<T> {
  /** Ranks 1–4, plus anyone tied into 4th place. */
  championship: Array<Ranked<T>>;
  /** Ranks 5–8, plus anyone tied into 8th place; empty with fewer than 8 players. */
  consolation: Array<Ranked<T>>;
  /** Everyone else. */
  rest: Array<Ranked<T>>;
  /** Ties that cross a group boundary; the organiser decides who plays where. */
  cutTies: CutTie[];
}

/**
 * Splits ranked rows into the finals groups. Tied players are never split:
 * a tie that straddles 4th (or 8th) stays together in the upper group and is
 * reported in `cutTies`.
 */
export function finalsGroups<T extends RankableRow>(ranked: ReadonlyArray<Ranked<T>>): FinalsGroups<T> {
  const size = FINALS_GROUP_SIZE;
  const hasConsolation = ranked.length >= size * 2;
  const championship = ranked.filter((row) => row.rank <= size);
  const consolation = hasConsolation ? ranked.filter((row) => row.rank > size && row.rank <= size * 2) : [];
  const rest = ranked.filter((row) => !championship.includes(row) && !consolation.includes(row));

  const cutTies: CutTie[] = [];
  const checkCut = (group: ReadonlyArray<Ranked<T>>, cut: number) => {
    const last = group[group.length - 1];
    if (!last) return;
    const tied = group.filter((row) => row.rank === last.rank);
    // The tie straddles the cut when it reaches past the last place of the group.
    if (tied.length > 1 && last.rank + tied.length - 1 > cut) {
      cutTies.push({ cut, rank: last.rank, players: tied.map((row) => row.player) });
    }
  };
  if (ranked.length > size) checkCut(championship, size);
  if (hasConsolation && ranked.length > size * 2) checkCut(consolation, size * 2);

  return { championship, consolation, rest, cutTies };
}

/** Notice text for a tie across a group boundary. */
export function cutTieNotice(tie: CutTie): string {
  return `Tie for ${ordinal(tie.cut)}: ${tie.players.join(", ")} share ${ordinal(tie.rank)} place — organiser decides.`;
}
