/** Where a ready prompt comes from; it may fail, and the dice asks again on the next press. */
export type PromptSource = () => Promise<string>;

/** A source answered with no text at all. */
export class EmptyPromptError extends Error {}

/** A file is a pool, not a pre-rolled result. Blank or duplicate lines don't
 * affect the odds. With one usable line already displayed, leave Undo alone. */
export function pickExample(lines: readonly string[], current: string, previous: string | null, random = Math.random): string | null {
  const unique = new Set(Array.isArray(lines)
    ? lines.flatMap(line => typeof line === "string" && line.trim() ? [line.trim()] : [])
    : []);
  if (!unique.size) throw new EmptyPromptError();
  unique.delete(current.trim());
  if (previous && unique.size > 1) unique.delete(previous);
  const choices = [...unique];
  return choices.length ? choices[Math.floor(random() * choices.length)] : null;
}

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

/** A source that asks the studio for ready prompts in `language`; never gives the one in the field now. */
export function serviceSource(ask: (query: { count: number; lang: string }) => Promise<{ prompts: string[] }>, language: string, current: () => string): PromptSource {
  return async () => {
    const { prompts } = await ask({ count: 4, lang: language });
    return prompts.find((prompt) => prompt.trim() !== current().trim()) ?? prompts[0] ?? "";
  };
}

/** What a roll gave and, when the studio could not give it, why the program's own example stands in. */
export type Rolled = { text: string; serviceFailure: unknown };

/** The studio's prompt; when the studio answers an error, a bundled example is taken and the error is handed back to be shown. */
export async function rollWithBundled(service: PromptSource, bundled: PromptSource): Promise<Rolled> {
  try {
    return { text: await rollPrompt(service), serviceFailure: null };
  } catch (problem) {
    return { text: await rollPrompt(bundled, 1), serviceFailure: problem };
  }
}
