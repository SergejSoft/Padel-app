import { describe, expect, it } from 'vitest';
import { calculateFinalResults, completionBlocker, scheduleWithScores } from '../final-results';
import { hannoverBerlinSchedule, hannoverBerlinScores } from './fixtures/hannover-berlin';

const tournament = { schedule: hannoverBerlinSchedule, finalScores: hannoverBerlinScores };

describe('completionBlocker', () => {
  it('allows completing a fully scored tournament', () => {
    expect(completionBlocker(tournament)).toBeNull();
  });

  it('blocks a tournament with missing scores or no schedule', () => {
    expect(completionBlocker({ ...tournament, finalScores: hannoverBerlinScores.slice(0, 6) }))
      .toBe('Only 6 of 7 games have a saved score.');
    expect(completionBlocker({ schedule: [], finalScores: [] })).toBe('The tournament has no schedule yet.');
  });
});

describe('calculateFinalResults', () => {
  it('ranks players by points from the saved scores', () => {
    const results = calculateFinalResults(tournament);

    expect(results.map(({ player, totalPoints }) => [player, totalPoints])).toEqual([
      ['Gartenflus', 38],
      ['Alejandro', 37],
      ['Sergio', 33],
      ['Filipino', 32],
      ['Emilio', 30],
      ['Marek', 29],
      ['Antonio', 25],
    ]);
    results.forEach((stats) => expect(stats.matchesPlayed).toBe(4));
    expect(results.find((stats) => stats.player === 'Sergio')).toMatchObject({
      matchesWon: 3,
      pointsFor: 33,
      pointsAgainst: 31,
      winPercentage: 75,
    });
  });

  it('totals the fixture and gives every player a W-D-L record and a rank', () => {
    const results = calculateFinalResults(tournament);
    expect(results.map(({ rank }) => rank)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    results.forEach((stats) => {
      expect(stats.matchesWon + stats.matchesDrawn + stats.matchesLost).toBe(stats.matchesPlayed);
      expect(stats.matchesDrawn).toBe(0);
    });
    expect(results.reduce((sum, stats) => sum + stats.totalPoints, 0)).toBe(7 * 16 * 2);
  });

  it('counts a 12-12 draw as a draw, not a win or a loss', () => {
    const results = calculateFinalResults({
      schedule: [{ round: 1, matches: [{ gameNumber: 1, team1: ['A', 'B'], team2: ['C', 'D'] }] }],
      finalScores: [{ gameNumber: 1, team1Score: 12, team2Score: 12 }],
    });
    expect(results.map(({ player, rank }) => [player, rank])).toEqual([['A', 1], ['B', 1], ['C', 1], ['D', 1]]);
    results.forEach((stats) =>
      expect(stats).toMatchObject({
        matchesPlayed: 1, matchesWon: 0, matchesDrawn: 1, matchesLost: 0, setsWon: 0, setsLost: 0, winPercentage: 0, totalPoints: 12,
      }),
    );
  });

  it('breaks a points tie by matches won', () => {
    // A and B win 12-4; C, D, G and H draw 12-12. All six finish on 12 points.
    const results = calculateFinalResults({
      schedule: [{ round: 1, matches: [
        { gameNumber: 1, team1: ['A', 'B'], team2: ['E', 'F'] },
        { gameNumber: 2, team1: ['C', 'D'], team2: ['G', 'H'] },
      ] }],
      finalScores: [
        { gameNumber: 1, team1Score: 12, team2Score: 4 },
        { gameNumber: 2, team1Score: 12, team2Score: 12 },
      ],
    });
    expect(results.map(({ player, rank }) => [player, rank])).toEqual([
      ['A', 1], ['B', 1], ['C', 3], ['D', 3], ['G', 3], ['H', 3], ['E', 7], ['F', 7],
    ]);
    expect(results.find((r) => r.player === 'E')).toMatchObject({ matchesLost: 1, setsLost: 1, matchesDrawn: 0 });
  });

  it('shares 4th place between players level on points and wins', () => {
    const t = { schedule: [] as { round: number; matches: { gameNumber: number; team1: string[]; team2: string[] }[] }[], finalScores: [] as { gameNumber: number; team1Score: number; team2Score: number }[] };
    // Round 1: P1&P2 beat P3&P4 16-0; round 2: P5&P6 beat P7&P8 9-7.
    t.schedule.push({ round: 1, matches: [
      { gameNumber: 1, team1: ['P1', 'P2'], team2: ['P3', 'P4'] },
      { gameNumber: 2, team1: ['P5', 'P6'], team2: ['P7', 'P8'] },
    ] });
    t.finalScores.push({ gameNumber: 1, team1Score: 16, team2Score: 0 }, { gameNumber: 2, team1Score: 9, team2Score: 7 });
    const results = calculateFinalResults(t);
    expect(results.map(({ player, rank }) => [player, rank])).toEqual([
      ['P1', 1], ['P2', 1], ['P5', 3], ['P6', 3], ['P7', 5], ['P8', 5], ['P3', 7], ['P4', 7],
    ]);
  });

  it('lists players without a scored game at zero', () => {
    const results = calculateFinalResults({ ...tournament, finalScores: [] });
    expect(results).toHaveLength(7);
    results.forEach((stats) => expect(stats).toMatchObject({ matchesPlayed: 0, totalPoints: 0 }));
  });
});

describe('scheduleWithScores', () => {
  it('attaches each saved score to its match without changing the input', () => {
    const rounds = scheduleWithScores(tournament);

    expect(rounds[0].matches[0]).toMatchObject({ gameNumber: 1, status: 'completed', score: { team1Score: 5, team2Score: 11 } });
    expect(hannoverBerlinSchedule[0].matches[0]).not.toHaveProperty('score');
  });
});
