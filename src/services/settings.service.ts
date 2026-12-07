import {
  DEFAULT_SPECIES_RULES,
  Settings,
  type SpeciesRule,
} from "../models/Settings.js";
import type { Species } from "../models/constants.js";
import type { Span } from "../utils/dates.js";

export type FarmSettings = Awaited<ReturnType<typeof getSettings>>;

export async function getSettings() {
  const settings = await Settings.findOneAndUpdate(
    { key: "farm" },
    { $setOnInsert: { key: "farm" } },
    { upsert: true, returnDocument: "after", setDefaultsOnInsert: true },
  );
  return settings!;
}

export function ruleFor(settings: FarmSettings, species: string): SpeciesRule {
  const rules = (settings.speciesRules ?? {}) as Partial<
    Record<Species, SpeciesRule>
  >;
  const fallback =
    DEFAULT_SPECIES_RULES[(species as Species) ?? "other"] ??
    DEFAULT_SPECIES_RULES.other;
  const rule = rules[species as Species];
  return {
    heatCycleDays: rule?.heatCycleDays ?? fallback.heatCycleDays,
    pregnancyCheckDays: rule?.pregnancyCheckDays ?? fallback.pregnancyCheckDays,
    gestationDays: rule?.gestationDays ?? fallback.gestationDays,
    milkTracking: rule?.milkTracking ?? fallback.milkTracking,
  };
}

type MaybeSpan =
  { value?: number | null; unit?: string | null } | null | undefined;
/** An animal's own cycle lengths (any may be empty). */
export type OwnCycle =
  | { heat?: MaybeSpan; pregnancyCheck?: MaybeSpan; gestation?: MaybeSpan }
  | null
  | undefined;

const toSpan = (own: MaybeSpan, days: number): Span =>
  own?.value
    ? { value: own.value, unit: own.unit === "months" ? "months" : "days" }
    : { value: days, unit: "days" };

/** Cycle lengths for one animal: its own where set, else the species rule. */
export function cycleFor(
  settings: FarmSettings,
  species: string,
  own?: OwnCycle,
) {
  const rule = ruleFor(settings, species);
  return {
    heat: toSpan(own?.heat, rule.heatCycleDays),
    pregnancyCheck: toSpan(own?.pregnancyCheck, rule.pregnancyCheckDays),
    gestation: toSpan(own?.gestation, rule.gestationDays),
  };
}

export function leadDays(settings: FarmSettings): number[] {
  const leads = [
    ...(settings.reminderLeadDays?.length ? settings.reminderLeadDays : [3, 1]),
  ];
  return [...new Set(leads)].sort((a, b) => b - a);
}
