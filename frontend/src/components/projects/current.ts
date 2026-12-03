let current: string | null = null;
let selectionVersion = 0;

/** The project the window works in now; null while it works outside any. Kept apart from the stores so both the form and the projects read it. */
export const currentProjectId = (): string | null => current;
export const currentProjectVersion = (): number => selectionVersion;

export function setCurrentProjectId(pid: string | null): void {
  if (current !== pid) selectionVersion += 1;
  current = pid;
}
