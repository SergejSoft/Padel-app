/**
 * Server-side input rules for creating and editing tournaments and saving
 * scores. Pure functions with no I/O, so the routes stay thin and every rule
 * is unit-tested here.
 *
 * Results are `{ ok: true, value }` or `{ ok: false, status, error }`, where
 * 400 means the input is invalid and 409 means the tournament's current
 * state forbids the change.
 */
import { generateAmericanFormatTournament } from "./american-format-generator.js";
import type { InsertTournament, Tournament } from "./schema.js";
import { TOURNAMENT_CONFIG } from "./tournament-config.js";
import { scoreProgress } from "./tournament-lifecycle.js";

export type InputResult<T> = { ok: true; value: T } | { ok: false; status: 400 | 409; error: string };

type Failure = { ok: false; status: 400 | 409; error: string };

const fail = (status: 400 | 409, error: string): Failure => ({ ok: false, status, error });
const badRequest = (error: string): Failure => fail(400, error);

// ---------------------------------------------------------------------------
// Player names

// Zero-width space/joiners, word joiner, BOM and soft hyphen: invisible, so two
// names that differ only by them look identical to people.
const INVISIBLE_CHARS = /[​-‍⁠﻿­]/g;

/** NFC, without invisible characters, trimmed, inner whitespace runs collapsed to one space. */
export function normalizePlayerName(raw: string): string {
  return raw.normalize("NFC").replace(INVISIBLE_CHARS, "").replace(/\s+/g, " ").trim();
}

/** Identity used to detect duplicate players: normalised and case-insensitive. */
export function playerNameKey(name: string): string {
  return normalizePlayerName(name).toLocaleLowerCase();
}

/** Validates and normalises a full player list for a fixed tournament. */
function parsePlayerList(value: unknown): InputResult<string[]> {
  if (!Array.isArray(value)) return badRequest("Players must be a list of names");
  const { MIN_PLAYERS, MAX_PLAYERS } = TOURNAMENT_CONFIG;
  const { MAX_PLAYER_NAME_LENGTH } = TOURNAMENT_CONFIG.VALIDATION;
  if (value.length < MIN_PLAYERS) return badRequest(`At least ${MIN_PLAYERS} players are required`);
  if (value.length > MAX_PLAYERS) return badRequest(`At most ${MAX_PLAYERS} players are allowed`);

  const names: string[] = [];
  const seen = new Map<string, string>();
  for (const [index, raw] of value.entries()) {
    if (typeof raw !== "string") return badRequest(`Player ${index + 1}: name must be text`);
    const name = normalizePlayerName(raw);
    if (name.length === 0) return badRequest(`Player ${index + 1}: name cannot be empty`);
    if (name.length > MAX_PLAYER_NAME_LENGTH) {
      return badRequest(`Player ${index + 1}: name is too long (max ${MAX_PLAYER_NAME_LENGTH} characters)`);
    }
    const key = playerNameKey(name);
    const earlier = seen.get(key);
    if (earlier !== undefined) return badRequest(`Duplicate player name: ${name} (same as ${earlier})`);
    seen.set(key, name);
    names.push(name);
  }
  return { ok: true, value: names };
}

// ---------------------------------------------------------------------------
// Small field validators

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function rejectUnknownKeys(body: Record<string, unknown>, allowed: ReadonlySet<string>): Failure | null {
  const unknown = Object.keys(body).filter((key) => !allowed.has(key));
  if (unknown.length === 0) return null;
  return badRequest(`Field${unknown.length > 1 ? "s" : ""} cannot be set: ${unknown.join(", ")}`);
}

function strictInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value);
}

function parseCourts(value: unknown): InputResult<number> {
  const { MIN_COURTS, MAX_COURTS } = TOURNAMENT_CONFIG;
  if (!strictInteger(value) || value < MIN_COURTS || value > MAX_COURTS) {
    return badRequest(`Courts must be a whole number from ${MIN_COURTS} to ${MAX_COURTS}`);
  }
  return { ok: true, value };
}

function parsePointsPerMatch(value: unknown): InputResult<number> {
  const options = TOURNAMENT_CONFIG.POINTS_PER_MATCH_OPTIONS as readonly number[];
  if (!strictInteger(value) || !options.includes(value)) {
    return badRequest(`Points per match must be ${options.slice(0, -1).join(", ")} or ${options[options.length - 1]}`);
  }
  return { ok: true, value };
}

function parsePlayersCount(value: unknown): InputResult<number> {
  const { MIN_PLAYERS, MAX_PLAYERS } = TOURNAMENT_CONFIG;
  if (!strictInteger(value) || value < MIN_PLAYERS || value > MAX_PLAYERS) {
    return badRequest(`Players must be a whole number from ${MIN_PLAYERS} to ${MAX_PLAYERS}`);
  }
  return { ok: true, value };
}

/** Optional text: a string (trimmed, "" becomes null) or null. */
function parseOptionalText(value: unknown, label: string, maxLength: number): InputResult<string | null> {
  if (value === null) return { ok: true, value: null };
  if (typeof value !== "string") return badRequest(`${label} must be text`);
  const trimmed = value.trim();
  if (trimmed.length > maxLength) return badRequest(`${label} is too long (max ${maxLength} characters)`);
  return { ok: true, value: trimmed === "" ? null : trimmed };
}

function parseName(value: unknown): InputResult<string> {
  const { MAX_TOURNAMENT_NAME_LENGTH } = TOURNAMENT_CONFIG.VALIDATION;
  if (typeof value !== "string" || value.trim() === "") return badRequest("Tournament name is required");
  const name = value.trim();
  if (name.length > MAX_TOURNAMENT_NAME_LENGTH) {
    return badRequest(`Tournament name is too long (max ${MAX_TOURNAMENT_NAME_LENGTH} characters)`);
  }
  return { ok: true, value: name };
}

function parseDate(value: unknown): InputResult<string | null> {
  const parsed = parseOptionalText(value, "Date", 10);
  if (!parsed.ok || parsed.value === null) return parsed;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(parsed.value);
  const date = match ? new Date(Date.UTC(+match[1], +match[2] - 1, +match[3])) : null;
  if (!match || !date || date.getUTCMonth() !== +match[2] - 1 || date.getUTCDate() !== +match[3]) {
    return badRequest("Date must be a valid date (YYYY-MM-DD)");
  }
  return parsed;
}

function parseTime(value: unknown): InputResult<string | null> {
  const parsed = parseOptionalText(value, "Time", 5);
  if (!parsed.ok || parsed.value === null) return parsed;
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(parsed.value)) return badRequest("Time must be HH:MM");
  return parsed;
}

function parseLocation(value: unknown): InputResult<string | null> {
  return parseOptionalText(value, "Location", TOURNAMENT_CONFIG.VALIDATION.MAX_LOCATION_LENGTH);
}

/** A price is text holding a non-negative number, or null / "" for free. */
function parsePrice(value: unknown): InputResult<string | null> {
  const parsed = parseOptionalText(value, "Price", 20);
  if (!parsed.ok || parsed.value === null) return parsed;
  const amount = Number(parsed.value);
  if (!Number.isFinite(amount) || amount < 0) return badRequest("Price must be a number that is not negative");
  return parsed;
}

const CURRENCIES = ["EUR", "GBP", "USD"] as const;

function parseCurrency(value: unknown): InputResult<string | null> {
  if (value === null) return { ok: true, value: null };
  if (typeof value !== "string" || !(CURRENCIES as readonly string[]).includes(value)) {
    return badRequest(`Currency must be one of ${CURRENCIES.join(", ")}`);
  }
  return { ok: true, value };
}

type DetailField = "name" | "date" | "time" | "location" | "price" | "currency";

const DETAIL_PARSERS: Record<DetailField, (value: unknown) => InputResult<string | null>> = {
  name: parseName,
  date: parseDate,
  time: parseTime,
  location: parseLocation,
  price: parsePrice,
  currency: parseCurrency,
};

function generateSchedule(players: readonly string[], courts: number, pointsPerMatch: number): InputResult<any[]> {
  const { rounds, validation } = generateAmericanFormatTournament({ players, courts, pointsPerMatch });
  if (!validation.isValid || rounds.length === 0) {
    return badRequest(`Could not generate a schedule: ${validation.errors.join(", ") || "no rounds"}`);
  }
  return { ok: true, value: rounds as any[] };
}

// ---------------------------------------------------------------------------
// Scores

function scheduledGameNumbers(schedule: unknown): Set<number> {
  const numbers = new Set<number>();
  if (!Array.isArray(schedule)) return numbers;
  for (const round of schedule) {
    const matches = isPlainObject(round) ? round.matches : undefined;
    if (!Array.isArray(matches)) continue;
    for (const match of matches) {
      if (isPlainObject(match) && strictInteger(match.gameNumber)) numbers.add(match.gameNumber);
    }
  }
  return numbers;
}

const SCORE_KEYS = new Set(["gameNumber", "team1Score", "team2Score"]);

/**
 * Body of PUT /api/tournaments/:id/scores. Status is checked first (409),
 * then the body (400). Values must already be integers: no string or boolean
 * coercion.
 */
export function parseScoreInput(
  body: unknown,
  t: { status: string; pointsPerMatch: number; schedule: unknown },
): InputResult<{ gameNumber: number; team1Score: number; team2Score: number }> {
  if (t.status !== TOURNAMENT_CONFIG.STATUS.ACTIVE) return fail(409, "Reopen the tournament to change scores");
  if (!isPlainObject(body)) return badRequest("Send gameNumber, team1Score and team2Score");
  const unknown = rejectUnknownKeys(body, SCORE_KEYS);
  if (unknown) return unknown;

  const { gameNumber, team1Score, team2Score } = body;
  if (!strictInteger(gameNumber)) return badRequest("Game number must be a whole number");
  const games = scheduledGameNumbers(t.schedule);
  if (games.size === 0) return badRequest("This tournament has no schedule yet");
  if (!games.has(gameNumber)) return badRequest(`Game ${gameNumber} is not in the schedule`);

  if (!strictInteger(team1Score) || !strictInteger(team2Score)) return badRequest("Scores must be whole numbers");
  const max = t.pointsPerMatch;
  if (team1Score < 0 || team2Score < 0 || team1Score > max || team2Score > max) {
    return badRequest(`Each score must be between 0 and ${max}`);
  }
  if (team1Score + team2Score !== max) return badRequest(`Total score must equal ${max} points`);

  return { ok: true, value: { gameNumber, team1Score, team2Score } };
}

// ---------------------------------------------------------------------------
// Create

/**
 * Fields POST /api/tournaments accepts. These are exactly what the client
 * sends (tournament-creation-summary.tsx, the e2e specs). Everything else
 * (status, results, finalScores, leaderboardId, shareId, urlSlug,
 * registrationId, registeredParticipants, maxParticipants, organizer fields,
 * timestamps...) is owned by the server.
 */
export const CREATE_TOURNAMENT_FIELDS: ReadonlySet<string> = new Set([
  "name", "date", "time", "location", "price", "currency",
  "playersCount", "courtsCount", "pointsPerMatch", "players", "schedule", "tournamentMode",
]);

export function parseCreateTournament(body: unknown): InputResult<Omit<InsertTournament, "organizerId">> {
  if (!isPlainObject(body)) return badRequest("Invalid tournament");
  const unknown = rejectUnknownKeys(body, CREATE_TOURNAMENT_FIELDS);
  if (unknown) return unknown;

  const details: Partial<Record<DetailField, string | null>> = {};
  for (const field of Object.keys(DETAIL_PARSERS) as DetailField[]) {
    if (field !== "name" && body[field] === undefined) continue;
    const parsed = DETAIL_PARSERS[field](body[field]);
    if (!parsed.ok) return parsed;
    details[field] = parsed.value;
  }

  const courts = parseCourts(body.courtsCount);
  if (!courts.ok) return courts;
  const points = body.pointsPerMatch === undefined
    ? { ok: true as const, value: TOURNAMENT_CONFIG.DEFAULT_POINTS_PER_MATCH }
    : parsePointsPerMatch(body.pointsPerMatch);
  if (!points.ok) return points;

  const mode = body.tournamentMode ?? TOURNAMENT_CONFIG.TOURNAMENT_MODE.FIXED_PLAYERS;
  if (mode !== "fixed" && mode !== "registration") return badRequest('Tournament mode must be "fixed" or "registration"');
  if (body.schedule !== undefined && !Array.isArray(body.schedule)) return badRequest("Schedule must be a list");

  const base = {
    ...details,
    name: details.name as string,
    courtsCount: courts.value,
    pointsPerMatch: points.value,
    tournamentMode: mode,
    finalScores: [],
    results: null,
    status: TOURNAMENT_CONFIG.STATUS.ACTIVE,
  };

  if (mode === "registration") {
    if (body.players !== undefined && !(Array.isArray(body.players) && body.players.length === 0)) {
      return badRequest("A registration tournament starts with no players; they join through the registration link");
    }
    if (Array.isArray(body.schedule) && body.schedule.length > 0) {
      return badRequest("A registration tournament starts with no schedule");
    }
    const capacity = parsePlayersCount(body.playersCount);
    if (!capacity.ok) return capacity;
    return { ok: true, value: { ...base, playersCount: capacity.value, players: [], schedule: [] } };
  }

  const players = parsePlayerList(body.players);
  if (!players.ok) return players;
  if (body.playersCount !== undefined && body.playersCount !== players.value.length) {
    return badRequest(`Players count (${String(body.playersCount)}) does not match the ${players.value.length} names given`);
  }
  // The client schedule is ignored: the generator is deterministic for the
  // same ordered players and courts, so this matches any client preview.
  const schedule = generateSchedule(players.value, courts.value, points.value);
  if (!schedule.ok) return schedule;

  return {
    ok: true,
    value: { ...base, playersCount: players.value.length, players: players.value, schedule: schedule.value },
  };
}

// ---------------------------------------------------------------------------
// Edit

/**
 * Fields PUT /api/tournaments/:id accepts: the edit modal's details form
 * (name, date, time, location, price, currency, pointsPerMatch), its player
 * list (fixed mode), courtsCount, and the regenerate button's
 * { regenerateSchedule: true }. The schedule itself, scores, results, status
 * and playersCount are derived on the server.
 */
export const EDIT_TOURNAMENT_FIELDS: ReadonlySet<string> = new Set([
  "name", "date", "time", "location", "price", "currency",
  "pointsPerMatch", "courtsCount", "players", "regenerateSchedule",
]);

/** "" and null both mean "no value" for optional details. */
function sameDetail(a: unknown, b: unknown): boolean {
  const norm = (v: unknown) => (v === "" || v === undefined ? null : typeof v === "string" ? v.trim() : v);
  return norm(a) === norm(b);
}

function renameInSchedule(schedule: readonly any[], rename: ReadonlyMap<string, string>): any[] {
  const swap = (name: unknown) => (typeof name === "string" ? rename.get(name) ?? name : name);
  return schedule.map((round) => ({
    ...round,
    matches: Array.isArray(round?.matches)
      ? round.matches.map((match: any) => ({
          ...match,
          team1: Array.isArray(match?.team1) ? match.team1.map(swap) : match?.team1,
          team2: Array.isArray(match?.team2) ? match.team2.map(swap) : match?.team2,
        }))
      : round?.matches,
  }));
}

/**
 * Turns an edit request into the exact update to store.
 *
 * - Detail fields (name, date, time, location, price, currency) may change in
 *   any status. Unchanged values are left out of the update.
 * - Structural changes (player count, courts, points per match, or
 *   regenerateSchedule: true) and player renames need status "active" (409).
 * - Structural changes need every saved score cleared first (409). They then
 *   rebuild the schedule (when there are players) and reset finalScores and
 *   results; a points change alone keeps the schedule.
 * - A rename with the same number of players maps old[i] to new[i] across the
 *   schedule, so scores keyed by game number stay with the right people.
 */
export function planTournamentEdit(existing: Tournament, body: unknown): InputResult<Partial<InsertTournament>> {
  if (!isPlainObject(body)) return badRequest("Invalid tournament update");
  const unknown = rejectUnknownKeys(body, EDIT_TOURNAMENT_FIELDS);
  if (unknown) return unknown;

  const update: Partial<InsertTournament> = {};

  for (const field of Object.keys(DETAIL_PARSERS) as DetailField[]) {
    if (body[field] === undefined) continue;
    // Skip unchanged values before validating, so a legacy value the form
    // echoes back never blocks an unrelated edit.
    if (sameDetail(body[field], existing[field])) continue;
    const parsed = DETAIL_PARSERS[field](body[field]);
    if (!parsed.ok) return parsed;
    if (sameDetail(parsed.value, existing[field])) continue;
    (update as Record<string, unknown>)[field] = parsed.value;
  }

  let courtsCount = existing.courtsCount;
  let courtsChanged = false;
  if (body.courtsCount !== undefined) {
    const parsed = parseCourts(body.courtsCount);
    if (!parsed.ok) return parsed;
    courtsChanged = parsed.value !== existing.courtsCount;
    courtsCount = parsed.value;
  }

  let pointsPerMatch = existing.pointsPerMatch;
  let pointsChanged = false;
  if (body.pointsPerMatch !== undefined) {
    const parsed = parsePointsPerMatch(body.pointsPerMatch);
    if (!parsed.ok) return parsed;
    pointsChanged = parsed.value !== existing.pointsPerMatch;
    pointsPerMatch = parsed.value;
  }

  if (body.regenerateSchedule !== undefined && typeof body.regenerateSchedule !== "boolean") {
    return badRequest("regenerateSchedule must be true or false");
  }
  const regenerateRequested = body.regenerateSchedule === true;

  const isRegistration = existing.tournamentMode === TOURNAMENT_CONFIG.TOURNAMENT_MODE.SELF_REGISTRATION;
  const oldPlayers: string[] = Array.isArray(existing.players) ? existing.players : [];
  let players = oldPlayers;
  let countChanged = false;
  let rename: Map<string, string> | null = null;

  if (body.players !== undefined) {
    if (isRegistration) {
      return badRequest("Players in a registration tournament are managed through the participants API");
    }
    const parsed = parsePlayerList(body.players);
    if (!parsed.ok) return parsed;
    const next = parsed.value;

    if (next.length !== oldPlayers.length) {
      countChanged = true;
      players = next;
    } else {
      const oldIndexByKey = new Map(oldPlayers.map((name, index) => [playerNameKey(name), index]));
      const changes = new Map<string, string>();
      for (const [index, name] of next.entries()) {
        const oldIndex = oldIndexByKey.get(playerNameKey(name));
        if (oldIndex !== undefined && oldIndex !== index) {
          return badRequest(
            `${name} is already player ${oldIndex + 1}; rename players one at a time instead of swapping or merging names`,
          );
        }
        if (name !== oldPlayers[index]) changes.set(oldPlayers[index], name);
      }
      if (changes.size > 0) {
        rename = changes;
        players = next;
      }
    }
  }

  const structural = countChanged || courtsChanged || pointsChanged || regenerateRequested;
  if ((structural || rename) && existing.status !== TOURNAMENT_CONFIG.STATUS.ACTIVE) {
    return fail(409, "Reopen the tournament before changing players, courts or points");
  }

  if (structural) {
    if (scoreProgress(existing).scored > 0) {
      return fail(409, "Scores are recorded. Reset all scores before changing players, courts or points.");
    }

    const hasSchedule = Array.isArray(existing.schedule) && existing.schedule.length > 0;
    const needsSchedule = countChanged || courtsChanged || regenerateRequested;
    if (needsSchedule && (hasSchedule || !isRegistration)) {
      if (players.length === 0) return badRequest("There are no players to schedule yet");
      const schedule = generateSchedule(players, courtsCount, pointsPerMatch);
      if (!schedule.ok) return schedule;
      update.schedule = schedule.value;
      update.players = players;
      update.playersCount = players.length;
    } else if (regenerateRequested) {
      return badRequest("There is no schedule to regenerate yet");
    } else if (rename) {
      update.players = players;
      update.schedule = renameInSchedule(existing.schedule ?? [], rename);
    }

    if (courtsChanged) update.courtsCount = courtsCount;
    if (pointsChanged) update.pointsPerMatch = pointsPerMatch;
    update.finalScores = [];
    update.results = null;
  } else if (rename) {
    update.players = players;
    update.schedule = renameInSchedule(existing.schedule ?? [], rename);
  }

  return { ok: true, value: update };
}
