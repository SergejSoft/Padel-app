import { useParams, Link } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Calendar, MapPin, Users, Target, Clock, Ban, Download, Eye, Trophy, ChevronLeft, CheckCircle2, Archive } from "lucide-react";
import { generateTournamentPDF } from "@/lib/pdf-generator";
import { PDFPreviewModal } from "@/components/pdf-preview-modal";
import { ScoreSlider } from "@/components/score-slider";
import { RoundSection, deriveRoundStatuses, roundCardStyles } from "@/components/round-section";
import { useRoundFocus } from "@/hooks/use-round-focus";
import { FinalsLeaderboard } from "@/components/finals-leaderboard";
import { useCompleteTournament } from "@/hooks/use-complete-tournament";
import { Footer } from "@/components/footer";
import type { Round, Tournament } from "@shared/schema";
import { getSchedulePlayers, getSittingOutPlayers } from "@shared/schedule-utils";
import { isBeforeToday, parseCalendarDate, scoreProgress } from "@shared/tournament-lifecycle";
import { calculateFinalResults, type CompletableTournament } from "@shared/final-results";
import { useState, useEffect } from "react";
import { useAuth as useClerkAuth } from "@/lib/auth";
import { useAuth } from "@/hooks/useAuth";
import { getPublicAppUrl } from "@/lib/public-url";
import { fetchTournamentView, isTournamentAccessError } from "@/lib/tournament-access";
import { TournamentAccessGate } from "@/components/tournament-access-gate";
import { cn } from "@/lib/utils";

type PublicTournament = Tournament & { canEdit?: boolean };

export default function SharedTournament() {
  const { shareId } = useParams();
  const [showPDFPreview, setShowPDFPreview] = useState(false);
  const [gameScores, setGameScores] = useState<Record<number, { team1Score: number; team2Score: number }>>({});
  const [showLeaderboard, setShowLeaderboard] = useState(false);
  const { user, isLoading: userLoading } = useAuth();
  const { isLoaded: authLoaded } = useClerkAuth();
  const completeMutation = useCompleteTournament(() => setShowLeaderboard(false));

  // Wait for Clerk so the request carries the session token; otherwise a
  // signed-in player would be treated as anonymous and asked to sign in.
  const { data: tournament, isLoading, error } = useQuery<PublicTournament>({
    queryKey: ['/api/shared', shareId],
    queryFn: () => fetchTournamentView<PublicTournament>(`/api/shared/${shareId}`),
    enabled: !!shareId && authLoaded,
  });

  useEffect(() => {
    if (!tournament?.finalScores) return;
    const scores = Object.fromEntries(
      tournament.finalScores.map((score: any) => [
        score.gameNumber,
        { team1Score: score.team1Score, team2Score: score.team2Score },
      ]),
    );
    setGameScores(scores);
  }, [tournament?.finalScores]);

  // Check if tournament is in registration mode
  const isRegistrationMode = tournament?.tournamentMode === 'registration' && (!tournament.schedule || tournament.schedule.length === 0);

  // The stored schedule is the source of truth for every viewer.
  const schedule: Round[] = tournament && !isRegistrationMode && Array.isArray(tournament.schedule)
    ? tournament.schedule as Round[]
    : [];

  // Played rounds come from the scores; among the rest, the round scrolled into focus is current.
  // Hold the auto-scroll until scores are hydrated (effect above) and the user
  // record is in, since the cards grow into sliders once the organizer is known.
  const firstOpenRound = deriveRoundStatuses(schedule, gameScores, null).firstOpenRound;
  const { registerRound, focusedRound } = useRoundFocus({
    initialRound: firstOpenRound,
    ready: !userLoading && Object.keys(gameScores).length > 0,
  });
  const roundStatuses = deriveRoundStatuses(schedule, gameScores, focusedRound);

  if (isLoading || !authLoaded) {
    return (
      <div className="min-h-screen bg-white flex items-center justify-center">
        <div className="text-center">
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-black mx-auto mb-4"></div>
          <p className="text-gray-600">Loading tournament...</p>
        </div>
      </div>
    );
  }

  if (isTournamentAccessError(error)) {
    return <TournamentAccessGate error={error} />;
  }

  if (error || !tournament) {
    return (
      <div className="min-h-screen bg-white flex items-center justify-center">
        <div className="text-center">
          <h1 className="text-2xl font-bold text-gray-900 mb-4">Tournament Not Found</h1>
          <p className="text-gray-600 mb-6">The shared tournament link is invalid or has expired.</p>
          <Link href="/">
            <Button>Create New Tournament</Button>
          </Link>
        </div>
      </div>
    );
  }

  const getTournamentStatus = (tournament: Tournament) => {
    if (tournament.status === 'cancelled') return 'cancelled';
    if (tournament.status === 'archived') return 'archived';
    if (tournament.status === 'completed') return 'completed';
    if (isBeforeToday(tournament.date)) return 'past';
    return 'active';
  };

  const status = getTournamentStatus(tournament);

  // Full roster; older records may lack `players`, so derive it from the schedule.
  const roster: string[] = tournament.players?.length ? tournament.players : getSchedulePlayers(schedule);

  // Saved scores as the server stores them, kept in step with local slider saves.
  const savedScores = Object.entries(gameScores).map(([gameNumber, score]) => ({
    gameNumber: Number(gameNumber),
    team1Score: score.team1Score,
    team2Score: score.team2Score,
  }));
  const { scored: scoredGames, total: totalGames } = scoreProgress({ schedule, finalScores: savedScores });
  const gamesPerPlayer = tournament.playersCount > 0 ? Math.floor(totalGames * 4 / tournament.playersCount) : 0;
  const avgGameMinutes = 13; // Average game length

  // Organizers and admins manage the tournament; scores change only while it is active.
  const canManage = !!user && !!tournament.canEdit;
  const isScoringOpen = tournament.status === 'active';
  const canEditScores = () => canManage && isScoringOpen;
  const isFinished = tournament.status === 'completed' || tournament.status === 'archived';
  const leaderboardHref =
    isFinished && tournament.leaderboardId ? `/leaderboard/${tournament.leaderboardId}` : null;

  const handleScoreChange = (gameNumber: number, team1Score: number, team2Score: number) => {
    if (!canEditScores()) return; // Prevent score changes for non-organizers
    setGameScores(prev => ({
      ...prev,
      [gameNumber]: { team1Score, team2Score }
    }));
  };

  const handleScoreReset = (gameNumber: number) => {
    setGameScores(prev => {
      const { [gameNumber]: _removed, ...rest } = prev;
      return rest;
    });
  };

  const allGamesHaveScores = () => totalGames > 0 && scoredGames === totalGames;
  // Organizers and admins can check standings at any point while the tournament is running
  const canViewLeaderboard = canEditScores() && schedule.length > 0;

  const downloadSchedulePDF = () => {
    const pdf = generateTournamentPDF({
      tournamentName: tournament.name,
      tournamentDate: tournament.date ?? "",
      tournamentLocation: tournament.location ?? "",
      playersCount: tournament.playersCount,
      courtsCount: tournament.courtsCount,
      pointsPerMatch: tournament.pointsPerMatch,
      rounds: schedule,
      players: roster,
    });
    pdf.save(`${tournament.name.replace(/\s+/g, '_')}_schedule.pdf`);
  };

  return (
    <div className="min-h-screen bg-white">
      <div className="max-w-5xl mx-auto px-4 py-6 sm:px-6 md:px-8">
        {/* Way back for signed-in users; the Manage modal opens this page in a new tab */}
        {user && (
          <div className="mb-3 -ml-1.5">
            <Link
              href="/"
              className="inline-flex min-h-11 items-center gap-0.5 rounded-lg pr-3 pl-1 text-[17px] font-normal text-blue-600 transition-opacity active:opacity-50 hover:opacity-70"
            >
              <ChevronLeft className="h-6 w-6 stroke-[2.25]" />
              {user.role === "player" ? "My Padel" : "Dashboard"}
            </Link>
          </div>
        )}

        {/* Status Alert for Cancelled Tournaments */}
        {status === 'cancelled' && (
          <Alert className="mb-6 border-red-200 bg-red-50">
            <Ban className="h-4 w-4" />
            <AlertDescription>
              <strong>Tournament Cancelled:</strong> This tournament has been cancelled and is no longer active.
            </AlertDescription>
          </Alert>
        )}

        {/* Header */}
        <div className="text-center mb-8">
          <div className="flex items-center justify-center gap-3 mb-4">
            <h1 className="text-3xl font-bold tracking-tight text-gray-900">{tournament.name}</h1>
            {status === 'cancelled' && <Badge variant="destructive">Cancelled</Badge>}
            {status === 'completed' && (
              <Badge className="bg-green-600 text-white hover:bg-green-600" data-testid="badge-completed">Completed</Badge>
            )}
            {status === 'archived' && <Badge variant="secondary" data-testid="badge-archived">Archived</Badge>}
            {status === 'past' && <Badge variant="secondary">Past</Badge>}
            {status === 'active' && <Badge variant="default">Active</Badge>}
          </div>
          <div className="flex flex-wrap justify-center gap-6 text-gray-600">
            {tournament.date && (
              <div className="flex items-center gap-2">
                <Calendar className="h-4 w-4" />
                <span>
                  {parseCalendarDate(tournament.date).toLocaleDateString('en-US', { 
                    weekday: 'long', 
                    year: 'numeric', 
                    month: 'long', 
                    day: 'numeric' 
                  })}
                  {tournament.time && ` at ${tournament.time}`}
                </span>
              </div>
            )}
            {tournament.location && (
              <div className="flex items-center gap-2">
                <MapPin className="h-4 w-4" />
                <span>{tournament.location}</span>
              </div>
            )}
            <div className="flex items-center gap-2">
              <Users className="h-4 w-4" />
              <span>{tournament.playersCount} Players</span>
            </div>
            <div className="flex items-center gap-2">
              <Target className="h-4 w-4" />
              <span>{tournament.courtsCount} {tournament.courtsCount === 1 ? 'Court' : 'Courts'}</span>
            </div>
            <div className="flex items-center gap-2">
              <Clock className="h-4 w-4" />
              <span>~{avgGameMinutes} min/game</span>
            </div>
            <div className="flex items-center gap-2">
              <Trophy className="h-4 w-4" />
              <span>{tournament.pointsPerMatch} points per match</span>
            </div>
          </div>
        </div>

        {/* Tournament Stats */}
        {isRegistrationMode ? (
          <div className="grid grid-cols-3 gap-2 mb-6 sm:gap-4 sm:mb-8">
            <Card>
              <CardContent className="p-3 sm:p-4">
                <div className="text-center">
                  <div className="text-xl sm:text-2xl font-bold text-gray-900">{tournament.registeredParticipants?.length || 0}</div>
                  <div className="text-xs sm:text-sm text-gray-600">Registered</div>
                </div>
              </CardContent>
            </Card>
            
            <Card>
              <CardContent className="p-3 sm:p-4">
                <div className="text-center">
                  <div className="text-xl sm:text-2xl font-bold text-gray-900">{tournament.playersCount}</div>
                  <div className="text-xs sm:text-sm text-gray-600">Max Players</div>
                </div>
              </CardContent>
            </Card>
            
            <Card>
              <CardContent className="p-3 sm:p-4">
                <div className="text-center">
                  <div className="text-xl sm:text-2xl font-bold text-gray-900">
                    {tournament.registrationStatus === 'open' ? 'Open' : 
                     tournament.registrationStatus === 'full' ? 'Full' : 'Closed'}
                  </div>
                  <div className="text-xs sm:text-sm text-gray-600">Registration</div>
                </div>
              </CardContent>
            </Card>
          </div>
        ) : (
          <div className="grid grid-cols-3 gap-2 mb-6 sm:gap-4 sm:mb-8">
            <Card>
              <CardContent className="p-3 sm:p-4">
                <div className="text-center">
                  <div className="text-xl sm:text-2xl font-bold text-gray-900">{schedule.length}</div>
                  <div className="text-xs sm:text-sm text-gray-600">Rounds</div>
                </div>
              </CardContent>
            </Card>
            
            <Card>
              <CardContent className="p-3 sm:p-4">
                <div className="text-center">
                  <div className="text-xl sm:text-2xl font-bold text-gray-900">{totalGames}</div>
                  <div className="text-xs sm:text-sm text-gray-600">Total Games</div>
                </div>
              </CardContent>
            </Card>
            
            <Card>
              <CardContent className="p-3 sm:p-4">
                <div className="text-center">
                  <div className="text-xl sm:text-2xl font-bold text-gray-900">{gamesPerPlayer}</div>
                  <div className="text-xs sm:text-sm text-gray-600">Games per Player</div>
                </div>
              </CardContent>
            </Card>
          </div>
        )}

        {/* Leaderboard for organizers and admins: live during play, final once every game is scored */}
        {canViewLeaderboard && (
          <div className="text-center mb-6">
            <Button
              onClick={() => setShowLeaderboard(true)}
              variant={allGamesHaveScores() ? "default" : "outline"}
              className={cn(
                "px-6 sm:px-8 py-2 sm:py-3 text-base sm:text-lg font-semibold w-full sm:w-auto",
                allGamesHaveScores() && "bg-green-600 hover:bg-green-700 text-white",
              )}
            >
              <Trophy className="h-4 w-4 sm:h-5 sm:w-5 mr-2" />
              {allGamesHaveScores() ? "View final leaderboard" : `Live leaderboard · ${scoredGames}/${totalGames} scored`}
            </Button>
          </div>
        )}

        {/* Finished tournaments: scores are final, results live on the leaderboard page */}
        {isFinished && !isRegistrationMode && (
          <div className="mb-6 rounded-lg border border-green-200 bg-green-50 p-4 text-center" data-testid="completed-banner">
            <p className="text-sm text-green-900">
              {status === 'archived' ? (
                <Archive className="mr-2 inline h-4 w-4" />
              ) : (
                <CheckCircle2 className="mr-2 inline h-4 w-4" />
              )}
              {status === 'archived'
                ? "This tournament is archived. Scores are final."
                : "This tournament is complete. Scores are final."}
              {canManage && status === 'completed' && " To correct a score, reopen it from Manage on your dashboard."}
            </p>
            {leaderboardHref && (
              <Button asChild className="mt-3 w-full bg-green-600 text-white hover:bg-green-700 sm:w-auto">
                <Link href={leaderboardHref} data-testid="link-final-leaderboard">
                  <Trophy className="mr-2 h-4 w-4" />
                  View final leaderboard
                </Link>
              </Button>
            )}
          </div>
        )}

        {canManage && status === 'cancelled' && (
          <p className="mb-6 text-center text-sm text-gray-600">
            Scores can't be changed while the tournament is cancelled.
          </p>
        )}

        {/* Access Info Banner */}
        {!canManage && !isFinished && (
          <div className="text-center mb-6">
            <div className="bg-blue-50 border border-blue-200 rounded-lg p-4">
              <p className="text-blue-800 text-sm">
                <Eye className="h-4 w-4 inline mr-2" />
                You're viewing this tournament as a player. Only the organizer can update scores.
              </p>
            </div>
          </div>
        )}

        {/* Registration Mode - Show Registered Participants */}
        {isRegistrationMode ? (
          <Card>
            <CardHeader>
              <CardTitle className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <span>Registration Status</span>
                <Badge variant="outline" className="text-sm">
                  {tournament.registeredParticipants?.length || 0} / {tournament.playersCount} Registered
                </Badge>
              </CardTitle>
            </CardHeader>
            <CardContent>
              <div className="space-y-4">
                <Alert className="border-blue-200 bg-blue-50">
                  <AlertDescription>
                    <p className="text-blue-800">
                      This tournament is accepting registrations. Once {tournament.playersCount} players have registered, 
                      the organizer will generate the tournament schedule.
                    </p>
                  </AlertDescription>
                </Alert>
                
                {tournament.registrationId && (
                  <div className="text-center py-4">
                    <p className="text-sm text-gray-600 mb-2">Share this registration link:</p>
                    <code className="bg-gray-100 px-3 py-1 rounded text-sm">
                      {getPublicAppUrl()}/register/{tournament.registrationId}
                    </code>
                  </div>
                )}

                <div className="space-y-2">
                  <h4 className="font-medium">Registered Players:</h4>
                  {tournament.registeredParticipants && tournament.registeredParticipants.length > 0 ? (
                    <div className="space-y-2">
                      {tournament.registeredParticipants.map((participant: any, index: number) => (
                        <div key={participant.id} className="flex items-center justify-between p-3 bg-gray-50 rounded-lg">
                          <div className="flex items-center gap-3">
                            <div className="w-8 h-8 bg-purple-100 rounded-full flex items-center justify-center">
                              <span className="text-purple-600 font-medium text-sm">{index + 1}</span>
                            </div>
                            <div>
                              <div className="font-medium">{participant.name}</div>
                              {participant.playtomicRating != null && (
                                <div className="text-sm font-medium text-purple-700">
                                  Playtomic {participant.playtomicRating.toFixed(2)}
                                </div>
                              )}
                              <div className="text-sm text-gray-500">
                                Registered {new Date(participant.registeredAt).toLocaleDateString()}
                              </div>
                            </div>
                          </div>
                          <Badge variant="secondary" className="text-xs">
                            {participant.status}
                          </Badge>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-gray-500 text-center py-8">No players registered yet</p>
                  )}
                </div>
              </div>
            </CardContent>
          </Card>
        ) : (
          /* Schedule */
          <Card>
            <CardHeader>
              <CardTitle>Tournament Schedule</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="space-y-6">
                {schedule.map((round) => {
                const sittingOut = getSittingOutPlayers(round, roster);
                const scoredInRound = round.matches.filter(match => gameScores[match.gameNumber]).length;
                const roundStatus = roundStatuses.byRound.get(round.round) ?? "upcoming";
                const cardStyles = roundCardStyles(roundStatus);
                return (
                <RoundSection
                  key={round.round}
                  round={round}
                  status={roundStatus}
                  isFocused={focusedRound === round.round}
                  isDimmed={focusedRound !== null && focusedRound !== round.round}
                  scoredCount={scoredInRound}
                  sittingOut={sittingOut}
                  sectionRef={registerRound(round.round)}
                >
                    {round.matches.map((match, matchIndex) => (
                      <div key={matchIndex} className={cardStyles.card}>
                        <div className="mb-2 flex items-center gap-2">
                          <div className={`${cardStyles.courtChip} rounded-full px-2 sm:px-3 py-1 text-xs sm:text-sm font-medium flex-shrink-0`}>
                            Court {match.court}
                          </div>
                          <span className="text-xs text-gray-500">Game {match.gameNumber}</span>
                        </div>
                        {canEditScores() ? (
                          <ScoreSlider
                            team1={match.team1}
                            team2={match.team2}
                            score={gameScores[match.gameNumber] ?? null}
                            pointsPerMatch={tournament.pointsPerMatch}
                            gameNumber={match.gameNumber}
                            tournamentId={tournament.id}
                            emphasis={roundStatus === "current"}
                            muted={roundStatus === "played"}
                            onScoreChange={(team1Score, team2Score) =>
                              handleScoreChange(match.gameNumber, team1Score, team2Score)
                            }
                            onScoreReset={() => handleScoreReset(match.gameNumber)}
                          />
                        ) : (
                          <div className="flex items-center justify-between gap-3">
                            <div className="text-gray-900 flex-1 min-w-0">
                              <div className="flex flex-col gap-1 lg:block">
                                <span className="font-medium text-sm sm:text-base">{match.team1[0]} & {match.team1[1]}</span>
                                <span className="mx-0 lg:mx-2 text-gray-500 text-sm">vs</span>
                                <span className="font-medium text-sm sm:text-base">{match.team2[0]} & {match.team2[1]}</span>
                              </div>
                            </div>
                            <div className="bg-gray-100 rounded-lg px-3 py-2 text-sm text-gray-600 flex-shrink-0 tabular-nums">
                              {gameScores[match.gameNumber]
                                ? `${gameScores[match.gameNumber].team1Score} - ${gameScores[match.gameNumber].team2Score}`
                                : "–"}
                            </div>
                          </div>
                        )}
                      </div>
                    ))}
                </RoundSection>
                );
              })}
            </div>
          </CardContent>
        </Card>
        )}

        {/* Actions */}
        <div className="flex flex-col sm:flex-row gap-4 justify-center mt-8">
          {canViewLeaderboard && (
            <Button
              onClick={() => setShowLeaderboard(true)}
              variant={allGamesHaveScores() ? "default" : "outline"}
              className={cn("font-semibold", allGamesHaveScores() && "bg-green-600 hover:bg-green-700 text-white")}
            >
              <Trophy className="h-4 w-4 mr-2" />
              {allGamesHaveScores() ? "View final leaderboard" : "Live leaderboard"}
            </Button>
          )}
          {!isRegistrationMode && (
            <>
              <Button 
                onClick={() => setShowPDFPreview(true)}
                className="flex items-center gap-2"
              >
                <Eye className="h-4 w-4" />
                Preview Schedule
              </Button>
              <Button 
                onClick={downloadSchedulePDF}
                variant="outline"
                className="flex items-center gap-2"
              >
                <Download className="h-4 w-4" />
                Download PDF
              </Button>
            </>
          )}
          {/* <Link href="/">
            <Button variant="outline" size="lg">
              Create New Tournament
            </Button>
          </Link> */}
        </div>
      </div>
      
      <Footer />
      
      <PDFPreviewModal
        isOpen={showPDFPreview}
        onClose={() => setShowPDFPreview(false)}
        tournamentName={tournament.name}
        tournamentDate={tournament.date ?? ""}
        tournamentLocation={tournament.location ?? ""}
        playersCount={tournament.playersCount}
        courtsCount={tournament.courtsCount}
        pointsPerMatch={tournament.pointsPerMatch}
        rounds={schedule}
        players={roster}
        onDownload={downloadSchedulePDF}
      />

      <FinalsLeaderboard
        isOpen={showLeaderboard}
        onClose={() => setShowLeaderboard(false)}
        standings={calculateFinalResults({
          // Match has no index signature; the shapes are compatible at runtime.
          schedule: schedule as unknown as CompletableTournament["schedule"],
          finalScores: savedScores,
        })}
        tournamentName={tournament.name}
        gamesScored={scoredGames}
        totalGames={totalGames}
        canSaveResults={
          canEditScores() && allGamesHaveScores() && tournament.status === 'active' && !completeMutation.isPending
        }
        onSaveResults={() => completeMutation.mutate(tournament.id)}
      />
    </div>
  );
}