import { describe, expect, it } from "vitest";
import {
  normalizePlayerName,
  parseCreateTournament,
  parseScoreInput,
  planTournamentEdit,
  playerNameKey,
} from "../tournament-input";
import { generateAmericanFormatTournament } from "../american-format-generator";
import type { Tournament } from "../schema";

const players = ["Ana", "Bruno", "Carla", "Diego", "Eva", "Fede", "Gina", "Hugo"];
const schedule = generateAmericanFormatTournament({ players, courts: 2, pointsPerMatch: 24 }).rounds as any[];
const gameNumbers = schedule.flatMap((round) => round.matches.map((match: any) => match.gameNumber as number));

function tournament(overrides: Partial<Tournament> = {}): Tournament {
  return {
    id: 1,
    name: "Friday Americano",
    date: "2030-06-15",
    time: "10:00",
    location: "Club",
    price: "12",
    currency: "EUR",
    playersCount: players.length,
    courtsCount: 2,
    pointsPerMatch: 24,
    players: [...players],
    schedule,
    results: null,
    finalScores: [],
    leaderboardId: null,
    shareId: "share",
    urlSlug: "friday",
    status: "active",
    organizerId: "org",
    coOrganizerId: null,
    coOrganizerEmail: null,
    tournamentMode: "fixed",
    registrationId: null,
    registrationStatus: "closed",
    maxParticipants: null,
    registeredParticipants: [],
    registrationDeadline: null,
    createdAt: new Date(),
    completedAt: null,
    ...overrides,
  };
}

const scored = (gameNumber = gameNumbers[0]) => [{ gameNumber, team1Score: 14, team2Score: 10 }];

function expectError(result: { ok: boolean }, status: 400 | 409) {
  expect(result.ok).toBe(false);
  if (!result.ok) expect((result as any).status).toBe(status);
}

function namesIn(rounds: any[]): Set<string> {
  return new Set(rounds.flatMap((round) => round.matches.flatMap((m: any) => [...m.team1, ...m.team2])));
}

describe("normalizePlayerName / playerNameKey", () => {
  it("trims, collapses whitespace, strips zero-width chars and applies NFC", () => {
    expect(normalizePlayerName("  Ana   María\t ")).toBe("Ana María");
    expect(normalizePlayerName("A​na﻿")).toBe("Ana");
    expect(normalizePlayerName("José")).toBe("José");
    expect(normalizePlayerName("Ana Lopez")).toBe("Ana Lopez");
  });

  it("keys names case-insensitively after normalising", () => {
    expect(playerNameKey(" SAM ")).toBe(playerNameKey("sam"));
    expect(playerNameKey("José")).toBe(playerNameKey("JOSÉ"));
    expect(playerNameKey("Sa​m")).toBe(playerNameKey("Sam"));
  });
});

describe("parseScoreInput", () => {
  const t = { status: "active", pointsPerMatch: 24, schedule };
  const g = gameNumbers[0];

  it("accepts a valid score", () => {
    expect(parseScoreInput({ gameNumber: g, team1Score: 14, team2Score: 10 }, t)).toEqual({
      ok: true,
      value: { gameNumber: g, team1Score: 14, team2Score: 10 },
    });
    expect(parseScoreInput({ gameNumber: g, team1Score: 24, team2Score: 0 }, t).ok).toBe(true);
    expect(parseScoreInput({ gameNumber: g, team1Score: 12, team2Score: 12 }, t).ok).toBe(true);
  });

  it.each(["completed", "cancelled", "archived", "past"])("returns 409 when the tournament is %s, before checking the body", (status) => {
    expectError(parseScoreInput({ gameNumber: g, team1Score: 14, team2Score: 10 }, { ...t, status }), 409);
    expectError(parseScoreInput("garbage", { ...t, status }), 409);
  });

  it.each([
    [10.5, 13.5],
    [true, 23],
    [null, 24],
    ["12", "12"],
    [undefined, 24],
    [-1, 25],
    [25, -1],
    [NaN, 24],
    [Infinity, 0],
  ])("rejects scores %s / %s", (team1Score, team2Score) => {
    expectError(parseScoreInput({ gameNumber: g, team1Score, team2Score }, t), 400);
  });

  it("rejects a total that is not the points per match", () => {
    const result = parseScoreInput({ gameNumber: g, team1Score: 10, team2Score: 6 }, t);
    expectError(result, 400);
    if (!result.ok) expect(result.error).toBe("Total score must equal 24 points");
    expectError(parseScoreInput({ gameNumber: g, team1Score: 12, team2Score: 12 }, { ...t, pointsPerMatch: 16 }), 400);
    expectError(parseScoreInput({ gameNumber: g, team1Score: 20, team2Score: -4 }, { ...t, pointsPerMatch: 16 }), 400);
    expect(parseScoreInput({ gameNumber: g, team1Score: 8, team2Score: 8 }, { ...t, pointsPerMatch: 16 }).ok).toBe(true);
  });

  it.each([999, -1, 0, 1.5, "4", {}, null, true, undefined])("rejects gameNumber %s", (gameNumber) => {
    expectError(parseScoreInput({ gameNumber, team1Score: 14, team2Score: 10 }, t), 400);
  });

  it("rejects any score when the schedule is empty or missing", () => {
    expectError(parseScoreInput({ gameNumber: 1, team1Score: 14, team2Score: 10 }, { ...t, schedule: [] }), 400);
    expectError(parseScoreInput({ gameNumber: 1, team1Score: 14, team2Score: 10 }, { ...t, schedule: null }), 400);
  });

  it("rejects non-object bodies and extra keys", () => {
    expectError(parseScoreInput(null, t), 400);
    expectError(parseScoreInput([g, 14, 10], t), 400);
    expectError(parseScoreInput({ gameNumber: g, team1Score: 14, team2Score: 10, updatedBy: "x" }, t), 400);
  });
});

describe("parseCreateTournament", () => {
  // What tournament-creation-summary.tsx and the e2e specs send.
  const registrationPayload = {
    name: "Sunday Open",
    date: "2030-09-06",
    time: "10:00",
    location: "E2E Court",
    price: null,
    currency: "EUR",
    playersCount: 8,
    courtsCount: 2,
    pointsPerMatch: 16,
    players: [],
    schedule: [],
    tournamentMode: "registration",
  };

  const fixedPayload = {
    name: "Friday",
    date: "2030-06-15",
    time: "19:00",
    location: "Club",
    price: "12",
    currency: "EUR",
    playersCount: 8,
    courtsCount: 2,
    pointsPerMatch: 24,
    players,
    schedule: [],
  };

  it("accepts the wizard's registration payload", () => {
    const result = parseCreateTournament(registrationPayload);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toMatchObject({
      name: "Sunday Open",
      tournamentMode: "registration",
      playersCount: 8,
      courtsCount: 2,
      pointsPerMatch: 16,
      players: [],
      schedule: [],
      price: null,
      status: "active",
      finalScores: [],
      results: null,
    });
    expect(result.value).not.toHaveProperty("organizerId");
  });

  it("accepts the e2e payload without price or currency", () => {
    const { price, currency, ...rest } = registrationPayload;
    expect(parseCreateTournament(rest).ok).toBe(true);
  });

  it("generates the schedule for a fixed tournament and ignores the client one", () => {
    const bogus = [{ round: 1, matches: [{ team1: ["X", "Y"], team2: ["Z", "W"], gameNumber: 1, court: 1 }] }];
    const result = parseCreateTournament({ ...fixedPayload, schedule: bogus });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.schedule).toEqual(schedule);
    expect(result.value).toMatchObject({ tournamentMode: "fixed", playersCount: 8, status: "active", finalScores: [], results: null });
  });

  it("is deterministic, so the server schedule matches a client preview", () => {
    const a = parseCreateTournament(fixedPayload);
    const b = parseCreateTournament(fixedPayload);
    expect(a.ok && b.ok && a.value.schedule).toEqual(b.ok && b.value.schedule);
  });

  it("normalises player names", () => {
    const result = parseCreateTournament({ ...fixedPayload, players: [" Ana ", "Bru​no", "Carla  Lopez", ...players.slice(3)] });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.players.slice(0, 3)).toEqual(["Ana", "Bruno", "Carla Lopez"]);
  });

  it.each([
    [["Sam", "sam", "Ana", "Bo"]],
    [["Sam", "Sam ", "Ana", "Bo"]],
    [["Sam", "S​am", "Ana", "Bo"]],
    [["José", "José", "Ana", "Bo"]],
  ])("rejects duplicate names %j", (names) => {
    expectError(parseCreateTournament({ ...fixedPayload, players: names, playersCount: 4, courtsCount: 1 }), 400);
  });

  it("rejects bad player lists", () => {
    expectError(parseCreateTournament({ ...fixedPayload, players: ["A", "B", "C"], playersCount: 3 }), 400);
    const many = Array.from({ length: 21 }, (_, i) => `P${i}`);
    expectError(parseCreateTournament({ ...fixedPayload, players: many, playersCount: 21 }), 400);
    expectError(parseCreateTournament({ ...fixedPayload, players: ["A", "B", "C", " "] , playersCount: 4 }), 400);
    expectError(parseCreateTournament({ ...fixedPayload, players: ["A", "B", "C", 4], playersCount: 4 }), 400);
    expectError(parseCreateTournament({ ...fixedPayload, players: ["A", "B", "C", "x".repeat(51)], playersCount: 4 }), 400);
    expectError(parseCreateTournament({ ...fixedPayload, playersCount: 9 }), 400);
    expectError(parseCreateTournament({ ...fixedPayload, players: undefined }), 400);
  });

  it.each([0, 6, 9, 2.5, "2", null])("rejects courtsCount %s", (courtsCount) => {
    expectError(parseCreateTournament({ ...fixedPayload, courtsCount }), 400);
    expectError(parseCreateTournament({ ...registrationPayload, courtsCount }), 400);
  });

  it.each([20, 0, "24", 24.5])("rejects pointsPerMatch %s", (pointsPerMatch) => {
    expectError(parseCreateTournament({ ...fixedPayload, pointsPerMatch }), 400);
  });

  it("defaults pointsPerMatch to 24", () => {
    const { pointsPerMatch, ...rest } = fixedPayload;
    const result = parseCreateTournament(rest);
    expect(result.ok && result.value.pointsPerMatch).toBe(24);
  });

  it.each([
    "status", "results", "finalScores", "leaderboardId", "registrationId", "registeredParticipants",
    "organizerId", "shareId", "urlSlug", "completedAt", "coOrganizerEmail", "maxParticipants", "id",
  ])("rejects the server-owned field %s", (field) => {
    expectError(parseCreateTournament({ ...registrationPayload, [field]: "x" }), 400);
  });

  it("validates registration mode", () => {
    expectError(parseCreateTournament({ ...registrationPayload, players: ["A"] }), 400);
    expectError(parseCreateTournament({ ...registrationPayload, schedule }), 400);
    expectError(parseCreateTournament({ ...registrationPayload, playersCount: 3 }), 400);
    expectError(parseCreateTournament({ ...registrationPayload, playersCount: 21 }), 400);
    expectError(parseCreateTournament({ ...registrationPayload, playersCount: undefined }), 400);
    expectError(parseCreateTournament({ ...registrationPayload, tournamentMode: "bogus" }), 400);
    const noLists = parseCreateTournament({ ...registrationPayload, players: undefined, schedule: undefined });
    expect(noLists.ok && noLists.value.players).toEqual([]);
  });

  it("validates details", () => {
    expectError(parseCreateTournament({ ...registrationPayload, name: "  " }), 400);
    expectError(parseCreateTournament({ ...registrationPayload, name: "x".repeat(101) }), 400);
    expectError(parseCreateTournament({ ...registrationPayload, price: "-5" }), 400);
    expectError(parseCreateTournament({ ...registrationPayload, price: "abc" }), 400);
    expectError(parseCreateTournament({ ...registrationPayload, price: 15 }), 400);
    expectError(parseCreateTournament({ ...registrationPayload, currency: "BTC" }), 400);
    expectError(parseCreateTournament({ ...registrationPayload, date: "2030-02-30" }), 400);
    expectError(parseCreateTournament({ ...registrationPayload, time: "25:00" }), 400);
    expectError(parseCreateTournament("nope"), 400);
    const free = parseCreateTournament({ ...registrationPayload, price: "" });
    expect(free.ok && free.value.price).toBeNull();
    const trimmed = parseCreateTournament({ ...registrationPayload, name: "  Cup  " });
    expect(trimmed.ok && trimmed.value.name).toBe("Cup");
  });
});

describe("planTournamentEdit", () => {
  // What edit-tournament-modal.tsx sends from its details form.
  const details = {
    name: "Friday Americano",
    date: "2030-06-15",
    time: "10:00",
    location: "Club",
    price: "12",
    currency: "EUR",
    pointsPerMatch: 24,
  };

  it("treats the unchanged modal payload as a no-op", () => {
    expect(planTournamentEdit(tournament(), { ...details, players })).toEqual({ ok: true, value: {} });
    expect(planTournamentEdit(tournament(), {})).toEqual({ ok: true, value: {} });
  });

  it("accepts the e2e price edit on a registration tournament", () => {
    const t = tournament({ tournamentMode: "registration", players: [], schedule: [], price: null, currency: null });
    expect(planTournamentEdit(t, { price: "15", currency: "EUR" })).toEqual({ ok: true, value: { price: "15", currency: "EUR" } });
  });

  it("accepts the modal's details payload on a registration tournament", () => {
    const t = tournament({ tournamentMode: "registration", players: [], schedule: [], price: null });
    const result = planTournamentEdit(t, { ...details, price: "", location: "New Club" });
    expect(result).toEqual({ ok: true, value: { location: "New Club" } });
  });

  it.each([
    ["status", "bogus"], ["results", []], ["finalScores", []], ["schedule", []], ["playersCount", 8],
    ["organizerId", "x"], ["leaderboardId", "x"], ["tournamentMode", "fixed"], ["registeredParticipants", []],
  ])("rejects %s", (field, value) => {
    expectError(planTournamentEdit(tournament(), { [field]: value }), 400);
  });

  it("validates fields", () => {
    expectError(planTournamentEdit(tournament(), { courtsCount: 0 }), 400);
    expectError(planTournamentEdit(tournament(), { courtsCount: 6 }), 400);
    expectError(planTournamentEdit(tournament(), { pointsPerMatch: 20 }), 400);
    expectError(planTournamentEdit(tournament(), { regenerateSchedule: "yes" }), 400);
    expectError(planTournamentEdit(tournament(), { name: "" }), 400);
    expectError(planTournamentEdit(tournament(), { price: "-1" }), 400);
    expectError(planTournamentEdit(tournament(), null), 400);
  });

  it("does not revalidate an unchanged legacy value", () => {
    const t = tournament({ price: "12 EUR" });
    expect(planTournamentEdit(t, { ...details, price: "12 EUR", location: "Other" })).toEqual({ ok: true, value: { location: "Other" } });
  });

  it("allows detail edits in any status", () => {
    for (const status of ["completed", "cancelled", "archived"]) {
      expect(planTournamentEdit(tournament({ status, finalScores: scored() }), { name: "Renamed Cup" })).toEqual({
        ok: true,
        value: { name: "Renamed Cup" },
      });
    }
  });

  it("returns 409 for structural edits or renames when not active", () => {
    const renamed = ["Anita", ...players.slice(1)];
    for (const status of ["completed", "cancelled", "archived"]) {
      const t = tournament({ status });
      expectError(planTournamentEdit(t, { players: renamed }), 409);
      expectError(planTournamentEdit(t, { players: players.slice(0, 7) }), 409);
      expectError(planTournamentEdit(t, { courtsCount: 1 }), 409);
      expectError(planTournamentEdit(t, { pointsPerMatch: 16 }), 409);
      expectError(planTournamentEdit(t, { regenerateSchedule: true }), 409);
    }
  });

  it("returns 409 for structural edits while scores are saved", () => {
    const t = tournament({ finalScores: scored() });
    for (const body of [
      { players: players.filter((p) => p !== "Carla") },
      { players: [...players, "Ivan"] },
      { courtsCount: 1 },
      { pointsPerMatch: 16 },
      { regenerateSchedule: true },
    ]) {
      const result = planTournamentEdit(t, body);
      expectError(result, 409);
      if (!result.ok) expect(result.error).toBe("Scores are recorded. Reset all scores before changing players, courts or points.");
    }
  });

  it("ignores saved scores for games that are not in the schedule", () => {
    const result = planTournamentEdit(tournament({ finalScores: scored(999) }), { courtsCount: 1 });
    expect(result.ok).toBe(true);
  });

  it("regenerates the schedule when a player is removed and no scores are saved", () => {
    const remaining = players.filter((p) => p !== "Carla");
    const result = planTournamentEdit(tournament(), { ...details, players: remaining });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toMatchObject({ players: remaining, playersCount: 7, finalScores: [], results: null });
    const names = namesIn(result.value.schedule!);
    expect(names.has("Carla")).toBe(false);
    expect([...names].sort()).toEqual([...remaining].sort());
    expect(result.value.schedule).toEqual(generateAmericanFormatTournament({ players: remaining, courts: 2, pointsPerMatch: 24 }).rounds);
  });

  it("regenerates when players are added or courts change", () => {
    const added = planTournamentEdit(tournament(), { players: [...players, "Ivan", "Juan", "Kai", "Leo"] });
    expect(added.ok && added.value.playersCount).toBe(12);
    expect(added.ok && namesIn(added.value.schedule!).has("Leo")).toBe(true);

    const courts = planTournamentEdit(tournament(), { courtsCount: 1 });
    expect(courts.ok).toBe(true);
    if (courts.ok) {
      expect(courts.value.courtsCount).toBe(1);
      expect(courts.value.schedule!.every((r: any) => r.matches.length === 1)).toBe(true);
      expect(courts.value.playersCount).toBe(8);
    }
  });

  it("regenerates on request", () => {
    const result = planTournamentEdit(tournament(), { regenerateSchedule: true });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.schedule).toEqual(schedule);
      expect(result.value).toMatchObject({ finalScores: [], results: null, playersCount: 8 });
    }
    expect(planTournamentEdit(tournament(), { regenerateSchedule: false })).toEqual({ ok: true, value: {} });
  });

  it("changes points per match without regenerating the schedule", () => {
    const result = planTournamentEdit(tournament(), { ...details, players, pointsPerMatch: 16 });
    expect(result).toEqual({ ok: true, value: { pointsPerMatch: 16, finalScores: [], results: null } });
  });

  it("renames a player in place and keeps scores", () => {
    const t = tournament({ finalScores: scored() });
    const renamed = players.map((p) => (p === "Diego" ? "  Diego  Martín " : p));
    const result = planTournamentEdit(t, { ...details, players: renamed });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(Object.keys(result.value).sort()).toEqual(["players", "schedule"]);
    expect(result.value.players).toEqual(players.map((p) => (p === "Diego" ? "Diego Martín" : p)));
    const flat = (rounds: any[]) => rounds.flatMap((r) => r.matches);
    flat(result.value.schedule!).forEach((match: any, index: number) => {
      const before = flat(schedule)[index];
      const swap = (n: string) => (n === "Diego" ? "Diego Martín" : n);
      expect(match.gameNumber).toBe(before.gameNumber);
      expect(match.team1).toEqual(before.team1.map(swap));
      expect(match.team2).toEqual(before.team2.map(swap));
    });
  });

  it("allows a case-only rename", () => {
    const result = planTournamentEdit(tournament(), { players: players.map((p) => (p === "Ana" ? "ANA" : p)) });
    expect(result.ok && result.value.players![0]).toBe("ANA");
  });

  it("rejects a rename onto another player's name (merge) or a swap", () => {
    expectError(planTournamentEdit(tournament(), { players: ["Bruno", "Bruno", ...players.slice(2)] }), 400);
    expectError(planTournamentEdit(tournament(), { players: ["Ana", "Ana ", ...players.slice(2)] }), 400);
    expectError(planTournamentEdit(tournament(), { players: ["Bruno", "Ana", ...players.slice(2)] }), 400);
    expectError(planTournamentEdit(tournament(), { players: ["Zoe", "ana", ...players.slice(2)] }), 400);
  });

  it("rejects players on a registration tournament", () => {
    const t = tournament({ tournamentMode: "registration", players: [], schedule: [] });
    expectError(planTournamentEdit(t, { players }), 400);
  });

  it("lets a registration tournament without a schedule change courts and points", () => {
    const t = tournament({ tournamentMode: "registration", players: [], schedule: [] });
    const result = planTournamentEdit(t, { courtsCount: 3, pointsPerMatch: 32 });
    expect(result).toEqual({ ok: true, value: { courtsCount: 3, pointsPerMatch: 32, finalScores: [], results: null } });
    expectError(planTournamentEdit(t, { regenerateSchedule: true }), 400);
  });
});
