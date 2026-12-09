import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { generateAmericanFormatTournament } from "../../shared/american-format-generator";

const ORGANIZER = "local_organizer";
const players = ["Ana", "Bruno", "Carla", "Diego", "Eva", "Fede", "Gina", "Hugo"];
const { rounds } = generateAmericanFormatTournament({ players, courts: 2, pointsPerMatch: 24 });
const firstGame = rounds[0].matches[0].gameNumber;

const baseTournament = {
  id: 7,
  name: "Lifecycle",
  status: "active",
  tournamentMode: "fixed",
  players,
  playersCount: 8,
  courtsCount: 2,
  pointsPerMatch: 24,
  schedule: rounds,
  finalScores: [] as any[],
  results: null,
  leaderboardId: null,
  completedAt: null,
  organizerId: ORGANIZER,
  coOrganizerEmail: "co@example.com",
  registeredParticipants: [{ id: "p1", name: "Ana", email: "ana@example.com", userId: "u1" }],
};

const storage = vi.hoisted(() => ({
  getUser: vi.fn(),
  getTournament: vi.fn(),
  getTournamentManagerIds: vi.fn(),
  updateTournamentScores: vi.fn(),
  clearTournamentScore: vi.fn(),
  clearAllTournamentScores: vi.fn(),
  changeTournamentStatus: vi.fn(),
  archiveTournament: vi.fn(),
}));

vi.mock("../storage.js", () => ({ storage }));

describe("score and lifecycle routes", () => {
  let server: Server;
  let baseUrl: string;

  beforeAll(async () => {
    vi.stubEnv("LOCAL_AUTH", "true");
    vi.stubEnv("NODE_ENV", "test");
    const { createApp } = await import("../app");
    const app = await createApp();
    server = app.listen(0);
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(() => {
    server?.close();
    vi.unstubAllEnvs();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    storage.getUser.mockResolvedValue({ id: ORGANIZER, role: "organizer" });
    storage.getTournamentManagerIds.mockResolvedValue([ORGANIZER]);
    storage.getTournament.mockResolvedValue(baseTournament);
    storage.updateTournamentScores.mockImplementation(
      async (_id: number, gameNumber: number, team1Score: number, team2Score: number, updatedBy: string) => ({
        ...baseTournament,
        finalScores: [{ gameNumber, team1Score, team2Score, updatedBy, updatedAt: "now" }],
      }),
    );
    storage.clearTournamentScore.mockResolvedValue({ ...baseTournament });
    storage.clearAllTournamentScores.mockResolvedValue({ ...baseTournament });
  });

  const call = (method: string, path: string, body?: unknown) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { Authorization: `Bearer local:${ORGANIZER}`, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const putScore = (body: unknown) => call("PUT", "/api/tournaments/7/scores", body);

  describe("PUT /scores", () => {
    it("saves a valid score and returns a manager-safe tournament", async () => {
      const response = await putScore({ gameNumber: firstGame, team1Score: 14, team2Score: 10 });
      const body = await response.json();

      expect(response.status).toBe(200);
      expect(storage.updateTournamentScores).toHaveBeenCalledWith(7, firstGame, 14, 10, ORGANIZER);
      expect(body.canEdit).toBe(true);
      expect(body.finalScores).toEqual([{ gameNumber: firstGame, team1Score: 14, team2Score: 10, updatedAt: "now" }]);
      expect(body).not.toHaveProperty("organizerId");
      expect(body).not.toHaveProperty("coOrganizerEmail");
      expect(body.registeredParticipants[0]).not.toHaveProperty("email");
      expect(body.registeredParticipants[0]).not.toHaveProperty("userId");
    });

    it.each([
      [{ gameNumber: firstGame, team1Score: 10.5, team2Score: 13.5 }],
      [{ gameNumber: firstGame, team1Score: true, team2Score: 23 }],
      [{ gameNumber: firstGame, team1Score: null, team2Score: 24 }],
      [{ gameNumber: firstGame, team1Score: "12", team2Score: "12" }],
      [{ gameNumber: firstGame, team1Score: 20, team2Score: 10 }],
      [{ gameNumber: 999, team1Score: 12, team2Score: 12 }],
      [{ gameNumber: -1, team1Score: 12, team2Score: 12 }],
      [{ gameNumber: 1.5, team1Score: 12, team2Score: 12 }],
      [{ gameNumber: "4", team1Score: 12, team2Score: 12 }],
      [{ gameNumber: {}, team1Score: 12, team2Score: 12 }],
    ])("rejects %j with 400", async (body) => {
      const response = await putScore(body);

      expect(response.status).toBe(400);
      expect(typeof (await response.json()).error).toBe("string");
      expect(storage.updateTournamentScores).not.toHaveBeenCalled();
    });

    it("rejects a score on a tournament without a schedule", async () => {
      storage.getTournament.mockResolvedValue({ ...baseTournament, schedule: [] });

      const response = await putScore({ gameNumber: 1, team1Score: 12, team2Score: 12 });

      expect(response.status).toBe(400);
    });

    it.each(["completed", "cancelled", "archived"])("refuses scores on a %s tournament with 409", async (status) => {
      storage.getTournament.mockResolvedValue({ ...baseTournament, status });

      const response = await putScore({ gameNumber: firstGame, team1Score: 12, team2Score: 12 });

      expect(response.status).toBe(409);
      expect(storage.updateTournamentScores).not.toHaveBeenCalled();
    });

    it("answers 409 when the tournament stopped being active before the write", async () => {
      storage.getTournament
        .mockResolvedValueOnce(baseTournament)
        .mockResolvedValueOnce({ ...baseTournament, status: "completed" });
      storage.updateTournamentScores.mockResolvedValue(undefined);

      const response = await putScore({ gameNumber: firstGame, team1Score: 12, team2Score: 12 });

      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({ error: "Reopen the tournament to change scores" });
    });

    it("answers 404 when the tournament disappeared before the write", async () => {
      storage.getTournament.mockResolvedValueOnce(baseTournament).mockResolvedValueOnce(undefined);
      storage.updateTournamentScores.mockResolvedValue(undefined);

      const response = await putScore({ gameNumber: firstGame, team1Score: 12, team2Score: 12 });

      expect(response.status).toBe(404);
    });
  });

  describe("DELETE /scores", () => {
    it("clears one scheduled game", async () => {
      const response = await call("DELETE", `/api/tournaments/7/scores/${firstGame}`);

      expect(response.status).toBe(200);
      expect(storage.clearTournamentScore).toHaveBeenCalledWith(7, firstGame);
      expect((await response.json()).canEdit).toBe(true);
    });

    it("rejects a game that is not in the schedule", async () => {
      const response = await call("DELETE", "/api/tournaments/7/scores/999");

      expect(response.status).toBe(400);
      expect(storage.clearTournamentScore).not.toHaveBeenCalled();
    });

    it.each(["completed", "cancelled", "archived"])("refuses to clear one score on a %s tournament", async (status) => {
      storage.getTournament.mockResolvedValue({ ...baseTournament, status });

      const response = await call("DELETE", `/api/tournaments/7/scores/${firstGame}`);

      expect(response.status).toBe(409);
      expect(storage.clearTournamentScore).not.toHaveBeenCalled();
    });

    it("refuses to clear all scores unless the tournament is active", async () => {
      storage.clearAllTournamentScores.mockResolvedValue(undefined);
      storage.getTournament.mockResolvedValue({ ...baseTournament, status: "completed" });

      const response = await call("DELETE", "/api/tournaments/7/scores");

      expect(response.status).toBe(409);
    });

    it("clears all scores of an active tournament", async () => {
      const response = await call("DELETE", "/api/tournaments/7/scores");

      expect(response.status).toBe(200);
      expect((await response.json()).finalScores).toEqual([]);
    });
  });

  describe("PATCH /status", () => {
    it("rejects unknown statuses", async () => {
      const response = await call("PATCH", "/api/tournaments/7/status", { status: "completed" });

      expect(response.status).toBe(400);
      expect(storage.changeTournamentStatus).not.toHaveBeenCalled();
    });

    it("passes refusals from the transition rules through", async () => {
      storage.changeTournamentStatus.mockResolvedValue({ ok: false, status: 409, error: "A completed tournament cannot be cancelled" });

      const response = await call("PATCH", "/api/tournaments/7/status", { status: "cancelled" });

      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({ error: "A completed tournament cannot be cancelled" });
    });

    it("returns the sanitised tournament on success", async () => {
      storage.changeTournamentStatus.mockResolvedValue({ ok: true, tournament: { ...baseTournament } });

      const response = await call("PATCH", "/api/tournaments/7/status", { status: "active" });
      const body = await response.json();

      expect(response.status).toBe(200);
      expect(storage.changeTournamentStatus).toHaveBeenCalledWith(7, "active");
      expect(body).not.toHaveProperty("coOrganizerEmail");
      expect(body.canEdit).toBe(true);
    });
  });
});

describe("planStatusChange", () => {
  let planStatusChange: typeof import("../storage").planStatusChange;

  beforeAll(async () => {
    vi.doMock("../db.js", () => ({ db: {} }));
    ({ planStatusChange } = await vi.importActual<typeof import("../storage")>("../storage"));
  });

  const row = (overrides: Record<string, unknown> = {}) => ({
    status: "active",
    results: null,
    tournamentMode: "fixed",
    schedule: rounds,
    registrationId: null,
    registeredParticipants: [],
    maxParticipants: null,
    playersCount: 8,
    ...overrides,
  }) as any;

  it("cancels only an active tournament", () => {
    expect(planStatusChange(row(), "cancelled")).toEqual({
      ok: true,
      updates: { status: "cancelled", registrationStatus: "closed" },
    });
    expect(planStatusChange(row({ status: "completed" }), "cancelled").ok).toBe(false);
    expect(planStatusChange(row({ status: "archived" }), "cancelled").ok).toBe(false);
  });

  it("reopens a completed tournament: results and completedAt cleared, leaderboard id untouched", () => {
    const plan = planStatusChange(row({ status: "completed", results: [{ player: "Ana" }] }), "active");
    expect(plan).toEqual({
      ok: true,
      updates: { status: "active", results: null, completedAt: null, registrationStatus: "closed" },
    });
  });

  it("restores an archived tournament to completed when it has results, else active", () => {
    expect(planStatusChange(row({ status: "archived", results: [{ player: "Ana" }] }), "active")).toEqual({
      ok: true,
      updates: { status: "completed", registrationStatus: "closed" },
    });
    expect(planStatusChange(row({ status: "archived" }), "active")).toMatchObject({
      ok: true,
      updates: { status: "active" },
    });
  });

  it("keeps registration closed once a schedule exists, even with a registration link", () => {
    const converted = row({ status: "cancelled", registrationId: "reg", tournamentMode: "fixed" });
    expect(planStatusChange(converted, "active")).toEqual({
      ok: true,
      updates: { status: "active", registrationStatus: "closed" },
    });
  });

  it("reopens registration for a registration tournament without a schedule", () => {
    const open = row({ status: "cancelled", registrationId: "reg", tournamentMode: "registration", schedule: [] });
    expect(planStatusChange(open, "active")).toEqual({
      ok: true,
      updates: { status: "active", registrationStatus: "open" },
    });
    const full = { ...open, registeredParticipants: new Array(8).fill({}) };
    expect(planStatusChange(full, "active")).toMatchObject({ updates: { registrationStatus: "full" } });
  });

  it("treats a change to the current status as a no-op", () => {
    expect(planStatusChange(row(), "active")).toEqual({ ok: true, updates: null });
    expect(planStatusChange(row({ status: "archived" }), "archived")).toEqual({ ok: true, updates: null });
  });
});
