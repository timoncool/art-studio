/** Where a ready prompt comes from; it may fail, and the dice asks again on the next press. */
export type PromptSource = () => Promise<string>;

/** A source answered with no text at all. */
export class EmptyPromptError extends Error {}

/** Takes a prompt from the source, trying `tries` times; the last failure is thrown as it was. */
export async function rollPrompt(source: PromptSource, tries = 2): Promise<string> {
  let failure: unknown = null;
  for (let attempt = 0; attempt < tries; attempt += 1) {
    try {
      const prompt = (await source()).trim();
      if (prompt) return prompt;
      failure = new EmptyPromptError();
    } catch (problem) {
      failure = problem;
    }
  }
  throw failure;
}

/** A source of the bundled examples: a random one, never the one in the field now. */
export function bundledSource(examples: string[], current: () => string, random: () => number = Math.random): PromptSource {
  return async () => {
    const others = examples.filter((example) => example !== current().trim());
    const pool = others.length ? others : examples;
    return pool[Math.floor(random() * pool.length)] ?? "";
  };
}
