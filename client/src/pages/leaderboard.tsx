import { useParams, Link } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Calendar, MapPin, Trophy, Medal, Award, Crown, ArrowLeft, Download } from "lucide-react";
import { generateTournamentPDF } from "@/lib/pdf-generator";
import { Footer } from "@/components/footer";
import { useAuth as useClerkAuth } from "@/lib/auth";
import { fetchTournamentView, isTournamentAccessError } from "@/lib/tournament-access";
import { TournamentAccessGate } from "@/components/tournament-access-gate";
import type { PlayerStats } from "@shared/schema";
import type { FinalStanding } from "@shared/final-results";
import { RANKING_RULE, assignRanks, cutTieNotice, finalsGroups, ordinal, type Ranked } from "@shared/ranking";

/** A stored result row. Results saved before draws were tracked lack the record fields. */
type StoredResult = PlayerStats & Partial<Pick<FinalStanding, "rank" | "matchesDrawn" | "matchesLost">>;
type Standing = Ranked<StoredResult & { matchesDrawn: number; matchesLost: number }>;

/**
 * Fills in draws and losses for old stored results. Draws are counted from the
 * scored schedule when it is available (old rows counted a draw as neither a
 * win nor anything else); without it, every non-win is shown as a loss.
 */
function withRecord(results: readonly StoredResult[], rounds: readonly any[] | undefined): Array<StoredResult & { matchesDrawn: number; matchesLost: number }> {
  const drawsFromRounds = new Map<string, number>();
  for (const round of rounds ?? []) {
    for (const match of round?.matches ?? []) {
      const score = match?.score;
      if (!score || score.team1Score !== score.team2Score) continue;
      for (const player of [...(match.team1 ?? []), ...(match.team2 ?? [])]) {
        drawsFromRounds.set(player, (drawsFromRounds.get(player) ?? 0) + 1);
      }
    }
  }
  return results.map((row) => {
    const matchesDrawn = row.matchesDrawn ?? drawsFromRounds.get(row.player) ?? 0;
    const matchesLost = row.matchesLost ?? Math.max(0, row.matchesPlayed - row.matchesWon - matchesDrawn);
    return { ...row, matchesDrawn, matchesLost };
  });
}

interface LeaderboardData {
  tournamentId: number;
  tournamentName: string;
  tournamentDate: string;
  tournamentTime?: string;
  tournamentLocation: string;
  courtsCount: number;
  pointsPerMatch: number;
  results: StoredResult[];
  finalScores: any[];
  /** Schedule with each match's saved score attached. */
  rounds?: any[];
  completedAt: string;
  status: string;
}

export default function Leaderboard() {
  const { leaderboardId } = useParams();

  const { isLoaded: authLoaded } = useClerkAuth();

  const { data: leaderboardData, isLoading, error } = useQuery<LeaderboardData>({
    queryKey: ['/api/leaderboard', leaderboardId],
    queryFn: () => fetchTournamentView<LeaderboardData>(`/api/leaderboard/${leaderboardId}`),
    enabled: !!leaderboardId && authLoaded,
  });

  const handleDownloadPDF = () => {
    if (!leaderboardData) return;
    
    const pdf = generateTournamentPDF({
      tournamentName: leaderboardData.tournamentName,
      tournamentDate: leaderboardData.tournamentDate,
      tournamentTime: leaderboardData.tournamentTime,
      tournamentLocation: leaderboardData.tournamentLocation,
      playersCount: leaderboardData.results.length,
      courtsCount: leaderboardData.courtsCount,
      pointsPerMatch: leaderboardData.pointsPerMatch,
      rounds: leaderboardData.rounds ?? [],
    });

    pdf.save(`${leaderboardData.tournamentName.replace(/\s+/g, '_')}_final_results.pdf`);
  };

  if (isLoading || !authLoaded) {
    return (
      <div className="min-h-screen bg-white flex items-center justify-center">
        <div className="text-center">
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-black mx-auto mb-4"></div>
          <p className="text-gray-600">Loading leaderboard...</p>
        </div>
      </div>
    );
  }

  if (isTournamentAccessError(error)) {
    return <TournamentAccessGate error={error} />;
  }

  if (error || !leaderboardData) {
    return (
      <div className="min-h-screen bg-white flex items-center justify-center">
        <div className="text-center">
          <h1 className="text-2xl font-bold text-gray-900 mb-4">Leaderboard Not Found</h1>
          <p className="text-gray-600 mb-6">This leaderboard may have been removed or doesn't exist.</p>
          <Link href="/">
            <Button>Return Home</Button>
          </Link>
        </div>
      </div>
    );
  }

  const ranked: Standing[] = assignRanks(withRecord(leaderboardData.results ?? [], leaderboardData.rounds));
  const { championship, consolation, rest, cutTies } = finalsGroups(ranked);
  const lastRank = ranked.length > 0 ? ranked[ranked.length - 1].rank : 0;
  const restLabel = rest.length > 0
    ? (rest[0].rank === lastRank ? `Ranked ${ordinal(rest[0].rank)}` : `Ranked ${ordinal(rest[0].rank)}–${ordinal(lastRank)}`)
    : "";

  const getRankIcon = (rank: number) => {
    switch (rank) {
      case 1: return <Crown className="h-5 w-5 text-yellow-500" />;
      case 2: return <Trophy className="h-5 w-5 text-gray-400" />;
      case 3: return <Medal className="h-5 w-5 text-amber-600" />;
      case 4: return <Award className="h-5 w-5 text-blue-500" />;
      default: return <span className="text-muted-foreground font-bold">#{rank}</span>;
    }
  };

  const PlayerCard = ({ player, isTop }: { player: Standing; isTop: boolean | null }) => (
    <Card className={
      isTop === true
        ? 'border-green-200 bg-green-50/50'
        : isTop === false
          ? 'border-orange-200 bg-orange-50/50'
          : ''
    }>
      <CardContent className="p-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            {getRankIcon(player.rank)}
            <div>
              <div className="font-semibold text-lg">{player.player}</div>
              <div className="text-sm text-muted-foreground">
                {player.matchesPlayed} matches • {player.matchesWon}W-{player.matchesDrawn}D-{player.matchesLost}L
              </div>
              <div className="text-xs text-muted-foreground">
                {player.winPercentage.toFixed(1)}% win rate
              </div>
            </div>
          </div>
          <div className="text-right">
            <div className="text-2xl font-bold text-primary">{player.totalPoints}</div>
            <div className="text-xs text-muted-foreground">total points</div>
          </div>
        </div>
      </CardContent>
    </Card>
  );

  return (
    <div className="min-h-screen bg-white">
      <div className="max-w-4xl mx-auto p-6">
        {/* Header */}
        <div className="text-center mb-8">
          <div className="flex flex-wrap items-center justify-center gap-3 mb-4">
            <Trophy className="h-8 w-8 text-yellow-500" />
            <h1 className="text-3xl font-bold text-gray-900">{leaderboardData.tournamentName}</h1>
            <Badge variant="default" className="bg-green-600">Final Results</Badge>
          </div>
          <div className="flex flex-wrap justify-center gap-6 text-gray-600 mb-4">
            {leaderboardData.tournamentDate && (
              <div className="flex items-center gap-2">
                <Calendar className="h-4 w-4" />
                <span>
                  {new Date(leaderboardData.tournamentDate).toLocaleDateString('en-US', { 
                    weekday: 'long', 
                    year: 'numeric', 
                    month: 'long', 
                    day: 'numeric' 
                  })}
                  {leaderboardData.tournamentTime && ` at ${leaderboardData.tournamentTime}`}
                </span>
              </div>
            )}
            {leaderboardData.tournamentLocation && (
              <div className="flex items-center gap-2">
                <MapPin className="h-4 w-4" />
                <span>{leaderboardData.tournamentLocation}</span>
              </div>
            )}
          </div>
          <p className="text-sm text-gray-500">
            Completed on {new Date(leaderboardData.completedAt).toLocaleDateString('en-US', {
              year: 'numeric',
              month: 'long',
              day: 'numeric',
              hour: '2-digit',
              minute: '2-digit'
            })}
          </p>
        </div>

        {/* Action Buttons */}
        <div className="flex flex-wrap justify-center gap-4 mb-8">
          <Link href="/">
            <Button variant="outline">
              <ArrowLeft className="h-4 w-4 mr-2" />
              Back to Home
            </Button>
          </Link>
          <Button onClick={handleDownloadPDF}>
            <Download className="h-4 w-4 mr-2" />
            Download Results PDF
          </Button>
        </div>

        {/* Final Groups */}
        <div className="space-y-8">
          {/* Championship Finals */}
          <div>
            <div className="flex flex-wrap items-center gap-2 mb-6">
              <Trophy className="h-6 w-6 text-green-600" />
              <h2 className="text-2xl font-semibold text-green-900">Championship Finals</h2>
              <Badge variant="default" className="bg-green-600">Top 4 Players</Badge>
            </div>
            {cutTies.length > 0 && (
              <Alert className="mb-4 border-amber-300 bg-amber-50 text-amber-900">
                <AlertDescription className="space-y-1">
                  {cutTies.map((tie) => (
                    <div key={tie.cut}>{cutTieNotice(tie)}</div>
                  ))}
                </AlertDescription>
              </Alert>
            )}
            <div className="space-y-3">
              {championship.map((player) => (
                <PlayerCard key={player.player} player={player} isTop={true} />
              ))}
            </div>
          </div>

          {/* Consolation Finals */}
          {consolation.length > 0 && (
            <div>
              <div className="flex flex-wrap items-center gap-2 mb-6">
                <Medal className="h-6 w-6 text-orange-600" />
                <h2 className="text-2xl font-semibold text-orange-900">Consolation Finals</h2>
                <Badge variant="secondary" className="bg-orange-100 text-orange-800">Ranked 5th–8th</Badge>
              </div>
              <div className="space-y-3">
                {consolation.map((player) => (
                  <PlayerCard key={player.player} player={player} isTop={false} />
                ))}
              </div>
            </div>
          )}

          {/* Everyone else, so no player disappears from the standings */}
          {rest.length > 0 && (
            <div>
              <div className="flex flex-wrap items-center gap-2 mb-6">
                <Award className="h-6 w-6 text-gray-500" />
                <h2 className="text-2xl font-semibold text-gray-900">Final Standings</h2>
                <Badge variant="outline">{restLabel}</Badge>
              </div>
              <div className="space-y-3">
                {rest.map((player) => (
                  <PlayerCard key={player.player} player={player} isTop={null} />
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Tournament Information */}
        <Card className="mt-8 bg-blue-50/50 border-blue-200">
          <CardHeader>
            <CardTitle className="text-blue-900">Tournament Information</CardTitle>
          </CardHeader>
          <CardContent className="text-sm text-blue-800 space-y-2">
            <div><strong>Format:</strong> American Format Padel Tournament</div>
            <div>
              <strong>Scoring:</strong> each match is played to {leaderboardData.pointsPerMatch} points, and every player
              keeps the points their team wins in each match.
            </div>
            <div><strong>Ranking:</strong> {RANKING_RULE}</div>
            <div><strong>Championship Finals:</strong> top 4 players (ranked 1st–4th)</div>
            {consolation.length > 0 && (
              <div><strong>Consolation Finals:</strong> players ranked 5th–8th</div>
            )}
          </CardContent>
        </Card>

        {/* Create Tournament CTA */}
        <div className="text-center mt-12 p-8 bg-gradient-to-r from-green-50 to-blue-50 rounded-xl border">
          <h3 className="text-xl font-semibold text-gray-900 mb-2">Want to organize your own tournament?</h3>
          <p className="text-gray-600 mb-4">Create and manage American Format padel tournaments with ease</p>
          <Link href="/">
            <Button className="bg-primary text-primary-foreground hover:bg-primary/90">
              Create New Tournament
            </Button>
          </Link>
        </div>
      </div>
      
      <Footer />
    </div>
  );
}