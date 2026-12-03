export type ColourHint = {
  target: "selection" | "background";
  rgb: [number, number, number];
};

type ColourHintResult =
  | { ok: true; hint: ColourHint }
  | { ok: false; reason: "invalidHex" | "missingTarget" | "emptySelection" };

export function parseColourHint(
  { hex, target }: Readonly<{ hex: string; target?: string | null }>,
  hasNonemptySelection: boolean,
): ColourHintResult {
  if (hex.length !== 7 || !/^#[0-9a-fA-F]{6}$/.test(hex)) {
    return { ok: false, reason: "invalidHex" };
  }
  if (target !== "selection" && target !== "background") {
    return { ok: false, reason: "missingTarget" };
  }
  if (target === "selection" && !hasNonemptySelection) {
    return { ok: false, reason: "emptySelection" };
  }

  const rgb: ColourHint["rgb"] = [
    Number.parseInt(hex.slice(1, 3), 16),
    Number.parseInt(hex.slice(3, 5), 16),
    Number.parseInt(hex.slice(5, 7), 16),
  ];
  return { ok: true, hint: { target, rgb } };
}
