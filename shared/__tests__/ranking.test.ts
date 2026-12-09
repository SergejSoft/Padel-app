import { describe, expect, it } from 'vitest';
import { assignRanks, compareStandings, cutTieNotice, finalsGroups, ordinal } from '../ranking';

const row = (player: string, totalPoints: number, matchesWon: number) => ({ player, totalPoints, matchesWon });

describe('assignRanks', () => {
  it('orders by points, then matches won, and shares ranks only when both are equal', () => {
    const ranked = assignRanks([
      row('Dana', 50, 3),
      row('Bea', 60, 2),
      row('Cleo', 50, 4),
      row('Ana', 50, 3),
      row('Eve', 40, 5),
    ]);
    expect(ranked.map(({ player, rank }) => [player, rank])).toEqual([
      ['Bea', 1],
      ['Cleo', 2],
      ['Ana', 3],
      ['Dana', 3],
      ['Eve', 5],
    ]);
  });

  it('lets wins break a points tie', () => {
    const ranked = assignRanks([row('Ana', 30, 1), row('Zed', 30, 2)]);
    expect(ranked.map(({ player, rank }) => [player, rank])).toEqual([['Zed', 1], ['Ana', 2]]);
  });

  it('recomputes ranks on rows that carry stale ones (old stored results)', () => {
    const ranked = assignRanks([{ ...row('B', 10, 1), rank: 1 }, { ...row('A', 10, 1), rank: 2 }]);
    expect(ranked.map(({ player, rank }) => [player, rank])).toEqual([['A', 1], ['B', 1]]);
  });

  it('uses the name only for display order', () => {
    expect(compareStandings(row('A', 10, 1), row('B', 10, 1))).toBeLessThan(0);
  });
});

describe('finalsGroups', () => {
  it('keeps a tie that straddles 4th together in the championship group', () => {
    const ranked = assignRanks([
      row('P1', 80, 5), row('P2', 70, 4), row('P3', 60, 3),
      row('P4', 50, 2), row('P5', 50, 2),
      row('P6', 40, 1), row('P7', 30, 1), row('P8', 20, 0), row('P9', 10, 0),
    ]);
    const groups = finalsGroups(ranked);
    expect(groups.championship.map((r) => r.player)).toEqual(['P1', 'P2', 'P3', 'P4', 'P5']);
    expect(groups.championship.slice(3).map((r) => r.rank)).toEqual([4, 4]);
    expect(groups.consolation.map((r) => r.player)).toEqual(['P6', 'P7', 'P8']);
    expect(groups.rest.map((r) => r.player)).toEqual(['P9']);
    expect(groups.cutTies).toEqual([{ cut: 4, rank: 4, players: ['P4', 'P5'] }]);
    expect(cutTieNotice(groups.cutTies[0])).toBe('Tie for 4th: P4, P5 share 4th place — organiser decides.');
  });

  it('reports no cut tie when a tie ends exactly at 4th', () => {
    const ranked = assignRanks([row('A', 9, 1), row('B', 8, 1), row('C', 7, 1), row('D', 7, 1), row('E', 1, 0)]);
    const groups = finalsGroups(ranked);
    expect(groups.championship).toHaveLength(4);
    expect(groups.cutTies).toEqual([]);
    expect(groups.consolation).toEqual([]);
    expect(groups.rest.map((r) => r.player)).toEqual(['E']);
  });
});

describe('ordinal', () => {
  it.each([[1, '1st'], [2, '2nd'], [3, '3rd'], [4, '4th'], [11, '11th'], [12, '12th'], [21, '21st'], [22, '22nd']])(
    '%i -> %s',
    (n, expected) => expect(ordinal(n)).toBe(expected),
  );
});
