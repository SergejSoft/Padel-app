import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Trophy, Medal, Award, Crown, Radio, CheckCircle2 } from "lucide-react";
import { cn } from "@/lib/utils";
import type { FinalStanding } from "@shared/final-results";
import { FINALS_GROUP_SIZE, RANKING_RULE, assignRanks, cutTieNotice, finalsGroups } from "@shared/ranking";

interface FinalsLeaderboardProps {
  isOpen: boolean;
  onClose: () => void;
  /** Standings from calculateFinalResults: already ranked by the shared rule. */
  standings: readonly FinalStanding[];
  tournamentName: string;
  /** Games with a saved score; used to label the standings as live or final. */
  gamesScored?: number;
  /** Total games in the schedule. */
  totalGames?: number;
  onSaveResults?: () => void;
  canSaveResults?: boolean;
}

export function FinalsLeaderboard({
  isOpen,
  onClose,
  standings,
  tournamentName,
  gamesScored,
  totalGames,
  onSaveResults,
  canSaveResults = false,
}: FinalsLeaderboardProps) {
  // Re-ranking is a no-op for calculateFinalResults output, and keeps the view
  // correct for any caller that passes rows in another order.
  const ranked = assignRanks(standings);
  const knowsProgress = typeof gamesScored === "number" && typeof totalGames === "number" && totalGames > 0;
  const isFinal = !knowsProgress || gamesScored >= totalGames;
  const groups = finalsGroups(ranked);
  const hasConsolation = groups.consolation.length > 0;

  const getRankIcon = (rank: number) => {
    switch (rank) {
      case 1: return <Crown className="h-5 w-5 text-yellow-500" aria-label="1st" />;
      case 2: return <Trophy className="h-5 w-5 text-gray-400" aria-label="2nd" />;
      case 3: return <Medal className="h-5 w-5 text-amber-600" aria-label="3rd" />;
      case 4: return <Award className="h-5 w-5 text-blue-500" aria-label="4th" />;
      default: return <span className="w-5 text-center text-sm font-bold text-muted-foreground">{rank}</span>;
    }
  };

  const groupFor = (player: FinalStanding): "top" | "consolation" | "rest" => {
    if (!isFinal) return "rest";
    if (groups.championship.some((row) => row.player === player.player)) return "top";
    if (groups.consolation.some((row) => row.player === player.player)) return "consolation";
    return "rest";
  };

  return (
    <Dialog open={isOpen} onOpenChange={onClose}>
      <DialogContent className="sm:max-w-[600px] max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex flex-wrap items-center gap-2">
            <Trophy className="h-5 w-5" />
            {tournamentName}
            {knowsProgress && (
              isFinal ? (
                <Badge className="bg-green-600">
                  <CheckCircle2 className="mr-1 h-3 w-3" />
                  Final standings
                </Badge>
              ) : (
                <Badge variant="outline" className="border-amber-300 bg-amber-50 text-amber-800">
                  <Radio className="mr-1 h-3 w-3" />
                  Live · {gamesScored}/{totalGames} games scored
                </Badge>
              )
            )}
          </DialogTitle>
          <DialogDescription>
            {RANKING_RULE}
            {!isFinal && " Standings update as scores are saved. Players who have played fewer games so far may still catch up."}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <ol className="space-y-2" aria-label="Standings">
            {ranked.map((player) => {
              const group = groupFor(player);
              const average = player.matchesPlayed > 0 ? player.totalPoints / player.matchesPlayed : 0;
              return (
                <li key={player.player}>
                  <Card
                    className={cn(
                      group === "top" && "border-green-200 bg-green-50/50",
                      group === "consolation" && "border-orange-200 bg-orange-50/50",
                    )}
                  >
                    <CardContent className="p-3 sm:p-4">
                      <div className="flex items-center justify-between gap-3">
                        <div className="flex min-w-0 items-center gap-3">
                          <div className="flex w-5 shrink-0 justify-center">{getRankIcon(player.rank)}</div>
                          <div className="min-w-0">
                            <div className="truncate font-semibold">{player.player}</div>
                            <div className="text-sm text-muted-foreground">
                              {player.matchesPlayed} {player.matchesPlayed === 1 ? "game" : "games"} ·{" "}
                              {player.matchesWon}W-{player.matchesDrawn}D-{player.matchesLost}L · avg {average.toFixed(1)}
                            </div>
                          </div>
                        </div>
                        <div className="shrink-0 text-right">
                          <div className="text-2xl font-bold tabular-nums text-primary">{player.totalPoints}</div>
                          <div className="text-xs text-muted-foreground">points</div>
                        </div>
                      </div>
                    </CardContent>
                  </Card>
                </li>
              );
            })}
          </ol>

          {isFinal && ranked.length >= FINALS_GROUP_SIZE && (
            <Card className="bg-blue-50/50 border-blue-200">
              <CardContent className="space-y-1 p-4 text-sm text-blue-800">
                <div>
                  <strong className="text-green-800">Championship finals:</strong> top {FINALS_GROUP_SIZE} players
                  (highlighted green) play for 1st to 4th place.
                </div>
                {hasConsolation && (
                  <div>
                    <strong className="text-orange-800">Consolation finals:</strong> players ranked
                    {" "}{FINALS_GROUP_SIZE + 1}th to {FINALS_GROUP_SIZE * 2}th (highlighted orange) play for 5th to 8th place.
                  </div>
                )}
                {groups.cutTies.map((tie) => (
                  <div key={tie.cut} className="font-medium text-amber-800">
                    {cutTieNotice(tie)}
                  </div>
                ))}
              </CardContent>
            </Card>
          )}

          {canSaveResults && onSaveResults && (
            <div className="flex flex-col items-center gap-4 pt-2">
              <Button
                onClick={onSaveResults}
                className="bg-green-600 hover:bg-green-700 text-white px-8 py-2"
              >
                <Trophy className="h-4 w-4 mr-2" />
                Save Tournament Results & Mark Complete
              </Button>
              <p className="text-sm text-muted-foreground text-center">
                This will mark the tournament as completed and create a permanent leaderboard link
              </p>
            </div>
          )}

          <div className="flex justify-center border-t pt-4">
            <Button variant="outline" onClick={onClose} className="px-6">
              Back to Tournament
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
