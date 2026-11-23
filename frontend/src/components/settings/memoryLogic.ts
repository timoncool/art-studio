export const MODES = ["auto", "ram", "disk"] as const;

/** Megabytes a card may be limited to; 0 is the card as it is. */
export const LIMIT_CHOICES = [0, 4096, 6144, 8192, 10240, 12288, 16384, 24576] as const;
/** Seconds an idle model stays loaded; 0 keeps it until the program ends. */
export const IDLE_CHOICES = [0, 60, 300, 600, 1800, 3600] as const;

const withCurrent = (choices: readonly number[], current: number): number[] =>
  choices.includes(current) ? [...choices] : [...choices, current].sort((a, b) => (a === 0 ? -1 : b === 0 ? 1 : a - b));

/** The limits offered, with the one in force when an agent set a value outside the list. */
export const limitChoices = (current: number) => withCurrent(LIMIT_CHOICES, current);
export const idleChoices = (current: number) => withCurrent(IDLE_CHOICES, current);

export const gigabytes = (bytes: number) => (bytes / 1024 ** 3).toFixed(1);

/** The reserve slider moves by half a gigabyte inside the range the service takes. */
export const reserveSteps = (min: number, max: number) => ({ min, max, step: 512 });
