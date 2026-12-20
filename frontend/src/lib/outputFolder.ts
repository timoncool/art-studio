/** A destination for this tab, never a library filter or part of a reusable image recipe. */
const key = "art:output-folder";
export const modes = ["month", "model", "word", "words"] as const;

export function validFolderName(name: string): boolean {
  const stem = name.split(".")[0].trimEnd();
  return !!name && name === name.trim() && !name.startsWith(".") && !name.endsWith(".")
    && Array.from(name).length <= 64 && new TextEncoder().encode(name).length <= 240
    && !/[\\/:*?"<>|]/u.test(name) && !/\p{Cc}/u.test(name)
    && !/^(con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[0-9¹²³])$/i.test(stem);
}

function read(): string | undefined {
  try {
    const value = sessionStorage.getItem(key);
    if (value && (value.startsWith("name:") ? validFolderName(value.slice(5)) : modes.some(m => m === value))) return value;
  } catch { /* A private tab still has its in-memory selection. */ }
}

let target = read();
export const getOutputFolder = () => target;

export function chooseOutputFolder(value?: string) {
  if (value && (value.startsWith("name:") ? !validFolderName(value.slice(5)) : !modes.some(m => m === value))) return;
  target = value;
  try {
    if (value) sessionStorage.setItem(key, value);
    else sessionStorage.removeItem(key);
  } catch { /* The choice remains active until a reload. */ }
}

export function outputHeaders(): Record<string, string> {
  if (!target) return {};
  return { "x-art-output-folder": target.startsWith("name:") ? "name:" + encodeURIComponent(target.slice(5)) : target };
}
