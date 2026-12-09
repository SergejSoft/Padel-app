import {
  tournaments,
  users,
  type Tournament,
  type InsertTournament,
  type User,
  type UpsertUser,
  type RegisteredParticipant,
  type RegistrationInfo,
  type UpcomingTournament,
  type JoinedTournamentSummary,
} from "../shared/schema.js";
import { db } from "./db.js";
import { and, asc, desc, eq, gt, gte, isNotNull, isNull, or, sql } from "drizzle-orm";
import { TOURNAMENT_CONFIG, type RegistrationStatus } from "../shared/tournament-config.js";
import { generateAmericanFormatTournament } from "../shared/american-format-generator.js";
import type { AmericanFormatConfig } from "../shared/tournament-types.js";
import { buildDuplicateTournament, type DuplicateTournamentOptions } from "../shared/tournament-duplicate.js";
import { nanoid } from "nanoid";
import { buildParticipantRegistrationPredicate } from "./participant-query.js";
import { playerNameKey } from "../shared/tournament-input.js";

/** Optimistic-concurrency guard: the write only applies while the row still matches. */
export interface TournamentWriteGuard {
  status?: string;
  finalScores?: unknown[] | null;
}

export type StatusTarget = "active" | "cancelled" | "archived";

export type StatusChangeResult =
  | { ok: true; tournament: Tournament }
  | { ok: false; status: 404 | 409; error: string };

type StatusPlanInput = Pick<
  Tournament,
  "status" | "results" | "tournamentMode" | "schedule" | "registrationId" | "registeredParticipants" | "maxParticipants" | "playersCount"
>;

/**
 * Registration is open (or full) only for a registration-mode tournament
 * that has a link and no schedule yet; anything else is closed.
 */
export function recomputedRegistrationStatus(t: Omit<StatusPlanInput, "status" | "results">): RegistrationStatus {
  const hasSchedule = Array.isArray(t.schedule) && t.schedule.length > 0;
  if (t.tournamentMode !== TOURNAMENT_CONFIG.TOURNAMENT_MODE.SELF_REGISTRATION || hasSchedule || !t.registrationId) {
    return TOURNAMENT_CONFIG.REGISTRATION_STATUS.CLOSED;
  }
  const participantCount = t.registeredParticipants?.length ?? 0;
  const capacity = t.maxParticipants ?? t.playersCount;
  return participantCount >= capacity
    ? TOURNAMENT_CONFIG.REGISTRATION_STATUS.FULL
    : TOURNAMENT_CONFIG.REGISTRATION_STATUS.OPEN;
}

/**
 * Which column updates a status change needs, or why it is not allowed.
 * `null` updates mean "nothing to change" (already in the target state).
 */
export function planStatusChange(
  existing: StatusPlanInput,
  target: StatusTarget,
): { ok: true; updates: Partial<typeof tournaments.$inferInsert> | null } | { ok: false; error: string } {
  const { STATUS, REGISTRATION_STATUS } = TOURNAMENT_CONFIG;
  const from = existing.status;

  if (target === STATUS.ARCHIVED) {
    if (from === STATUS.ARCHIVED) return { ok: true, updates: null };
    return { ok: true, updates: { status: STATUS.ARCHIVED, registrationStatus: REGISTRATION_STATUS.CLOSED } };
  }

  if (target === STATUS.CANCELLED) {
    if (from === STATUS.CANCELLED) return { ok: true, updates: null };
    if (from !== STATUS.ACTIVE) {
      return { ok: false, error: `A ${from} tournament cannot be cancelled` };
    }
    return { ok: true, updates: { status: STATUS.CANCELLED, registrationStatus: REGISTRATION_STATUS.CLOSED } };
  }

  // target === active
  if (from === STATUS.ACTIVE) return { ok: true, updates: null };
  if (from === STATUS.COMPLETED) {
    // Reopen for corrections: results are withdrawn until it is completed
    // again. The leaderboard link is kept and reused on the next completion.
    return {
      ok: true,
      updates: {
        status: STATUS.ACTIVE,
        results: null,
        completedAt: null,
        registrationStatus: recomputedRegistrationStatus(existing),
      },
    };
  }
  if (from === STATUS.ARCHIVED && existing.results) {
    return { ok: true, updates: { status: STATUS.COMPLETED, registrationStatus: REGISTRATION_STATUS.CLOSED } };
  }
  // archived without results, cancelled, or legacy "past"
  return {
    ok: true,
    updates: { status: STATUS.ACTIVE, registrationStatus: recomputedRegistrationStatus(existing) },
  };
}

/** SQL that is true while final_scores still equals the given snapshot. */
function finalScoresEqual(snapshot: unknown[] | null | undefined) {
  return sql`COALESCE(${tournaments.finalScores}, '[]'::json)::jsonb = ${JSON.stringify(snapshot ?? [])}::jsonb`;
}

/** final_scores without the entry for one game, as jsonb. */
function finalScoresWithout(gameNumber: number) {
  return sql`COALESCE((
    SELECT jsonb_agg(e)
    FROM jsonb_array_elements(COALESCE(${tournaments.finalScores}, '[]'::json)::jsonb) AS e
    WHERE e->>'gameNumber' IS DISTINCT FROM ${String(gameNumber)}
  ), '[]'::jsonb)`;
}

export interface IStorage {
  // User profile and role operations
  getUser(id: string): Promise<User | undefined>;
  getUserByEmail(email: string): Promise<User | undefined>;
  migrateUserId(oldId: string, newId: string, profile: { firstName: string | null; lastName: string | null; profileImageUrl: string | null }): Promise<User>;
  upsertUser(user: UpsertUser): Promise<User>;
  setUserRole(id: string, role: "player" | "organizer" | "admin"): Promise<User | undefined>;
  updateUserProfile(id: string, profile: { playtomicRating: number | null }): Promise<User | undefined>;
  
  // Tournament operations
  getTournament(id: number): Promise<Tournament | undefined>;
  getTournamentByShareId(shareId: string): Promise<Tournament | undefined>;
  getTournamentByUrlSlug(urlSlug: string): Promise<Tournament | undefined>;
  createTournament(tournament: InsertTournament): Promise<Tournament>;
  duplicateTournament(sourceId: number, options: DuplicateTournamentOptions): Promise<Tournament | undefined>;
  generateShareId(tournamentId: number): Promise<string>;
  generateUrlSlug(tournamentName: string): Promise<string>;
  getAllTournaments(): Promise<Tournament[]>;
  getUpcomingOpenTournaments(limit?: number): Promise<UpcomingTournament[]>;
  getTournamentsByOrganizer(organizerId: string): Promise<Tournament[]>;
  getTournamentsForManager(userId: string, email?: string | null): Promise<Tournament[]>;
  claimCoOrganizerByEmail(user: User): Promise<User>;
  updateTournament(id: number, tournament: Partial<InsertTournament>, expected?: TournamentWriteGuard): Promise<Tournament | undefined>;
  updateTournamentStatus(id: number, status: string): Promise<Tournament | undefined>;
  changeTournamentStatus(id: number, target: StatusTarget): Promise<StatusChangeResult>;
  updateTournamentScores(id: number, gameNumber: number, team1Score: number, team2Score: number, updatedBy: string): Promise<Tournament | undefined>;
  clearTournamentScore(id: number, gameNumber: number): Promise<Tournament | undefined>;
  clearAllTournamentScores(id: number): Promise<Tournament | undefined>;
  completeTournament(id: number, finalResults: any[], scoresSnapshot?: unknown[] | null): Promise<Tournament | undefined>;
  getTournamentByLeaderboardId(leaderboardId: string): Promise<Tournament | undefined>;
  generateLeaderboardId(tournamentId: number): Promise<string>;
  archiveTournament(id: number): Promise<Tournament | undefined>;
  deleteTournamentPermanently(id: number): Promise<void>;
  getTournamentOwnerId(id: number): Promise<string | null>;
  getTournamentManagerIds(id: number): Promise<string[]>;
  
  // Self-registration operations
  getTournamentByRegistrationId(registrationId: string): Promise<Tournament | undefined>;
  generateRegistrationId(tournamentId: number): Promise<string>;
  registerParticipant(registrationId: string, participant: Omit<RegisteredParticipant, 'id' | 'registeredAt' | 'status'>): Promise<RegisteredParticipant | null>;
  addParticipantAsOrganizer(tournamentId: number, participant: { name: string; email?: string; playtomicRating?: number | null }): Promise<RegisteredParticipant>;
  removeParticipant(tournamentId: number, participantId: string): Promise<boolean>;
  updateParticipant(tournamentId: number, participantId: string, updates: Partial<RegisteredParticipant>): Promise<RegisteredParticipant | null>;
  getRegistrationInfo(registrationId: string): Promise<RegistrationInfo | null>;
  getTournamentsByParticipant(userId: string, email?: string | null): Promise<JoinedTournamentSummary[]>;
  updateRegistrationStatus(tournamentId: number, status: RegistrationStatus): Promise<Tournament | undefined>;
  convertRegistrationToTournament(tournamentId: number): Promise<Tournament | undefined>;
}

export class DatabaseStorage implements IStorage {
  async getTournament(id: number): Promise<Tournament | undefined> {
    const [tournament] = await db.select().from(tournaments).where(eq(tournaments.id, id));
    return tournament || undefined;
  }

  async getTournamentByShareId(shareId: string): Promise<Tournament | undefined> {
    const [tournament] = await db.select().from(tournaments).where(eq(tournaments.shareId, shareId));
    return tournament || undefined;
  }

  async getTournamentByUrlSlug(urlSlug: string): Promise<Tournament | undefined> {
    const [tournament] = await db.select().from(tournaments).where(eq(tournaments.urlSlug, urlSlug));
    return tournament || undefined;
  }

  async createTournament(insertTournament: InsertTournament): Promise<Tournament> {
    // Generate shareId and urlSlug immediately during creation to avoid duplicates
    const shareId = Math.random().toString(36).substring(2, 15) + Math.random().toString(36).substring(2, 15);
    const urlSlug = await this.generateUrlSlug(insertTournament.name);
    const [tournament] = await db
      .insert(tournaments)
      .values({
        ...insertTournament,
        players: insertTournament.players as any,
        schedule: insertTournament.schedule as any,
        shareId,
        urlSlug
      } as typeof tournaments.$inferInsert)
      .returning();
    return tournament;
  }

  /** Inserts a new tournament built from the source; the source row is only read. */
  async duplicateTournament(sourceId: number, options: DuplicateTournamentOptions): Promise<Tournament | undefined> {
    const source = await this.getTournament(sourceId);
    if (!source) return undefined;
    return this.createTournament(buildDuplicateTournament(source, options));
  }

  async generateShareId(tournamentId: number): Promise<string> {
    const shareId = Math.random().toString(36).substring(2, 15) + Math.random().toString(36).substring(2, 15);
    await db.update(tournaments).set({ shareId }).where(eq(tournaments.id, tournamentId));
    return shareId;
  }

  async generateUrlSlug(tournamentName: string): Promise<string> {
    // Create a URL-friendly slug from tournament name
    let baseSlug = tournamentName
      .toLowerCase()
      .replace(/[^a-z0-9\s-]/g, '') // Remove special characters
      .replace(/\s+/g, '-') // Replace spaces with hyphens
      .replace(/-+/g, '-') // Replace multiple hyphens with single
      .trim();

    // If slug is empty, use a default
    if (!baseSlug) {
      baseSlug = 'tournament';
    }

    // Check if slug exists and make it unique
    let counter = 1;
    let finalSlug = baseSlug;
    
    while (true) {
      const existing = await db.select().from(tournaments).where(eq(tournaments.urlSlug, finalSlug));
      if (existing.length === 0) {
        break;
      }
      finalSlug = `${baseSlug}${counter}`;
      counter++;
    }

    return finalSlug;
  }

  /**
   * Legacy wrapper kept for callers that only know the target status.
   * Returns undefined when the tournament is missing or the change is refused.
   */
  async updateTournamentStatus(id: number, status: string): Promise<Tournament | undefined> {
    const result = await this.changeTournamentStatus(id, status as StatusTarget);
    return result.ok ? result.tournament : undefined;
  }

  /**
   * Applies a lifecycle transition (see planStatusChange). The write only
   * lands if the status has not changed since it was read.
   */
  async changeTournamentStatus(id: number, target: StatusTarget): Promise<StatusChangeResult> {
    const existing = await this.getTournament(id);
    if (!existing) return { ok: false, status: 404, error: "Tournament not found" };

    const plan = planStatusChange(existing, target);
    if (!plan.ok) return { ok: false, status: 409, error: plan.error };
    if (!plan.updates) return { ok: true, tournament: existing };

    const [tournament] = await db
      .update(tournaments)
      .set(plan.updates)
      .where(and(eq(tournaments.id, id), eq(tournaments.status, existing.status)))
      .returning();
    if (!tournament) return { ok: false, status: 409, error: "The tournament changed meanwhile, try again" };
    return { ok: true, tournament };
  }

  async getAllTournaments(): Promise<Tournament[]> {
    return await db
      .select()
      .from(tournaments)
      .orderBy(desc(tournaments.createdAt));
  }

  async getUpcomingOpenTournaments(limit = 6): Promise<UpcomingTournament[]> {
    const today = new Date().toISOString().slice(0, 10);
    const upcoming = await db
      .select({
        id: tournaments.id,
        name: tournaments.name,
        date: tournaments.date,
        time: tournaments.time,
        location: tournaments.location,
        price: tournaments.price,
        currency: tournaments.currency,
        playersCount: tournaments.playersCount,
        maxParticipants: tournaments.maxParticipants,
        registeredParticipants: tournaments.registeredParticipants,
        pointsPerMatch: tournaments.pointsPerMatch,
        registrationId: tournaments.registrationId,
      })
      .from(tournaments)
      .where(and(
        eq(tournaments.status, TOURNAMENT_CONFIG.STATUS.ACTIVE),
        eq(tournaments.tournamentMode, TOURNAMENT_CONFIG.TOURNAMENT_MODE.SELF_REGISTRATION),
        eq(tournaments.registrationStatus, TOURNAMENT_CONFIG.REGISTRATION_STATUS.OPEN),
        isNotNull(tournaments.registrationId),
        isNotNull(tournaments.date),
        gte(tournaments.date, today),
        or(
          isNull(tournaments.registrationDeadline),
          gt(tournaments.registrationDeadline, new Date()),
        ),
      ))
      .orderBy(asc(tournaments.date), asc(tournaments.time))
      .limit(limit);

    return upcoming.map((tournament) => ({
      id: tournament.id,
      name: tournament.name,
      date: tournament.date!,
      time: tournament.time ?? "",
      location: tournament.location ?? "",
      price: tournament.price ?? undefined,
      currency: tournament.currency ?? undefined,
      currentParticipants: tournament.registeredParticipants?.length ?? 0,
      maxParticipants: tournament.maxParticipants ?? tournament.playersCount,
      pointsPerMatch: tournament.pointsPerMatch,
      registrationId: tournament.registrationId!,
    }));
  }

  // User profile and role operations
  async getUser(id: string): Promise<User | undefined> {
    try {
      console.log(`Storage: Looking for user with id: "${id}"`);
      const [user] = await db.select().from(users).where(eq(users.id, id));
      console.log(`Storage: User found:`, user ? `${user.id} (${user.role})` : 'not found');
      return user;
    } catch (error) {
      console.error('Storage error in getUser:', error);
      throw error;
    }
  }

  async getUserByEmail(email: string): Promise<User | undefined> {
    const [user] = await db
      .select()
      .from(users)
      .where(sql`lower(${users.email}) = lower(${email})`);
    return user || undefined;
  }

  /**
   * Re-keys an existing user to a new Clerk ID (same person, new auth
   * instance). tournaments.organizer_id references users.id without cascade,
   * so the new row must exist before references move and the old row can
   * only be deleted afterwards.
   */
  async migrateUserId(
    oldId: string,
    newId: string,
    profile: { firstName: string | null; lastName: string | null; profileImageUrl: string | null },
  ): Promise<User> {
    const oldUser = await this.getUser(oldId);
    if (!oldUser) throw new Error(`Cannot migrate unknown user ${oldId}`);

    // Free the unique email before inserting the new row
    await db
      .update(users)
      .set({ email: `migrated-${oldId}@retired.invalid` })
      .where(eq(users.id, oldId));

    const [newUser] = await db
      .insert(users)
      .values({
        id: newId,
        email: oldUser.email,
        firstName: profile.firstName ?? oldUser.firstName,
        lastName: profile.lastName ?? oldUser.lastName,
        profileImageUrl: profile.profileImageUrl ?? oldUser.profileImageUrl,
        playtomicRating: oldUser.playtomicRating,
        role: oldUser.role,
        createdAt: oldUser.createdAt,
        updatedAt: new Date(),
      })
      .returning();

    await db
      .update(tournaments)
      .set({ organizerId: newId })
      .where(eq(tournaments.organizerId, oldId));

    await db
      .update(tournaments)
      .set({ coOrganizerId: newId })
      .where(eq(tournaments.coOrganizerId, oldId));

    await db.execute(sql`
      UPDATE ${tournaments}
      SET registered_participants = (
        SELECT json_agg(
          CASE
            WHEN participant->>'userId' = ${oldId}
            THEN (participant::jsonb || jsonb_build_object('userId', ${newId}::text))::json
            ELSE participant
          END
        )
        FROM json_array_elements(${tournaments.registeredParticipants}) AS participant
      )
      WHERE EXISTS (
        SELECT 1
        FROM json_array_elements(COALESCE(${tournaments.registeredParticipants}, '[]'::json)) AS participant
        WHERE participant->>'userId' = ${oldId}
      )
    `);

    await db.delete(users).where(eq(users.id, oldId));

    return newUser;
  }

  async upsertUser(userData: UpsertUser): Promise<User> {
    const [user] = await db
      .insert(users)
      .values(userData)
      .onConflictDoUpdate({
        target: users.id,
        set: {
          ...userData,
          updatedAt: new Date(),
        },
      })
      .returning();
    return user;
  }

  async setUserRole(id: string, role: "player" | "organizer" | "admin"): Promise<User | undefined> {
    const [user] = await db
      .update(users)
      .set({ role, updatedAt: new Date() })
      .where(eq(users.id, id))
      .returning();
    return user || undefined;
  }

  async updateUserProfile(id: string, profile: { playtomicRating: number | null }): Promise<User | undefined> {
    const [user] = await db
      .update(users)
      .set({ ...profile, updatedAt: new Date() })
      .where(eq(users.id, id))
      .returning();
    return user || undefined;
  }

  async getTournamentsByOrganizer(organizerId: string): Promise<Tournament[]> {
    try {
      console.log(`Storage: Looking for tournaments with organizer_id: "${organizerId}"`);
      
      const result = await db
        .select()
        .from(tournaments)
        .where(eq(tournaments.organizerId, organizerId))
        .orderBy(desc(tournaments.createdAt));
      
      console.log(`Storage: Found ${result.length} tournaments for organizer "${organizerId}"`);
      return result;
    } catch (error) {
      console.error('Storage error in getTournamentsByOrganizer:', error);
      throw error;
    }
  }

  async getTournamentsForManager(userId: string, email?: string | null): Promise<Tournament[]> {
    const normalizedEmail = email?.trim().toLowerCase() || null;
    return db
      .select()
      .from(tournaments)
      .where(or(
        eq(tournaments.organizerId, userId),
        eq(tournaments.coOrganizerId, userId),
        normalizedEmail
          ? sql`lower(${tournaments.coOrganizerEmail}) = ${normalizedEmail}`
          : sql`false`,
      ))
      .orderBy(desc(tournaments.createdAt));
  }

  async claimCoOrganizerByEmail(user: User): Promise<User> {
    if (!user.email) return user;

    const claimed = await db
      .update(tournaments)
      .set({ coOrganizerId: user.id })
      .where(and(
        sql`lower(${tournaments.coOrganizerEmail}) = lower(${user.email})`,
        or(isNull(tournaments.coOrganizerId), eq(tournaments.coOrganizerId, user.id)),
      ))
      .returning({ id: tournaments.id });

    if (claimed.length === 0 || user.role === "organizer" || user.role === "admin") {
      return user;
    }

    return (await this.setUserRole(user.id, "organizer")) ?? user;
  }

  /**
   * Writes the given fields. The caller supplies the final schedule when
   * players change (see planTournamentEdit); names are never re-mapped here.
   * With `expected`, the write only applies while status and saved scores
   * still match, and returns undefined otherwise.
   */
  async updateTournament(
    id: number,
    tournamentData: Partial<InsertTournament>,
    expected?: TournamentWriteGuard,
  ): Promise<Tournament | undefined> {
    const updateData: any = {};
    if (tournamentData.name) updateData.name = tournamentData.name;
    if (tournamentData.date !== undefined) updateData.date = tournamentData.date || null;
    if (tournamentData.time !== undefined) updateData.time = tournamentData.time || null;
    if (tournamentData.location !== undefined) updateData.location = tournamentData.location || null;
    // An empty string clears the price (free tournament); undefined leaves it alone
    if (tournamentData.price !== undefined) {
      updateData.price = tournamentData.price === "" ? null : tournamentData.price;
    }
    if (tournamentData.currency) updateData.currency = tournamentData.currency;
    if (tournamentData.playersCount !== undefined) updateData.playersCount = tournamentData.playersCount;
    if (tournamentData.courtsCount !== undefined) updateData.courtsCount = tournamentData.courtsCount;
    if (tournamentData.pointsPerMatch !== undefined) updateData.pointsPerMatch = tournamentData.pointsPerMatch;
    if (tournamentData.players) updateData.players = tournamentData.players as any;
    if (tournamentData.schedule) updateData.schedule = tournamentData.schedule as any;
    if (tournamentData.finalScores !== undefined) updateData.finalScores = tournamentData.finalScores as any;
    if (tournamentData.results !== undefined) updateData.results = tournamentData.results as any;
    if (tournamentData.status) updateData.status = tournamentData.status;
    if (tournamentData.tournamentMode) updateData.tournamentMode = tournamentData.tournamentMode;
    if (tournamentData.maxParticipants !== undefined) updateData.maxParticipants = tournamentData.maxParticipants;
    if (tournamentData.registrationStatus) updateData.registrationStatus = tournamentData.registrationStatus;
    if (tournamentData.registrationDeadline !== undefined) updateData.registrationDeadline = tournamentData.registrationDeadline;

    // Check if there are any fields to update
    if (Object.keys(updateData).length === 0) {
      // If no fields to update, just return the existing tournament
      return await this.getTournament(id);
    }

    const conditions = [eq(tournaments.id, id)];
    if (expected?.status !== undefined) conditions.push(eq(tournaments.status, expected.status));
    if (expected?.finalScores !== undefined) conditions.push(finalScoresEqual(expected.finalScores));

    const [tournament] = await db
      .update(tournaments)
      .set(updateData)
      .where(and(...conditions))
      .returning();
    return tournament;
  }

  async archiveTournament(id: number): Promise<Tournament | undefined> {
    return this.updateTournamentStatus(id, TOURNAMENT_CONFIG.STATUS.ARCHIVED);
  }

  async deleteTournamentPermanently(id: number): Promise<void> {
    await db.delete(tournaments).where(eq(tournaments.id, id));
  }

  async getTournamentByLeaderboardId(leaderboardId: string): Promise<Tournament | undefined> {
    try {
      const [tournament] = await db.select().from(tournaments).where(eq(tournaments.leaderboardId, leaderboardId));
      return tournament || undefined;
    } catch (error) {
      console.error('Storage error in getTournamentByLeaderboardId:', error);
      throw error;
    }
  }

  async generateLeaderboardId(tournamentId: number): Promise<string> {
    try {
      const leaderboardId = Math.random().toString(36).substring(2, 15) + Math.random().toString(36).substring(2, 15);
      
      await db
        .update(tournaments)
        .set({ leaderboardId })
        .where(eq(tournaments.id, tournamentId));
        
      return leaderboardId;
    } catch (error) {
      console.error('Storage error in generateLeaderboardId:', error);
      throw error;
    }
  }

  async getTournamentOwnerId(id: number): Promise<string | null> {
    const [tournament] = await db
      .select({ organizerId: tournaments.organizerId })
      .from(tournaments)
      .where(eq(tournaments.id, id));
    return tournament?.organizerId || null;
  }

  async getTournamentManagerIds(id: number): Promise<string[]> {
    const [tournament] = await db
      .select({
        organizerId: tournaments.organizerId,
        coOrganizerId: tournaments.coOrganizerId,
      })
      .from(tournaments)
      .where(eq(tournaments.id, id));
    return [tournament?.organizerId, tournament?.coOrganizerId].filter(
      (managerId): managerId is string => !!managerId,
    );
  }

  /**
   * Saves one game's score in a single UPDATE, so parallel saves for
   * different games never overwrite each other. Only active tournaments
   * accept scores; returns undefined when no row was updated (missing or not
   * active), and the caller re-reads to tell which.
   */
  async updateTournamentScores(id: number, gameNumber: number, team1Score: number, team2Score: number, updatedBy: string): Promise<Tournament | undefined> {
    const scoreEntry = {
      gameNumber,
      team1Score,
      team2Score,
      updatedAt: new Date().toISOString(),
      updatedBy,
    };

    const [updatedTournament] = await db
      .update(tournaments)
      .set({
        finalScores: sql`(${finalScoresWithout(gameNumber)} || ${JSON.stringify([scoreEntry])}::jsonb)::json`,
      })
      .where(and(eq(tournaments.id, id), eq(tournaments.status, TOURNAMENT_CONFIG.STATUS.ACTIVE)))
      .returning();

    return updatedTournament || undefined;
  }

  /** Removes one game's score so it can be entered again (active tournaments only). */
  async clearTournamentScore(id: number, gameNumber: number): Promise<Tournament | undefined> {
    const [updatedTournament] = await db
      .update(tournaments)
      .set({ finalScores: sql`(${finalScoresWithout(gameNumber)})::json`, results: null })
      .where(and(eq(tournaments.id, id), eq(tournaments.status, TOURNAMENT_CONFIG.STATUS.ACTIVE)))
      .returning();

    return updatedTournament || undefined;
  }

  /** Removes every saved score (active tournaments only). */
  async clearAllTournamentScores(id: number): Promise<Tournament | undefined> {
    const [updatedTournament] = await db
      .update(tournaments)
      .set({ finalScores: [], results: null })
      .where(and(eq(tournaments.id, id), eq(tournaments.status, TOURNAMENT_CONFIG.STATUS.ACTIVE)))
      .returning();

    return updatedTournament || undefined;
  }

  /**
   * Marks an active tournament completed. Never touches the schedule or saved
   * scores. With a scores snapshot, it only completes if the saved scores are
   * still exactly the ones the results were computed from. Returns undefined
   * when no row was updated.
   */
  async completeTournament(id: number, finalResults: any[], scoresSnapshot?: unknown[] | null): Promise<Tournament | undefined> {
    const conditions = [eq(tournaments.id, id)];
    if (scoresSnapshot !== undefined) {
      conditions.push(eq(tournaments.status, TOURNAMENT_CONFIG.STATUS.ACTIVE));
      conditions.push(finalScoresEqual(scoresSnapshot));
    }

    const [updatedTournament] = await db
      .update(tournaments)
      .set({
        results: finalResults,
        status: TOURNAMENT_CONFIG.STATUS.COMPLETED,
        completedAt: new Date(),
        leaderboardId: sql`coalesce(${tournaments.leaderboardId}, ${nanoid(16)})`,
      })
      .where(and(...conditions))
      .returning();

    return updatedTournament || undefined;
  }

  // Self-registration implementations
  async getTournamentByRegistrationId(registrationId: string): Promise<Tournament | undefined> {
    const [tournament] = await db.select().from(tournaments).where(eq(tournaments.registrationId, registrationId));
    return tournament || undefined;
  }

  async generateRegistrationId(tournamentId: number): Promise<string> {
    const registrationId = nanoid(12); // Shorter, URL-friendly ID
    await db.update(tournaments).set({ registrationId }).where(eq(tournaments.id, tournamentId));
    return registrationId;
  }

  async registerParticipant(registrationId: string, participant: Omit<RegisteredParticipant, 'id' | 'registeredAt' | 'status'>): Promise<RegisteredParticipant | null> {
    const newParticipant: RegisteredParticipant = {
      id: nanoid(8),
      userId: participant.userId,
      name: participant.name,
      email: participant.email,
      playtomicRating: participant.playtomicRating,
      registeredAt: new Date().toISOString(),
      status: 'registered'
    };

    const serializedParticipant = JSON.stringify([newParticipant]);
    const result = await db.execute(sql`
      UPDATE ${tournaments}
      SET
        registered_participants = (
          COALESCE(${tournaments.registeredParticipants}, '[]'::json)::jsonb
          || ${serializedParticipant}::jsonb
        )::json,
        registration_status = CASE
          WHEN json_array_length(COALESCE(${tournaments.registeredParticipants}, '[]'::json)) + 1
            >= COALESCE(${tournaments.maxParticipants}, ${tournaments.playersCount})
          THEN ${TOURNAMENT_CONFIG.REGISTRATION_STATUS.FULL}
          ELSE ${TOURNAMENT_CONFIG.REGISTRATION_STATUS.OPEN}
        END
      WHERE ${tournaments.registrationId} = ${registrationId}
        AND ${tournaments.tournamentMode} = ${TOURNAMENT_CONFIG.TOURNAMENT_MODE.SELF_REGISTRATION}
        AND ${tournaments.status} = ${TOURNAMENT_CONFIG.STATUS.ACTIVE}
        AND ${tournaments.registrationStatus} = ${TOURNAMENT_CONFIG.REGISTRATION_STATUS.OPEN}
        AND (${tournaments.registrationDeadline} IS NULL OR ${tournaments.registrationDeadline} > NOW())
        AND json_array_length(COALESCE(${tournaments.registeredParticipants}, '[]'::json))
          < COALESCE(${tournaments.maxParticipants}, ${tournaments.playersCount})
        AND NOT EXISTS (
          SELECT 1
          FROM json_array_elements(COALESCE(${tournaments.registeredParticipants}, '[]'::json)) AS existing
          WHERE lower(regexp_replace(btrim(existing->>'name'), '[[:space:]]+', ' ', 'g')) = ${playerNameKey(participant.name)}
        )
      RETURNING ${tournaments.id}
    `);

    return result.rows.length > 0 ? newParticipant : null;
  }

  async addParticipantAsOrganizer(tournamentId: number, participant: { name: string; email?: string; playtomicRating?: number | null }): Promise<RegisteredParticipant> {
    const tournament = await this.getTournament(tournamentId);
    if (!tournament) {
      throw new Error("Tournament not found");
    }

    const currentParticipants = tournament.registeredParticipants || [];
    const maxParticipants = tournament.maxParticipants || tournament.playersCount;

    if (currentParticipants.length >= maxParticipants) {
      throw new Error("Tournament is full");
    }

    const nameKey = playerNameKey(participant.name);
    const nameTaken = currentParticipants.some(p => playerNameKey(p.name) === nameKey);
    if (nameTaken) {
      throw new Error("A player with this name is already registered");
    }

    const newParticipant: RegisteredParticipant = {
      id: nanoid(8),
      name: participant.name,
      email: participant.email,
      playtomicRating: participant.playtomicRating,
      registeredAt: new Date().toISOString(),
      status: 'registered'
    };

    const updatedParticipants = [...currentParticipants, newParticipant];
    const newStatus = updatedParticipants.length >= maxParticipants
      ? TOURNAMENT_CONFIG.REGISTRATION_STATUS.FULL
      : tournament.registrationStatus;

    await db.update(tournaments)
      .set({
        registeredParticipants: updatedParticipants as any,
        registrationStatus: newStatus
      })
      .where(eq(tournaments.id, tournamentId));

    return newParticipant;
  }

  async removeParticipant(tournamentId: number, participantId: string): Promise<boolean> {
    const tournament = await this.getTournament(tournamentId);
    if (!tournament) return false;

    const currentParticipants = tournament.registeredParticipants || [];
    const updatedParticipants = currentParticipants.filter(p => p.id !== participantId);
    
    if (updatedParticipants.length === currentParticipants.length) {
      return false; // Participant not found
    }

    // Update registration status (reopen if was full)
    const newStatus = tournament.registrationStatus === TOURNAMENT_CONFIG.REGISTRATION_STATUS.FULL
      ? TOURNAMENT_CONFIG.REGISTRATION_STATUS.OPEN
      : tournament.registrationStatus;

    await db.update(tournaments)
      .set({ 
        registeredParticipants: updatedParticipants as any,
        registrationStatus: newStatus
      })
      .where(eq(tournaments.id, tournamentId));

    return true;
  }

  async updateParticipant(tournamentId: number, participantId: string, updates: Partial<RegisteredParticipant>): Promise<RegisteredParticipant | null> {
    const tournament = await this.getTournament(tournamentId);
    if (!tournament) return null;

    const currentParticipants = tournament.registeredParticipants || [];
    const participantIndex = currentParticipants.findIndex(p => p.id === participantId);
    
    if (participantIndex === -1) return null;

    // Update participant
    const updatedParticipant = { ...currentParticipants[participantIndex], ...updates };
    const updatedParticipants = [...currentParticipants];
    updatedParticipants[participantIndex] = updatedParticipant;

    await db.update(tournaments)
      .set({ registeredParticipants: updatedParticipants as any })
      .where(eq(tournaments.id, tournamentId));

    return updatedParticipant;
  }

  async getRegistrationInfo(registrationId: string): Promise<RegistrationInfo | null> {
    const tournament = await this.getTournamentByRegistrationId(registrationId);
    if (!tournament) return null;

    const currentParticipants = tournament.registeredParticipants || [];
    const hasSchedule = Array.isArray(tournament.schedule) && tournament.schedule.length > 0;
    const publicId = tournament.urlSlug || tournament.shareId;

    return {
      schedulePath: hasSchedule && publicId ? `/shared/${publicId}` : undefined,
      tournamentId: tournament.id,
      tournamentName: tournament.name,
      date: tournament.date || '',
      time: tournament.time || '',
      location: tournament.location || '',
      price: tournament.price || undefined,
      currency: tournament.currency || undefined,
      currentParticipants: currentParticipants.length,
      maxParticipants: tournament.maxParticipants || tournament.playersCount,
      pointsPerMatch: tournament.pointsPerMatch,
      registrationStatus: tournament.registrationStatus as 'open' | 'closed' | 'full',
      deadline: tournament.registrationDeadline?.toISOString()
    };
  }

  async getTournamentsByParticipant(userId: string, email?: string | null): Promise<JoinedTournamentSummary[]> {
    return db
      .select({
        id: tournaments.id,
        name: tournaments.name,
        date: tournaments.date,
        time: tournaments.time,
        location: tournaments.location,
        status: tournaments.status,
        shareId: tournaments.shareId,
        urlSlug: tournaments.urlSlug,
        leaderboardId: tournaments.leaderboardId,
        registrationStatus: tournaments.registrationStatus,
      })
      .from(tournaments)
      .where(buildParticipantRegistrationPredicate(userId, email))
      .orderBy(desc(tournaments.createdAt));
  }

  async updateRegistrationStatus(tournamentId: number, status: RegistrationStatus): Promise<Tournament | undefined> {
    const [updated] = await db
      .update(tournaments)
      .set({ registrationStatus: status })
      .where(eq(tournaments.id, tournamentId))
      .returning();
    return updated || undefined;
  }

  async convertRegistrationToTournament(tournamentId: number): Promise<Tournament | undefined> {
    const tournament = await this.getTournament(tournamentId);
    if (!tournament) return undefined;

    // Converting twice would regenerate the schedule and orphan any scores
    // already recorded against the first one.
    if (tournament.status !== TOURNAMENT_CONFIG.STATUS.ACTIVE) {
      throw new Error(`A ${tournament.status} tournament cannot be converted. Reactivate it first.`);
    }
    const hasSchedule = Array.isArray(tournament.schedule) && tournament.schedule.length > 0;
    if (tournament.tournamentMode !== TOURNAMENT_CONFIG.TOURNAMENT_MODE.SELF_REGISTRATION || hasSchedule) {
      throw new Error('This tournament already has a schedule. Edit players in Manage if you need to regenerate it.');
    }

    // Convert registered participants to players array. The registration
    // list itself is left untouched so sign-up data is never lost.
    const participants = tournament.registeredParticipants || [];
    const playerNames = participants
      .filter(p => p.status === 'registered' || p.status === 'confirmed')
      .map(p => p.name);

    if (playerNames.length < TOURNAMENT_CONFIG.MIN_PLAYERS) {
      throw new Error(`At least ${TOURNAMENT_CONFIG.MIN_PLAYERS} registered players are required to generate a schedule.`);
    }

    // Generate the tournament schedule
    const config: AmericanFormatConfig = {
      players: playerNames,
      courts: tournament.courtsCount,
      pointsPerMatch: tournament.pointsPerMatch
    };

    const { rounds, validation } = generateAmericanFormatTournament(config);
    
    if (!validation.isValid) {
      throw new Error(`Failed to generate schedule: ${validation.errors.join(', ')}`);
    }

    // Close registration and update to traditional tournament mode with schedule
    const [updated] = await db
      .update(tournaments)
      .set({ 
        players: playerNames as any,
        playersCount: playerNames.length, // capacity may exceed actual sign-ups
        schedule: rounds as any,
        // Scores saved before a schedule existed cannot belong to these games
        finalScores: [],
        results: null,
        tournamentMode: TOURNAMENT_CONFIG.TOURNAMENT_MODE.FIXED_PLAYERS,
        registrationStatus: TOURNAMENT_CONFIG.REGISTRATION_STATUS.CLOSED
      })
      .where(eq(tournaments.id, tournamentId))
      .returning();
    
    return updated || undefined;
  }
}

export const storage = new DatabaseStorage();
