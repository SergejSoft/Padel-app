import { useState } from "react";
import { useForm, type FieldErrors, type Resolver } from "react-hook-form";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Minus, Plus } from "lucide-react";
import { validateTournamentConfig } from "@/lib/american-format";
import { tournamentSetupSchema, type TournamentSetup } from "@shared/schema";
import { TOURNAMENT_CONFIG } from "@shared/tournament-config";
import { planAmericanFormat, type AmericanFormatPlan } from "@shared/american-format-generator";

const courtOptions = Array.from(
  { length: TOURNAMENT_CONFIG.MAX_COURTS - TOURNAMENT_CONFIG.MIN_COURTS + 1 },
  (_, index) => TOURNAMENT_CONFIG.MIN_COURTS + index,
);

function describeLineup(playersCount: number, courtsCount: number, plan: AmericanFormatPlan): string {
  const unusedCourts = plan.activeCourts < courtsCount
    ? `Only ${plan.activeCourts} of ${courtsCount} courts can be used, as each court needs ${TOURNAMENT_CONFIG.PLAYERS_PER_COURT} players. `
    : "";
  const resting = plan.restingPerRound === 0
    ? `All ${playersCount} players play every round.`
    : `${plan.playingPerRound} play each round and ${plan.restingPerRound} ${plan.restingPerRound === 1 ? "rests" : "rest"}, taking turns.`;
  return unusedCourts + resting;
}

function formatGamesPerPlayer(plan: AmericanFormatPlan): string {
  return plan.minGamesPerPlayer === plan.maxGamesPerPlayer
    ? String(plan.minGamesPerPlayer)
    : `${plan.minGamesPerPlayer}–${plan.maxGamesPerPlayer}`;
}

/**
 * Validates with `tournamentSetupSchema.safeParse` and maps the issues to
 * react-hook-form field errors. Replaces @hookform/resolvers' zodResolver,
 * which throws on zod 4 errors instead of reporting them, leaving the form
 * without field messages and Continue silently disabled.
 */
const setupResolver: Resolver<TournamentSetup> = async (values) => {
  const result = tournamentSetupSchema.safeParse(values);
  if (result.success) return { values: result.data, errors: {} };

  const errors: Record<string, { type: string; message: string }> = {};
  for (const issue of result.error.issues) {
    const field = issue.path.map(String).join(".");
    // Keep the first message per field, as zod lists the most basic problem first.
    if (field && !errors[field]) errors[field] = { type: issue.code, message: issue.message };
  }
  return { values: {}, errors: errors as FieldErrors<TournamentSetup> };
};

/** Field-level reasons the current values can't be submitted yet. */
function setupProblems(values: unknown): string[] {
  const result = tournamentSetupSchema.safeParse(values);
  if (result.success) return [];
  return Array.from(new Set(result.error.issues.map((issue) => issue.message)));
}

interface TournamentSetupProps {
  onComplete: (setup: TournamentSetup) => void;
  onBack: () => void;
  initialData?: Partial<TournamentSetup>;
}

export function TournamentSetup({ onComplete, onBack, initialData }: TournamentSetupProps) {
  const [validationError, setValidationError] = useState<string | null>(null);

  const form = useForm<TournamentSetup>({
    resolver: setupResolver,
    // Show a field's message once the organiser leaves it, not only on submit.
    mode: "onTouched",
    defaultValues: {
      name: initialData?.name || "",
      date: initialData?.date || "",
      time: initialData?.time || "",
      location: initialData?.location || "",
      price: initialData?.price || "",
      currency: initialData?.currency || "EUR",
      playersCount: initialData?.playersCount
        || TOURNAMENT_CONFIG.DEFAULT_COURTS * TOURNAMENT_CONFIG.PLAYERS_PER_COURT,
      courtsCount: initialData?.courtsCount || TOURNAMENT_CONFIG.DEFAULT_COURTS,
      pointsPerMatch: initialData?.pointsPerMatch || TOURNAMENT_CONFIG.DEFAULT_POINTS_PER_MATCH,
    },
  });

  const validateConfiguration = (playersCount: number, courtsCount: number) => {
    const error = validateTournamentConfig(playersCount, courtsCount);
    setValidationError(error);
    return !error;
  };

  const onSubmit = (data: TournamentSetup) => {
    if (validateConfiguration(data.playersCount, data.courtsCount)) {
      onComplete(data);
    }
  };

  const watchedValues = form.watch();
  const plan = planAmericanFormat(watchedValues.playersCount, watchedValues.courtsCount);
  const problems = setupProblems(watchedValues);
  const continueDisabled = !!validationError || problems.length > 0;

  return (
    <CardContent className="p-8">
      <div className="text-center mb-8">
        <h2 className="text-3xl font-bold text-foreground mb-2">Tournament Setup</h2>
        <p className="text-muted-foreground">Configure your American Format padel tournament</p>
      </div>

      <div className="max-w-md mx-auto">
        <div className="bg-muted border border-border rounded-lg p-6">
          <Form {...form}>
            <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-6">
              <FormField
                control={form.control}
                name="name"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Tournament Name</FormLabel>
                    <FormControl>
                      <Input
                        placeholder="Enter tournament name"
                        {...field}
                        className="focus:ring-primary focus:border-primary"
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <FormField
                  control={form.control}
                  name="date"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Tournament Date</FormLabel>
                      <FormControl>
                        <Input
                          type="date"
                          {...field}
                          className="focus:ring-primary focus:border-primary"
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name="time"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Start Time</FormLabel>
                      <FormControl>
                        <Input
                          type="time"
                          {...field}
                          className="focus:ring-primary focus:border-primary"
                          placeholder="HH:MM"
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>

              <FormField
                control={form.control}
                name="location"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Tournament Location</FormLabel>
                    <FormControl>
                      <Input
                        placeholder="Enter venue or location"
                        {...field}
                        className="focus:ring-primary focus:border-primary"
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <div className="grid grid-cols-[1fr_7rem] gap-4">
                <FormField
                  control={form.control}
                  name="price"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Tournament price (optional)</FormLabel>
                      <FormControl>
                        <Input
                          type="number"
                          min="0"
                          step="0.01"
                          inputMode="decimal"
                          placeholder="15"
                          {...field}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name="currency"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Currency</FormLabel>
                      <Select value={field.value || "EUR"} onValueChange={field.onChange}>
                        <FormControl>
                          <SelectTrigger>
                            <SelectValue />
                          </SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          <SelectItem value="EUR">EUR</SelectItem>
                          <SelectItem value="GBP">GBP</SelectItem>
                          <SelectItem value="USD">USD</SelectItem>
                        </SelectContent>
                      </Select>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>

              <FormField
                control={form.control}
                name="courtsCount"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Courts available</FormLabel>
                    <FormControl>
                      <ToggleGroup
                        type="single"
                        variant="outline"
                        className="grid grid-cols-5 gap-2"
                        value={String(field.value)}
                        onValueChange={(value) => {
                          // Single toggle groups report "" when the active item is clicked again
                          if (!value) return;
                          const courts = Number(value);
                          field.onChange(courts);
                          form.setValue(
                            "playersCount",
                            courts * TOURNAMENT_CONFIG.PLAYERS_PER_COURT,
                            { shouldValidate: true },
                          );
                        }}
                      >
                        {courtOptions.map((courtCount) => (
                          <ToggleGroupItem
                            key={courtCount}
                            value={String(courtCount)}
                            aria-label={`${courtCount} ${courtCount === 1 ? "court" : "courts"}`}
                            className="h-11 text-base data-[state=on]:border-primary data-[state=on]:bg-primary data-[state=on]:text-primary-foreground"
                          >
                            {courtCount}
                          </ToggleGroupItem>
                        ))}
                      </ToggleGroup>
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="playersCount"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Players</FormLabel>
                    <div className="flex items-center gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="icon"
                        aria-label="Remove a player"
                        disabled={field.value <= TOURNAMENT_CONFIG.MIN_PLAYERS}
                        onClick={() => field.onChange(field.value - 1)}
                      >
                        <Minus className="h-4 w-4" />
                      </Button>
                      <FormControl>
                        <Input
                          type="number"
                          inputMode="numeric"
                          min={TOURNAMENT_CONFIG.MIN_PLAYERS}
                          max={TOURNAMENT_CONFIG.MAX_PLAYERS}
                          className="h-11 w-20 text-center text-base"
                          value={field.value}
                          onChange={(event) => field.onChange(Number(event.target.value))}
                        />
                      </FormControl>
                      <Button
                        type="button"
                        variant="outline"
                        size="icon"
                        aria-label="Add a player"
                        disabled={field.value >= TOURNAMENT_CONFIG.MAX_PLAYERS}
                        onClick={() => field.onChange(field.value + 1)}
                      >
                        <Plus className="h-4 w-4" />
                      </Button>
                    </div>
                    <FormMessage />
                  </FormItem>
                )}
              />

              {plan.activeCourts > 0 && (
                <div
                  className="rounded-md border border-border bg-background p-4 text-sm"
                  aria-live="polite"
                  data-testid="lineup-summary"
                >
                  <p className="font-medium text-foreground">
                    {describeLineup(watchedValues.playersCount, watchedValues.courtsCount, plan)}
                  </p>
                  <p className="mt-1 text-muted-foreground">
                    {plan.rounds} rounds · {formatGamesPerPlayer(plan)} games per player
                  </p>
                </div>
              )}

              <FormField
                control={form.control}
                name="pointsPerMatch"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Total points per match</FormLabel>
                    <Select
                      value={String(field.value ?? TOURNAMENT_CONFIG.DEFAULT_POINTS_PER_MATCH)}
                      onValueChange={(value) => field.onChange(Number(value))}
                    >
                      <FormControl>
                        <SelectTrigger>
                          <SelectValue placeholder="Select total points" />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        {TOURNAMENT_CONFIG.POINTS_PER_MATCH_OPTIONS.map((points) => (
                          <SelectItem key={points} value={String(points)}>
                            {points} points
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <FormMessage />
                  </FormItem>
                )}
              />

              {validationError && (
                <Alert variant="destructive">
                  <AlertDescription>{validationError}</AlertDescription>
                </Alert>
              )}

              <div className="bg-background border border-border rounded-md p-4">
                <h4 className="font-medium text-foreground mb-2">Americano Format</h4>
                <p className="text-sm text-muted-foreground mb-2">
                  Partners and opponents rotate between rounds. When capacity is limited, sit-outs are distributed as evenly as possible.
                </p>
                <div className="text-xs text-muted-foreground">
                  • Each match totals {watchedValues.pointsPerMatch ?? TOURNAMENT_CONFIG.DEFAULT_POINTS_PER_MATCH} points<br/>
                  • Every player accumulates their team's points
                </div>
              </div>

              <Button
                type="submit"
                className="w-full bg-primary text-primary-foreground hover:bg-primary/90"
                disabled={continueDisabled}
                aria-describedby={problems.length > 0 ? "setup-continue-hint" : undefined}
              >
                Continue
              </Button>
              {problems.length > 0 && (
                <div id="setup-continue-hint" className="text-sm text-muted-foreground" data-testid="setup-continue-hint">
                  <p>To continue, fix the following:</p>
                  <ul className="mt-1 list-disc pl-5">
                    {problems.map((problem) => (
                      <li key={problem}>{problem}</li>
                    ))}
                  </ul>
                </div>
              )}
            </form>
          </Form>
        </div>
      </div>
    </CardContent>
  );
}
