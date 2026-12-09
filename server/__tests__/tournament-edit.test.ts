import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { generateAmericanFormatTournament } from "../../shared/american-format-generator";

const ORGANIZER = "local_organizer";
const players = ["Ana", "Bruno", "Carla", "Diego", "Eva", "Fede", "Gina", "Hugo"];
const { rounds } = generateAmericanFormatTournament({ players, courts: 2, pointsPerMatch: 24 });

const existing = {
  id: 9,
  name: "Edit me",
  date: "2030-01-01",
  time: "10:00",
  location: "Club",
  price: null,
  currency: "EUR",
  status: "active",
  tournamentMode: "fixed",
  players,
  playersCount: 8,
  courtsCount: 2,
  pointsPerMatch: 24,
  schedule: rounds,
  finalScores: [] as any[],
  results: null,
  organizerId: ORGANIZER,
  coOrganizerEmail: "co@example.com",
  registeredParticipants: [],
};

const storage = vi.hoisted(() => ({
  getUser: vi.fn(),
  getTournament: vi.fn(),
  getTournamentManagerIds: vi.fn(),
  createTournament: vi.fn(),
  updateTournament: vi.fn(),
}));

vi.mock("../storage.js", () => ({ storage }));

describe("tournament create and edit routes", () => {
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
    storage.getTournament.mockResolvedValue(existing);
    storage.createTournament.mockImplementation(async (data: any) => ({ id: 1, ...data }));
    storage.updateTournament.mockImplementation(async (_id: number, data: any) => ({ ...existing, ...data }));
  });

  const call = (method: string, path: string, body?: unknown) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { Authorization: `Bearer local:${ORGANIZER}`, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  const registrationPayload = {
    name: "FIX1 registration",
    date: "2030-06-15",
    time: "10:00",
    location: "E2E Court",
    playersCount: 8,
    courtsCount: 2,
    pointsPerMatch: 24,
    players: [],
    schedule: [],
    tournamentMode: "registration",
  };

  describe("POST /api/tournaments", () => {
    it("accepts the e2e / wizard registration payload and forces the organiser to the caller", async () => {
      const response = await call("POST", "/api/tournaments", { ...registrationPayload, price: null, currency: "EUR" });

      expect(response.status).toBe(200);
      const [data] = storage.createTournament.mock.calls[0];
      expect(data).toMatchObject({ organizerId: ORGANIZER, tournamentMode: "registration", players: [], schedule: [] });
      expect((await response.json()).canEdit).toBe(true);
    });

    it("regenerates the schedule for a fixed tournament", async () => {
      const response = await call("POST", "/api/tournaments", {
        ...registrationPayload,
        tournamentMode: "fixed",
        players,
        schedule: [],
      });

      expect(response.status).toBe(200);
      const [data] = storage.createTournament.mock.calls[0];
      expect(data.schedule.length).toBeGreaterThan(0);
      expect(data.playersCount).toBe(8);
    });

    it.each([
      ["3 players", { tournamentMode: "fixed", players: ["A", "B", "C"], playersCount: 3 }],
      ["9 courts", { courtsCount: 9 }],
      ["duplicate names", { tournamentMode: "fixed", players: ["Sam", "sam", "Sam ", "Ana"], playersCount: 4 }],
      ["a leaderboardId", { leaderboardId: "x" }],
      ["a registrationId", { registrationId: "x" }],
      ["registeredParticipants", { registeredParticipants: [] }],
      ["an organizerId", { organizerId: "someone_else" }],
    ])("rejects %s with 400", async (_label, overrides) => {
      const response = await call("POST", "/api/tournaments", { ...registrationPayload, ...overrides });

      expect(response.status).toBe(400);
      expect(typeof (await response.json()).error).toBe("string");
      expect(storage.createTournament).not.toHaveBeenCalled();
    });
  });

  describe("PUT /api/tournaments/:id", () => {
    it.each([
      [{ status: "bogus" }],
      [{ results: [] }],
      [{ finalScores: [] }],
      [{ schedule: [] }],
      [{ courtsCount: 0 }],
    ])("rejects %j with 400", async (body) => {
      const response = await call("PUT", "/api/tournaments/9", body);

      expect(response.status).toBe(400);
      expect(storage.updateTournament).not.toHaveBeenCalled();
    });

    it("saves detail edits without a guard and returns a manager-safe tournament", async () => {
      const response = await call("PUT", "/api/tournaments/9", { price: "15", currency: "EUR" });
      const body = await response.json();

      expect(response.status).toBe(200);
      expect(body).toMatchObject({ price: "15", currency: "EUR", canEdit: true });
      expect(body).not.toHaveProperty("coOrganizerEmail");
      expect(body).not.toHaveProperty("organizerId");
      expect(storage.updateTournament).toHaveBeenCalledWith(9, { price: "15" }, undefined);
    });

    it("refuses to remove a player once scores are saved", async () => {
      storage.getTournament.mockResolvedValue({
        ...existing,
        finalScores: [{ gameNumber: rounds[0].matches[0].gameNumber, team1Score: 12, team2Score: 12 }],
      });

      const response = await call("PUT", "/api/tournaments/9", { players: players.slice(0, 7) });

      expect(response.status).toBe(409);
      expect(storage.updateTournament).not.toHaveBeenCalled();
    });

    it("regenerates the schedule when a player is removed before any score, guarded on status and scores", async () => {
      const response = await call("PUT", "/api/tournaments/9", { players: players.filter((p) => p !== "Carla") });

      expect(response.status).toBe(200);
      const [, update, guard] = storage.updateTournament.mock.calls[0];
      expect(update.playersCount).toBe(7);
      expect(JSON.stringify(update.schedule)).not.toContain("Carla");
      expect(update.finalScores).toEqual([]);
      expect(guard).toEqual({ status: "active", finalScores: [] });
    });

    it("answers 409 when the guarded write finds the tournament changed", async () => {
      storage.updateTournament.mockResolvedValue(undefined);

      const response = await call("PUT", "/api/tournaments/9", { players: players.filter((p) => p !== "Carla") });

      expect(response.status).toBe(409);
    });

    it("refuses a rename after completion but allows a detail edit", async () => {
      storage.getTournament.mockResolvedValue({ ...existing, status: "completed" });

      const rename = await call("PUT", "/api/tournaments/9", { players: ["Anna", ...players.slice(1)] });
      expect(rename.status).toBe(409);

      const detail = await call("PUT", "/api/tournaments/9", { location: "Other club" });
      expect(detail.status).toBe(200);
    });
  });
});
