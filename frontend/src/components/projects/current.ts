let current: string | null = null;

/** The project the window works in now; null while it works outside any. Kept apart from the stores so both the form and the projects read it. */
export const currentProjectId = (): string | null => current;

export function setCurrentProjectId(pid: string | null): void {
  current = pid;
}
