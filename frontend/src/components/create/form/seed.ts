/** The service counts seeds modulo this (`SEED_SPACE` of `create/recipe.rs`). */
export const SEED_SPACE = 2 ** 53;

/** Random asks for a new seed each time; locked repeats one; up and down walk from it batch after batch. */
export type SeedMode = "random" | "locked" | "up" | "down";
export const SEED_MODES: SeedMode[] = ["random", "up", "locked"];

export const MAX_SEED = SEED_SPACE - 1;

export const seedNumber = (text: string): number | undefined => {
  const value = Number(text.trim());
  return text.trim() !== "" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
};

/**
 * What typing or pasting into the seed field gives: the digits of the text as the seed, an empty field, or a refusal.
 * A number the service would count modulo its seed space is refused whole: cutting it would lock another picture.
 */
export function seedTyped(text: string): { seed: string } | { refused: string } {
  const digits = text.replace(/\D/g, "").replace(/^0+(?=\d)/, "");
  if (digits === "") return { seed: "" };
  return digits.length > 16 || BigInt(digits) > BigInt(MAX_SEED) ? { refused: digits } : { seed: digits };
}

/** `seed + by` within the seed space, as the service's u64 counts it: no step of the sum leaves the exact integers. */
export function seedPlus(seed: number, by: number): number {
  const within = Math.abs(by) % SEED_SPACE;
  const move = by >= 0 || within === 0 ? within : SEED_SPACE - within;
  const room = SEED_SPACE - seed;
  return move >= room ? move - room : seed + move;
}

/** The mode the form is in: an empty seed is always random, a seed with no walk is locked. */
export function modeOf(mode: SeedMode, seed: string): SeedMode {
  if (seedNumber(seed) === undefined) return "random";
  return mode === "random" ? "locked" : mode;
}

/** The seeds the next batch takes, one per picture; null while each picture gets a new one. */
export function nextSeeds(mode: SeedMode, seed: string, count: number): number[] | null {
  const first = seedNumber(seed);
  const effective = modeOf(mode, seed);
  if (first === undefined || effective === "random") return null;
  return Array.from({ length: count }, (_, index) => effective === "locked" ? first : seedPlus(first, index));
}

/** The seed of the form after a batch of `made` pictures was started. */
export function seedAfter(mode: SeedMode, seed: string, made: number): string {
  const first = seedNumber(seed);
  const now = modeOf(mode, seed);
  if (first === undefined || now === "random" || now === "locked") return seed;
  return String(seedPlus(first, now === "up" ? made : -made));
}

export const randomSeed = (random: () => number = Math.random): number => Math.floor(random() * 2 ** 32);

export type SeedOwner = { units: { seed: number; work: string | null }[] };

/** The seeds of the newest finished pictures, each once, with the picture that shows it. */
export const RECENT_SEEDS = 8;

export function recentSeeds(tasks: SeedOwner[], limit = RECENT_SEEDS): { seed: number; work: string }[] {
  const seen = new Set<number>();
  const found: { seed: number; work: string }[] = [];
  for (const task of tasks) {
    for (const unit of task.units) {
      if (!unit.work || seen.has(unit.seed)) continue;
      seen.add(unit.seed);
      found.push({ seed: unit.seed, work: unit.work });
      if (found.length === limit) return found;
    }
  }
  return found;
}
