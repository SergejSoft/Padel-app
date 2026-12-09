/**
 * Runs against the local docker-compose Postgres only (`npm run db:local`,
 * migrated). Skipped when DATABASE_URL is unset; never runs against Neon.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Tournament } from "../../shared/schema";

const databaseUrl = process.env.DATABASE_URL_UNPOOLED ?? process.env.DATABASE_URL ?? "";
const isLocalDatabase = !!databaseUrl && !/\.neon\.tech/.test(databaseUrl);

describe.skipIf(!isLocalDatabase)("atomic score writes (local database)", () => {
  let storage: typeof import("../storage").storage;
  let tournament: Tournament;
  let gameNumbers: number[];
  const createdIds: number[] = [];

  beforeAll(async () => {
    ({ storage } = await import("../storage"));
    const { generateAmericanFormatTournament } = await import("../../shared/american-format-generator");
    const players = ["Ana", "Bruno", "Carla", "Diego", "Eva", "Fede", "Gina", "Hugo"];
    const { rounds } = generateAmericanFormatTournament({ players, courts: 2, pointsPerMatch: 24 });
    gameNumbers = rounds.flatMap((round) => round.matches.map((match) => match.gameNumber));

    tournament = await storage.createTournament({
      name: "FIX1- atomic scores",
      date: "2030-01-01",
      time: "10:00",
      location: "Test club",
      playersCount: players.length,
      courtsCount: 2,
      pointsPerMatch: 24,
      players,
      schedule: rounds as any[],
    });
    createdIds.push(tournament.id);
  });

  afterAll(async () => {
    for (const id of createdIds) await storage?.deleteTournamentPermanently(id);
  });

  it("keeps every one of 14 parallel saves", async () => {
    expect(gameNumbers).toHaveLength(14);
    await Promise.all(
      gameNumbers.map((gameNumber, index) =>
        storage.updateTournamentScores(tournament.id, gameNumber, index % 25, 24 - (index % 25), "test"),
      ),
    );

    const stored = (await storage.getTournament(tournament.id))!;
    expect(stored.finalScores).toHaveLength(14);
    expect(new Set(stored.finalScores!.map((score: any) => score.gameNumber))).toEqual(new Set(gameNumbers));
  });

  it("replaces an existing score instead of duplicating it", async () => {
    const updated = (await storage.updateTournamentScores(tournament.id, gameNumbers[0], 20, 4, "test"))!;
    const forGame = updated.finalScores!.filter((score: any) => score.gameNumber === gameNumbers[0]);
    expect(updated.finalScores).toHaveLength(14);
    expect(forGame).toMatchObject([{ team1Score: 20, team2Score: 4 }]);
  });

  it("clears one score atomically", async () => {
    const updated = (await storage.clearTournamentScore(tournament.id, gameNumbers[1]))!;
    expect(updated.finalScores).toHaveLength(13);
    expect(updated.finalScores!.some((score: any) => score.gameNumber === gameNumbers[1])).toBe(false);
  });

  it("only completes while the scores match the snapshot, then refuses score writes", async () => {
    const current = (await storage.getTournament(tournament.id))!;
    const stale = current.finalScores!.slice(1);
    expect(await storage.completeTournament(tournament.id, [], stale)).toBeUndefined();

    const completed = await storage.completeTournament(tournament.id, [], current.finalScores);
    expect(completed?.status).toBe("completed");
    const leaderboardId = completed!.leaderboardId;

    expect(await storage.updateTournamentScores(tournament.id, gameNumbers[1], 12, 12, "test")).toBeUndefined();
    expect(await storage.clearTournamentScore(tournament.id, gameNumbers[0])).toBeUndefined();
    expect(await storage.clearAllTournamentScores(tournament.id)).toBeUndefined();
    expect(await storage.completeTournament(tournament.id, [], current.finalScores)).toBeUndefined();

    const reopened = await storage.changeTournamentStatus(tournament.id, "active");
    expect(reopened).toMatchObject({ ok: true, tournament: { status: "active", results: null, completedAt: null, leaderboardId } });

    const again = await storage.completeTournament(tournament.id, [], current.finalScores);
    expect(again?.leaderboardId).toBe(leaderboardId);
  });
});
