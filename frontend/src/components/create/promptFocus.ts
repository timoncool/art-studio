let wanted = false;

/** Asked by a place that sends the user to the Create screen with a prompt: the prompt box takes the focus when it appears. */
export function askPromptFocus(): void {
  wanted = true;
}

/** Whether the focus was asked for since the last call; the answer is given once. */
export function takePromptFocus(): boolean {
  const asked = wanted;
  wanted = false;
  return asked;
}
