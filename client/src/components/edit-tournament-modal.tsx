import { useState, useEffect } from "react";
import { useLocation } from "wouter";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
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
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Archive,
  Ban,
  CalendarDays,
  CheckCircle2,
  Copy,
  CopyPlus,
  Download,
  Info,
  Loader2,
  Play,
  RefreshCw,
  RotateCcw,
  Trash2,
  Trophy,
  UserPlus,
} from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { getPublicAppUrl } from "@/lib/public-url";
import { generateTournamentPDF } from "@/lib/pdf-generator";
import RegistrationManagement from "@/components/registration-management";
import { DuplicateTournamentDialog } from "@/components/duplicate-tournament-dialog";
import { useCompleteTournament } from "@/hooks/use-complete-tournament";
import { completionBlocker } from "@shared/final-results";
import { scoreProgress } from "@shared/tournament-lifecycle";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { TOURNAMENT_CONFIG } from "@shared/tournament-config";
import type { Round, Tournament } from "@shared/schema";

interface EditTournamentModalProps {
  tournament: Tournament | null;
  isOpen: boolean;
  onClose: () => void;
  /** Called with the new tournament after a successful duplicate. */
  onDuplicated?: (tournament: Tournament) => void;
}

// One row in the players editor. Registration-mode rows keep the participant id
// so we can diff against the server state on save.
interface EditablePlayer {
  participantId?: string;
  name: string;
}

function playersFromTournament(tournament: Tournament): EditablePlayer[] {
  if (tournament.tournamentMode === "registration") {
    return (tournament.registeredParticipants || []).map(p => ({
      participantId: p.id,
      name: p.name,
    }));
  }
  return (tournament.players || []).map(name => ({ name }));
}

export function EditTournamentModal({ tournament, isOpen, onClose, onDuplicated }: EditTournamentModalProps) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [, navigate] = useLocation();

  const [formData, setFormData] = useState({
    name: tournament?.name || "",
    date: tournament?.date || "",
    time: tournament?.time || "",
    location: tournament?.location || "",
    price: tournament?.price || "",
    currency: tournament?.currency || "EUR",
    pointsPerMatch: tournament?.pointsPerMatch || TOURNAMENT_CONFIG.DEFAULT_POINTS_PER_MATCH,
  });
  const [players, setPlayers] = useState<EditablePlayer[]>(
    tournament ? playersFromTournament(tournament) : []
  );
  const [isDuplicateOpen, setIsDuplicateOpen] = useState(false);

  // Reset form when tournament changes
  useEffect(() => {
    if (tournament) {
      setFormData({
        name: tournament.name,
        date: tournament.date || "",
        time: tournament.time || "",
        location: tournament.location || "",
        price: tournament.price || "",
        currency: tournament.currency || "EUR",
        pointsPerMatch: tournament.pointsPerMatch,
      });
      setPlayers(playersFromTournament(tournament));
    }
  }, [tournament]);

  const isRegistrationMode = tournament?.tournamentMode === "registration";
  const hasSchedule = Array.isArray(tournament?.schedule) && tournament.schedule.length > 0;
  // Only scores for games in the current schedule count.
  const scoredGames = tournament ? scoreProgress(tournament).scored : 0;
  const hasRecordedScores = scoredGames > 0;
  const isActive = tournament?.status === "active";
  const completeMutation = useCompleteTournament();
  const completeBlocker = tournament ? completionBlocker(tournament as any) : null;

  const actionMutation = useMutation({
    mutationFn: async ({ action }: { action: "active" | "cancelled" | "archived" }) => {
      if (!tournament) return;
      const response = action === "archived"
        ? await apiRequest("PATCH", `/api/tournaments/${tournament.id}/archive`, {})
        : await apiRequest("PATCH", `/api/tournaments/${tournament.id}/status`, { status: action });
      return response.json();
    },
    onSuccess: (data, variables) => {
      queryClient.invalidateQueries({ queryKey: ["/api/tournaments"] });
      queryClient.invalidateQueries({ queryKey: ["/api/shared"] });
      // Restoring an archived tournament may bring it back as completed.
      const newStatus = (data as Partial<Tournament> | undefined)?.status ?? variables.action;
      toast({
        title: variables.action === "archived" ? "Tournament archived" : "Tournament status updated",
        description: variables.action === "archived"
          ? "The tournament remains safely stored in your archive."
          : `Tournament is now ${newStatus}.`,
      });
      if (variables.action === "archived") onClose();
    },
    onError: (error: Error) => {
      toast({ title: "Action failed", description: error.message, variant: "destructive" });
    },
  });

  const reopenMutation = useMutation({
    mutationFn: async () => {
      if (!tournament) return;
      const response = await apiRequest("PATCH", `/api/tournaments/${tournament.id}/status`, { status: "active" });
      return response.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/tournaments"] });
      queryClient.invalidateQueries({ queryKey: ["/api/shared"] });
      toast({
        title: "Tournament reopened",
        description: "Scores can be corrected now. Mark it complete again to publish the results.",
      });
    },
    onError: (error: Error) => {
      toast({ title: "Could not reopen tournament", description: error.message, variant: "destructive" });
    },
  });

  const regenerateScheduleMutation = useMutation({
    mutationFn: async () => {
      if (!tournament || !hasSchedule || hasRecordedScores) return;
      // The server builds the new schedule from the current players and courts.
      const response = await apiRequest("PUT", `/api/tournaments/${tournament.id}`, {
        regenerateSchedule: true,
      });
      return response.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/tournaments"] });
      queryClient.invalidateQueries({ queryKey: ["/api/shared"] });
      toast({
        title: "Schedule regenerated",
        description: "Pairings and sit-outs were rebuilt. Registrations were not changed.",
      });
    },
    onError: (error: Error) => {
      toast({
        title: "Could not regenerate schedule",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  const resetScoresMutation = useMutation({
    mutationFn: async () => {
      if (!tournament) return;
      const response = await apiRequest("DELETE", `/api/tournaments/${tournament.id}/scores`);
      return response.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/tournaments"] });
      queryClient.invalidateQueries({ queryKey: ["/api/shared"] });
      toast({
        title: "Scores reset",
        description: "All match results were cleared. The schedule and registrations were not changed.",
      });
    },
    onError: (error: Error) => {
      toast({
        title: "Could not reset scores",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  const updateMutation = useMutation({
    mutationFn: async (data: { details: typeof formData; players: EditablePlayer[] }) => {
      if (!tournament) return;

      // Only send what changed: unchanged values are no-ops, and detail-only
      // edits stay allowed after the tournament is completed.
      const details: Record<string, unknown> = {};
      const text = (value: string | null | undefined) => value ?? "";
      if (data.details.name !== tournament.name) details.name = data.details.name;
      if (data.details.date !== text(tournament.date)) details.date = data.details.date || null;
      if (data.details.time !== text(tournament.time)) details.time = data.details.time || null;
      if (data.details.location !== text(tournament.location)) details.location = data.details.location || null;
      if (String(data.details.price) !== text(tournament.price)) {
        details.price = data.details.price === "" ? null : String(data.details.price);
      }
      if (data.details.currency !== (tournament.currency || "EUR")) details.currency = data.details.currency;
      if (data.details.pointsPerMatch !== tournament.pointsPerMatch) {
        details.pointsPerMatch = data.details.pointsPerMatch;
      }

      if (isRegistrationMode) {
        // Sync participant changes through the participant API
        const original = tournament.registeredParticipants || [];

        const removed = original.filter(
          o => !data.players.some(p => p.participantId === o.id)
        );
        const renamed = data.players.filter(p => {
          if (!p.participantId) return false;
          const before = original.find(o => o.id === p.participantId);
          return before && before.name !== p.name;
        });
        const added = data.players.filter(p => !p.participantId);

        for (const participant of removed) {
          await apiRequest(
            "DELETE",
            `/api/tournaments/${tournament.id}/participants/${participant.id}`
          );
        }
        for (const player of renamed) {
          await apiRequest(
            "PUT",
            `/api/tournaments/${tournament.id}/participants/${player.participantId}`,
            { name: player.name }
          );
        }
        for (const player of added) {
          await apiRequest(
            "POST",
            `/api/tournaments/${tournament.id}/participants`,
            { name: player.name }
          );
        }

        if (Object.keys(details).length === 0) return tournament;
        const response = await apiRequest("PUT", `/api/tournaments/${tournament.id}`, details);
        return response.json();
      }

      // Fixed mode: players live on the tournament. The server renames players
      // in place, or regenerates the schedule when the line-up or points change
      // (only allowed before any score is saved).
      const playerNames = data.players.map(p => p.name);
      if (JSON.stringify(playerNames) !== JSON.stringify(tournament.players ?? [])) {
        details.players = playerNames;
      }

      if (Object.keys(details).length === 0) return tournament;
      const response = await apiRequest("PUT", `/api/tournaments/${tournament.id}`, details);
      return response.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/tournaments"] });
      queryClient.invalidateQueries({ queryKey: ["/api/shared"] });
      toast({
        title: "Tournament updated",
        description: "Tournament details have been successfully updated.",
      });
      onClose();
    },
    onError: (error: Error) => {
      queryClient.invalidateQueries({ queryKey: ["/api/tournaments"] });
      toast({
        title: "Error updating tournament",
        description: error.message || "Please try again later.",
        variant: "destructive",
      });
    },
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();

    const trimmedPlayers = players.map(p => ({ ...p, name: p.name.trim() }));

    if (trimmedPlayers.some(p => !p.name)) {
      toast({
        title: "Invalid players",
        description: "Player names cannot be empty.",
        variant: "destructive",
      });
      return;
    }

    const uniqueNames = new Set(trimmedPlayers.map(p => p.name.toLowerCase()));
    if (uniqueNames.size !== trimmedPlayers.length) {
      toast({
        title: "Invalid players",
        description: "All player names must be unique.",
        variant: "destructive",
      });
      return;
    }

    updateMutation.mutate({ details: formData, players: trimmedPlayers });
  };

  const handleChange = (field: keyof typeof formData, value: string) => {
    setFormData(prev => ({ ...prev, [field]: value }));
  };

  // Registration link while sign-ups are open; the schedule page once the
  // tournament has been converted (registrationId is kept for history).
  const publicPath = tournament
    ? tournament.registrationId && tournament.tournamentMode === "registration"
      ? `/register/${tournament.registrationId}`
      : `/shared/${tournament.urlSlug || tournament.shareId}`
    : "/";

  const copyTournamentLink = async () => {
    if (!tournament) return;
    await navigator.clipboard.writeText(`${getPublicAppUrl()}${publicPath}`);
    toast({ title: "Link copied", description: "Tournament link copied to clipboard." });
  };

  const downloadSchedulePDF = () => {
    if (!tournament || !hasSchedule) return;
    const rounds = tournament.schedule as Round[];
    const pdf = generateTournamentPDF({
      tournamentName: tournament.name,
      tournamentDate: tournament.date ?? "",
      tournamentLocation: tournament.location ?? "",
      playersCount: tournament.playersCount,
      courtsCount: tournament.courtsCount,
      pointsPerMatch: tournament.pointsPerMatch,
      rounds,
      players: tournament.players ?? [],
    });
    pdf.save(`${tournament.name.replace(/\s+/g, "_")}_schedule.pdf`);
  };

  const handlePlayerChange = (index: number, value: string) => {
    setPlayers(prev => {
      const updated = [...prev];
      updated[index] = { ...updated[index], name: value };
      return updated;
    });
  };

  const handleAddPlayer = () => {
    setPlayers(prev => [...prev, { name: "" }]);
  };

  const handleRemovePlayer = (index: number) => {
    setPlayers(prev => prev.filter((_, i) => i !== index));
  };

  if (!tournament) return null;

  const maxPlayers = isRegistrationMode
    ? tournament.maxParticipants || tournament.playersCount
    : TOURNAMENT_CONFIG.MAX_PLAYERS;
  const minPlayers = isRegistrationMode ? 0 : TOURNAMENT_CONFIG.MIN_PLAYERS;
  // Fixed-mode line-up and points are structural: they rebuild the schedule,
  // so they are locked once a score is saved or the tournament is not active.
  // Renames stay possible while the tournament is active.
  const lineupLock: string | null = isRegistrationMode
    ? null
    : !isActive
      ? tournament.status === "completed"
        ? "Reopen the tournament for corrections to change players or points."
        : "Players and points can only be changed while the tournament is active."
      : hasRecordedScores
        ? "Scores are recorded, so players can't be added or removed and points can't change. You can still fix a name. Reset all scores to change the line-up."
        : null;
  const namesLocked = !isRegistrationMode && !isActive;
  const pointsLocked = lineupLock !== null || (isRegistrationMode && !isActive);
  const canAddPlayer = players.length < maxPlayers && lineupLock === null;
  const canRemovePlayer = players.length > minPlayers && lineupLock === null;

  const originalPlayers = playersFromTournament(tournament);
  const playersChanged =
    JSON.stringify(players) !== JSON.stringify(originalPlayers);
  const lineupChanged = players.length !== originalPlayers.length;

  return (
    <Dialog open={isOpen} onOpenChange={onClose}>
      <DialogContent className="w-[calc(100vw-1rem)] max-w-4xl max-h-[92vh] overflow-y-auto p-4 sm:p-6">
        <DialogHeader>
          <DialogTitle>Manage Tournament</DialogTitle>
          <DialogDescription>
            Share the tournament, manage its status and edit its details and players.
          </DialogDescription>
        </DialogHeader>

        <section className="rounded-lg border bg-muted/30 p-3 sm:p-4">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 md:grid-cols-3">
            <Button type="button" variant="outline" onClick={copyTournamentLink}>
              <Copy className="mr-2 h-4 w-4" />
              Copy link
            </Button>
            <Button type="button" variant="outline" onClick={() => navigate(publicPath)}>
              <CalendarDays className="mr-2 h-4 w-4" />
              {hasSchedule ? "Open schedule" : "Preview"}
            </Button>
            {hasSchedule && (
              <Button type="button" variant="outline" onClick={downloadSchedulePDF}>
                <Download className="mr-2 h-4 w-4" />
                Download PDF
              </Button>
            )}
            {hasSchedule && !isRegistrationMode && isActive && (
              <AlertDialog>
                <AlertDialogTrigger asChild>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={hasRecordedScores || regenerateScheduleMutation.isPending}
                    title={hasRecordedScores ? "Scores already recorded" : "Generate new pairings and sit-outs"}
                  >
                    <RefreshCw className="mr-2 h-4 w-4" />
                    Regenerate schedule
                  </Button>
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>Regenerate the match schedule?</AlertDialogTitle>
                    <AlertDialogDescription>
                      This will replace the current round-by-round pairings and sit-outs.
                      The number of rounds may change to give every player an equal number
                      of games. All registrations remain untouched.
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>Keep current schedule</AlertDialogCancel>
                    <AlertDialogAction
                      onClick={() => regenerateScheduleMutation.mutate()}
                    >
                      Regenerate schedule
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            )}
            {hasSchedule && hasRecordedScores && isActive && (
              <AlertDialog>
                <AlertDialogTrigger asChild>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={resetScoresMutation.isPending}
                    title="Clear every saved match result"
                  >
                    {resetScoresMutation.isPending ? (
                      <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    ) : (
                      <RotateCcw className="mr-2 h-4 w-4" />
                    )}
                    Reset all scores
                  </Button>
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>Reset all scores?</AlertDialogTitle>
                    <AlertDialogDescription>
                      Every saved match result ({scoredGames} game
                      {scoredGames === 1 ? "" : "s"}) will be removed and the
                      leaderboard starts from zero. Pairings, sit-outs and registrations stay as
                      they are. To fix a single game, use the reset button next to that match on
                      the schedule page instead.
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>Keep scores</AlertDialogCancel>
                    <AlertDialogAction onClick={() => resetScoresMutation.mutate()}>
                      Reset all scores
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            )}
            <Button type="button" variant="outline" onClick={() => setIsDuplicateOpen(true)}>
              <CopyPlus className="mr-2 h-4 w-4" />
              Duplicate
            </Button>
            {tournament.status === "active" && hasSchedule && (
              <Button
                type="button"
                disabled={!!completeBlocker || completeMutation.isPending}
                title={completeBlocker ?? "Save the final results and create the leaderboard link"}
                onClick={() => completeMutation.mutate(tournament.id)}
              >
                <CheckCircle2 className="mr-2 h-4 w-4" />
                Mark complete
              </Button>
            )}
            {tournament.status === "completed" && (
              <AlertDialog>
                <AlertDialogTrigger asChild>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={reopenMutation.isPending}
                    data-testid="button-reopen-tournament"
                  >
                    {reopenMutation.isPending ? (
                      <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    ) : (
                      <RotateCcw className="mr-2 h-4 w-4" />
                    )}
                    Reopen for corrections
                  </Button>
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>Reopen {tournament.name} for corrections?</AlertDialogTitle>
                    <AlertDialogDescription>
                      The tournament goes back to active so scores can be changed. The final
                      results are withdrawn and the leaderboard link shows them as not available
                      until you mark the tournament complete again. Saved scores are kept.
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>Keep completed</AlertDialogCancel>
                    <AlertDialogAction onClick={() => reopenMutation.mutate()}>
                      Reopen tournament
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            )}
            {tournament.leaderboardId && (tournament.status === "completed" || tournament.status === "archived") && (
              <Button
                type="button"
                variant="outline"
                onClick={() => navigate(`/leaderboard/${tournament.leaderboardId}`)}
              >
                <Trophy className="mr-2 h-4 w-4" />
                Leaderboard
              </Button>
            )}
            {tournament.status === "cancelled" ? (
              <Button
                type="button"
                variant="outline"
                disabled={actionMutation.isPending}
                onClick={() => actionMutation.mutate({ action: "active" })}
              >
                <Play className="mr-2 h-4 w-4" />
                Activate
              </Button>
            ) : tournament.status !== "archived" && tournament.status !== "completed" ? (
              <Button
                type="button"
                variant="outline"
                disabled={actionMutation.isPending}
                onClick={() => actionMutation.mutate({ action: "cancelled" })}
              >
                <Ban className="mr-2 h-4 w-4" />
                Cancel tournament
              </Button>
            ) : null}
            {tournament.status === "archived" && (
              <Button
                type="button"
                variant="outline"
                disabled={actionMutation.isPending}
                onClick={() => actionMutation.mutate({ action: "active" })}
              >
                <Play className="mr-2 h-4 w-4" />
                Restore
              </Button>
            )}
          </div>
        </section>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="name">Tournament Name</Label>
              <Input
                id="name"
                value={formData.name}
                onChange={(e) => handleChange("name", e.target.value)}
                placeholder="Enter tournament name"
                required
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="location">Location</Label>
              <Input
                id="location"
                value={formData.location}
                onChange={(e) => handleChange("location", e.target.value)}
                placeholder="Enter tournament location"
                required
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 md:grid-cols-3">
            <div className="space-y-2">
              <Label htmlFor="date">Date</Label>
              <Input
                id="date"
                type="date"
                value={formData.date}
                onChange={(e) => handleChange("date", e.target.value)}
                required
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="time">Time</Label>
              <Input
                id="time"
                type="time"
                value={formData.time}
                onChange={(e) => handleChange("time", e.target.value)}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="points-per-match">Total points per match</Label>
              <Select
                disabled={pointsLocked}
                value={String(formData.pointsPerMatch)}
                onValueChange={(value) => setFormData(prev => ({
                  ...prev,
                  pointsPerMatch: Number(value),
                }))}
              >
                <SelectTrigger id="points-per-match">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {TOURNAMENT_CONFIG.POINTS_PER_MATCH_OPTIONS.map(points => (
                    <SelectItem key={points} value={String(points)}>
                      {points} points
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {pointsLocked && (
                <p className="text-xs text-muted-foreground" data-testid="points-locked-hint">
                  {isActive && hasRecordedScores
                    ? "Points can't change once scores are recorded."
                    : tournament.status === "completed"
                      ? "Reopen the tournament for corrections to change points."
                      : "Points can only be changed while the tournament is active."}
                </p>
              )}
            </div>
          </div>

          <div className="grid grid-cols-[1fr_7rem] gap-4 md:max-w-md">
            <div className="space-y-2">
              <Label htmlFor="price">Tournament price (optional)</Label>
              <Input
                id="price"
                type="number"
                inputMode="decimal"
                min="0"
                step="0.01"
                value={formData.price}
                onChange={(e) => handleChange("price", e.target.value)}
                placeholder="15"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="currency">Currency</Label>
              <Select
                value={formData.currency}
                onValueChange={(value) => handleChange("currency", value)}
              >
                <SelectTrigger id="currency">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="EUR">EUR</SelectItem>
                  <SelectItem value="GBP">GBP</SelectItem>
                  <SelectItem value="USD">USD</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label>
                Players ({players.length}
                {isRegistrationMode ? ` / ${maxPlayers}` : ""})
              </Label>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleAddPlayer}
                disabled={!canAddPlayer}
                title={lineupLock ?? undefined}
                data-testid="button-add-player"
              >
                <UserPlus className="w-4 h-4 mr-1" />
                Add Player
              </Button>
            </div>
            {lineupLock && (
              <p className="flex items-start gap-1.5 rounded-md bg-muted px-3 py-2 text-xs text-muted-foreground" data-testid="lineup-locked-hint">
                <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                {lineupLock}
              </p>
            )}
            {players.length === 0 ? (
              <p className="text-sm text-muted-foreground py-2">
                No players yet. Use "Add Player" to add them manually
                {isRegistrationMode ? " or share the registration link." : "."}
              </p>
            ) : (
              <div className="grid grid-cols-1 gap-2 md:grid-cols-2 md:gap-x-6">
                {players.map((player, index) => (
                  <div key={player.participantId ?? `new-${index}`} className="flex items-center space-x-2">
                    <span className="text-sm text-gray-500 w-8">#{index + 1}</span>
                    <Input
                      value={player.name}
                      onChange={(e) => handlePlayerChange(index, e.target.value)}
                      placeholder={`Player ${index + 1} name`}
                      disabled={namesLocked}
                      required
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="text-red-600 shrink-0"
                      onClick={() => handleRemovePlayer(index)}
                      disabled={!canRemovePlayer}
                      title={
                        lineupLock
                          ? lineupLock
                          : canRemovePlayer
                            ? "Remove player"
                            : `Minimum ${minPlayers} players required`
                      }
                      aria-label={`Remove ${player.name || `player ${index + 1}`}`}
                    >
                      <Trash2 className="w-4 h-4" />
                    </Button>
                  </div>
                ))}
              </div>
            )}
            {!isRegistrationMode && playersChanged && (
              <p className="text-xs text-amber-600">
                {lineupChanged || formData.pointsPerMatch !== tournament.pointsPerMatch
                  ? "Saving will regenerate the match schedule for the new line-up."
                  : "Renamed players keep their place and scores in the schedule."}
              </p>
            )}
          </div>

          <div className="flex flex-col-reverse gap-2 pt-4 sm:flex-row sm:justify-end">
            <Button type="button" variant="outline" onClick={onClose}>
              Close
            </Button>
            <Button type="submit" disabled={updateMutation.isPending}>
              {updateMutation.isPending ? (
                <>
                  <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                  Updating...
                </>
              ) : (
                "Update Tournament"
              )}
            </Button>
          </div>
        </form>

        {isRegistrationMode && (
          <section className="border-t pt-5">
            <RegistrationManagement tournament={tournament} />
          </section>
        )}

        {tournament.status !== "archived" && (
        <section className="border-t pt-5">
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button type="button" variant="outline" className="w-full text-amber-700 sm:w-auto">
                <Archive className="mr-2 h-4 w-4" />
                Archive tournament
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Archive {tournament.name}?</AlertDialogTitle>
                <AlertDialogDescription>
                  The tournament and all scores will remain stored. You can restore it later.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Keep tournament</AlertDialogCancel>
                <AlertDialogAction
                  onClick={() => actionMutation.mutate({ action: "archived" })}
                >
                  Archive
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </section>
        )}
      </DialogContent>
      <DuplicateTournamentDialog
        tournament={tournament}
        isOpen={isDuplicateOpen}
        onClose={() => setIsDuplicateOpen(false)}
        onDuplicated={onDuplicated}
      />
    </Dialog>
  );
}
