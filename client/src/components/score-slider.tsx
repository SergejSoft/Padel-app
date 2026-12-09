import { useEffect, useRef, useState } from "react";
import * as SliderPrimitive from "@radix-ui/react-slider";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check, Loader2, RotateCcw } from "lucide-react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, isApiError } from "@/lib/queryClient";
import { TOURNAMENT_CONFIG } from "@shared/tournament-config";
import { cn } from "@/lib/utils";

interface ScoreSliderProps {
  team1: readonly [string, string];
  team2: readonly [string, string];
  /** Saved score, or null when the game has not been scored yet. */
  score: { team1Score: number; team2Score: number } | null;
  pointsPerMatch?: number;
  gameNumber: number;
  tournamentId: number;
  onScoreChange: (team1Score: number, team2Score: number) => void;
  /** Called after a saved score was removed on the server. */
  onScoreReset: () => void;
  /** Larger names, digits and thumb, used for the round currently being played. */
  emphasis?: boolean;
  /** Receded greys for rounds that are already played and out of focus. */
  muted?: boolean;
}

type SaveState = "idle" | "dirty" | "saving" | "saved" | "error";

/**
 * Touch-first score entry for one match. A single thumb splits the match
 * points between the two teams: dragging right gives points to the right
 * team and takes them from the left, so the two scores always add up to
 * `pointsPerMatch`. Digits update while dragging; the score is saved when
 * the thumb is released (or shortly after tapping a digit).
 */
export function ScoreSlider({
  team1,
  team2,
  score,
  pointsPerMatch = TOURNAMENT_CONFIG.DEFAULT_POINTS_PER_MATCH,
  gameNumber,
  tournamentId,
  onScoreChange,
  onScoreReset,
  emphasis = false,
  muted = false,
}: ScoreSliderProps) {
  const half = Math.round(pointsPerMatch / 2);
  const [team2Score, setTeam2Score] = useState(score?.team2Score ?? half);
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const hasScore = score !== null || saveState === "dirty" || saveState === "saving" || saveState === "saved";
  const team1Score = pointsPerMatch - team2Score;
  // The value this slider last saved, so "Saved" is only shown while the
  // server still holds it.
  const lastSaved = useRef<{ team1Score: number; team2Score: number } | null>(null);

  // Follow the server value when it changes underneath us (another organizer,
  // a refetch), but never while the user is mid-edit.
  useEffect(() => {
    if (saveState === "dirty" || saveState === "saving") return;
    setTeam2Score(score?.team2Score ?? half);
    if (saveState === "saved") {
      const saved = lastSaved.current;
      const stillSaved =
        saved !== null &&
        score !== null &&
        score.team1Score === saved.team1Score &&
        score.team2Score === saved.team2Score;
      if (!stillSaved) {
        lastSaved.current = null;
        setSaveState("idle");
      }
    }
  }, [score?.team1Score, score?.team2Score, half, saveState]);

  const refreshTournament = () => {
    queryClient.invalidateQueries({ queryKey: ["/api/tournaments", tournamentId] });
    queryClient.invalidateQueries({ queryKey: ["/api/shared"] });
  };

  const saveMutation = useMutation({
    mutationFn: async (next: { team1Score: number; team2Score: number }) => {
      const response = await apiRequest("PUT", `/api/tournaments/${tournamentId}/scores`, {
        gameNumber,
        ...next,
      });
      return response.json();
    },
    onMutate: () => setSaveState("saving"),
    onSuccess: (_data, next) => {
      lastSaved.current = next;
      setSaveState("saved");
      onScoreChange(next.team1Score, next.team2Score);
      queryClient.invalidateQueries({ queryKey: ["/api/tournaments", tournamentId] });
      queryClient.invalidateQueries({ queryKey: ["/api/shared"] });
    },
    onError: (error: Error) => {
      setSaveState("error");
      setTeam2Score(score?.team2Score ?? half);
      // 409: the tournament is no longer open for scores (completed, cancelled,
      // archived). Refetch so the page switches to its read-only view.
      if (isApiError(error) && error.status === 409) refreshTournament();
      toast({
        title: "Score not saved",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  const resetMutation = useMutation({
    mutationFn: async () => {
      if (saveTimer.current) clearTimeout(saveTimer.current);
      const response = await apiRequest(
        "DELETE",
        `/api/tournaments/${tournamentId}/scores/${gameNumber}`,
      );
      return response.json();
    },
    onSuccess: () => {
      // Back to the unscored look; the parent drops the score so `hasScore` turns false.
      lastSaved.current = null;
      setSaveState("idle");
      setTeam2Score(half);
      onScoreReset();
      queryClient.invalidateQueries({ queryKey: ["/api/tournaments", tournamentId] });
      queryClient.invalidateQueries({ queryKey: ["/api/shared"] });
      toast({ title: "Score reset", description: `Game ${gameNumber} can be scored again.` });
    },
    onError: (error: Error) => {
      if (isApiError(error) && error.status === 409) refreshTournament();
      toast({
        title: "Score not reset",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  const scheduleSave = (nextTeam2: number, delayMs: number) => {
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      saveMutation.mutate({ team1Score: pointsPerMatch - nextTeam2, team2Score: nextTeam2 });
    }, delayMs);
  };

  useEffect(() => () => {
    if (saveTimer.current) clearTimeout(saveTimer.current);
  }, []);

  // Value being dragged that has not been committed yet. Radix only fires
  // onValueCommit when the thumb ends somewhere other than where it started,
  // so an unscored game dragged out and back to the 12–12 centre, or a
  // saved score dragged away and back, would otherwise never be saved.
  const uncommittedTeam2 = useRef<number | null>(null);

  const handleDrag = (values: number[]) => {
    uncommittedTeam2.current = values[0];
    setTeam2Score(values[0]);
    setSaveState("dirty");
  };

  const handleRelease = (values: number[]) => {
    uncommittedTeam2.current = null;
    scheduleSave(values[0], 0);
  };

  // Runs before Radix's own pointer-up handling; defer so that a regular
  // commit (value changed) wins and this only saves when Radix stayed silent.
  const handlePointerEnd = () => {
    setTimeout(() => {
      const pending = uncommittedTeam2.current;
      if (pending === null) return;
      uncommittedTeam2.current = null;
      scheduleSave(pending, 0);
    }, 0);
  };

  const nudge = (delta: number) => {
    const next = Math.min(pointsPerMatch, Math.max(0, team2Score + delta));
    if (next === team2Score) return;
    setTeam2Score(next);
    setSaveState("dirty");
    scheduleSave(next, 600);
  };

  const team1Leads = team1Score > team2Score;
  const team2Leads = team2Score > team1Score;

  // Diverging fill from the centre: the filled part shows who leads and by how much.
  const position = (team2Score / pointsPerMatch) * 100;
  const fillLeft = Math.min(50, position);
  const fillWidth = Math.abs(position - 50);

  const team1Label = `${team1[0]} & ${team1[1]}`;
  const team2Label = `${team2[0]} & ${team2[1]}`;

  return (
    <div className="space-y-2" data-testid={`score-slider-${gameNumber}`}>
      <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-end gap-2 sm:gap-3">
        <div className="min-w-0 text-left">
          <div className={cn("truncate font-medium", muted ? "text-gray-500" : "text-gray-900", emphasis ? "text-base sm:text-lg" : "text-sm sm:text-base")}>{team1[0]}</div>
          <div className={cn("truncate font-medium", muted ? "text-gray-500" : "text-gray-900", emphasis ? "text-base sm:text-lg" : "text-sm sm:text-base")}>{team1[1]}</div>
        </div>
        <div className="flex items-center gap-1">
          <SaveIndicator state={saveState} hasScore={hasScore} muted={muted} />
          {score !== null && (
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <button
                  type="button"
                  disabled={resetMutation.isPending || saveState === "saving"}
                  aria-label={`Reset score for game ${gameNumber}`}
                  title="Reset score"
                  data-testid={`reset-score-${gameNumber}`}
                  className={cn(
                    "flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-gray-400 transition-colors",
                    "hover:bg-gray-100 hover:text-gray-700 disabled:opacity-50",
                    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
                  )}
                >
                  {resetMutation.isPending ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <RotateCcw className="h-3.5 w-3.5" />
                  )}
                </button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Reset this score?</AlertDialogTitle>
                  <AlertDialogDescription>
                    The saved result {score.team1Score}–{score.team2Score} for {team1Label} vs{" "}
                    {team2Label} will be removed and the game marked as not played yet.
                    You can enter a new score right away.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Keep score</AlertDialogCancel>
                  <AlertDialogAction onClick={() => resetMutation.mutate()}>
                    Reset score
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          )}
        </div>
        <div className="min-w-0 text-right">
          <div className={cn("truncate font-medium", muted ? "text-gray-500" : "text-gray-900", emphasis ? "text-base sm:text-lg" : "text-sm sm:text-base")}>{team2[0]}</div>
          <div className={cn("truncate font-medium", muted ? "text-gray-500" : "text-gray-900", emphasis ? "text-base sm:text-lg" : "text-sm sm:text-base")}>{team2[1]}</div>
        </div>
      </div>

      <div className="flex items-center gap-2 sm:gap-4">
        <ScoreDigit
          value={team1Score}
          placeholder={!hasScore}
          leading={team1Leads}
          label={`Give a point to ${team1Label}`}
          onTap={() => nudge(-1)}
          testId={`team1-score-${gameNumber}`}
          emphasis={emphasis}
          muted={muted}
        />

        <SliderPrimitive.Root
          className="relative flex h-10 flex-1 touch-none select-none items-center sm:h-11"
          min={0}
          max={pointsPerMatch}
          step={1}
          value={[team2Score]}
          onValueChange={handleDrag}
          onValueCommit={handleRelease}
          onPointerUp={handlePointerEnd}
          onPointerCancel={handlePointerEnd}
          aria-label={`Score split between ${team1Label} and ${team2Label}`}
        >
          <SliderPrimitive.Track className={cn("relative w-full grow rounded-full bg-gray-200", emphasis ? "h-3 sm:h-4" : muted ? "h-2" : "h-2.5 sm:h-3")}>
            <div
              className={cn(
                "absolute h-full rounded-full transition-colors",
                hasScore && !muted ? "bg-gray-900" : "bg-gray-400",
              )}
              style={{ left: `${fillLeft}%`, width: `${fillWidth}%` }}
            />
            <div className="absolute left-1/2 top-1/2 h-4 w-0.5 -translate-x-1/2 -translate-y-1/2 rounded bg-gray-400 sm:h-5" />
          </SliderPrimitive.Track>
          <SliderPrimitive.Thumb
            className={cn(
              "block rounded-full border-[3px] bg-white shadow-md ring-offset-background transition-colors sm:border-4",
              emphasis ? "h-9 w-9 sm:h-11 sm:w-11" : muted ? "h-6 w-6 sm:h-7 sm:w-7" : "h-7 w-7 sm:h-9 sm:w-9",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
              hasScore && !muted ? "border-gray-900" : "border-gray-400",
            )}
            aria-valuetext={`${team1Label} ${team1Score}, ${team2Label} ${team2Score}`}
          />
        </SliderPrimitive.Root>

        <ScoreDigit
          value={team2Score}
          placeholder={!hasScore}
          leading={team2Leads}
          label={`Give a point to ${team2Label}`}
          onTap={() => nudge(1)}
          testId={`team2-score-${gameNumber}`}
          emphasis={emphasis}
          muted={muted}
        />
      </div>
    </div>
  );
}

function ScoreDigit({
  value,
  placeholder,
  leading,
  label,
  onTap,
  testId,
  emphasis,
  muted,
}: {
  value: number;
  placeholder: boolean;
  leading: boolean;
  label: string;
  onTap: () => void;
  testId: string;
  emphasis: boolean;
  muted: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onTap}
      aria-label={label}
      title={label}
      data-testid={testId}
      className={cn(
        "flex shrink-0 items-center justify-center rounded-lg font-bold tabular-nums transition-colors sm:rounded-xl",
        emphasis
          ? "h-14 w-14 text-3xl sm:h-[4.5rem] sm:w-[4.5rem] sm:text-4xl"
          : muted
            ? "h-9 w-9 text-xl sm:h-11 sm:w-11 sm:text-2xl"
            : "h-11 w-11 text-2xl sm:h-14 sm:w-14 sm:text-3xl",
        "touch-manipulation select-none active:scale-95",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
        placeholder
          ? "bg-gray-100 text-gray-400"
          : muted
            ? leading
              ? "bg-gray-300 text-gray-700"
              : "bg-gray-100 text-gray-500"
            : leading
              ? "bg-gray-900 text-white"
              : "bg-white text-gray-900 ring-1 ring-inset ring-gray-200",
      )}
    >
      {value}
    </button>
  );
}

function SaveIndicator({ state, hasScore, muted }: { state: SaveState; hasScore: boolean; muted: boolean }) {
  const base = "flex h-5 items-center justify-center gap-1 text-xs whitespace-nowrap";
  if (muted && state === "idle") return <div className={base} aria-hidden="true" />;
  switch (state) {
    case "saving":
      return (
        <div className={cn(base, "text-gray-500")} role="status">
          <Loader2 className="h-3 w-3 animate-spin" />
          Saving
        </div>
      );
    case "saved":
      return (
        <div className={cn(base, "text-green-600")} role="status">
          <Check className="h-3 w-3" />
          Saved
        </div>
      );
    case "dirty":
      return <div className={cn(base, "text-gray-400")}>Release to save</div>;
    case "error":
      return <div className={cn(base, "text-red-600")} role="status">Not saved</div>;
    default:
      return (
        <div className={cn(base, "text-gray-400")}>
          {hasScore ? "Drag or tap to adjust" : "Drag to score"}
        </div>
      );
  }
}
