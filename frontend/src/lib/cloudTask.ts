import { createElement } from "react";
import { createRoot } from "react-dom/client";

export type Quote = {
  quote_id: string; amount_microusd: number; count: number; provider: string; model: string;
  can_submit?: boolean; stage: "create" | "edit" | "upscale"; expires_in_s: number; seed: number;
  sent: { prompt: boolean; negative: boolean; source: boolean; mask: boolean; references: number };
};
type Approval = Pick<Quote, "quote_id" | "amount_microusd" | "seed">;
type Gate = {
  quote: (signal: AbortSignal) => Promise<unknown>;
  approve: (value: Approval) => void;
  cancel: (reason: string) => void;
};

export class CloudCancelled extends Error {}

function integer(n: number): boolean {
  return Number.isSafeInteger(n) && n >= 0;
}
function text(value: unknown) {
  return typeof value === "string" && value.trim().length > 0;
}
export function validQuote(raw: unknown): raw is Quote {
  const q = raw as Quote | null;
  return !!q && text(q.quote_id) && text(q.model) && text(q.provider) &&
    (q.can_submit === undefined || typeof q.can_submit === "boolean") && integer(q.amount_microusd) && integer(q.count) && q.count > 0 && integer(q.seed) &&
    ["create", "edit", "upscale"].includes(q.stage) && integer(q.expires_in_s) && q.expires_in_s > 0 && q.expires_in_s <= 300 &&
    !!q.sent && integer(q.sent.references) &&
    [q.sent.source, q.sent.mask, q.sent.prompt, q.sent.negative].every(flag => typeof flag === "boolean");
}

/** Do not round a microdollar price to cents or lose the last digit of a large integer. */
export function price(micro: number, locale: string) {
  const fmt = new Intl.NumberFormat(locale, { minimumFractionDigits: 2 });
  const units = Math.floor(micro / 1_000_000);
  const fraction = String(micro % 1_000_000).padStart(6, "0").replace(/0+$/, "").padEnd(2, "0");
  return fmt.formatToParts(units).map(part => part.type === "fraction" ? fraction : part.value).join("");
}

let pending = false;
export async function paidTask<T>(quote: Gate["quote"], send: (approval: Approval) => Promise<T>): Promise<T> {
  if (pending) throw new CloudCancelled();
  pending = true;
  try {
    const { default: CloudConfirmation } = await import("../components/create/CloudConfirmation");
    const host = document.body.appendChild(document.createElement("div"));
    host.style.cssText = "position:fixed;inset:0;z-index:2147483647;overflow:auto";
    const root = createRoot(host);
    let approval: Approval;
    try {
      approval = await new Promise<Approval>((resolve, reject) => {
        const cancel = (reason: string) => reject(new CloudCancelled(reason));
        root.render(createElement(CloudConfirmation, { quote, approve: resolve, cancel }));
      });
    } finally {
      root.unmount();
      host.remove();
    }
    return await send(approval);
  } finally {
    pending = false;
  }
}
export type CloudGate = Gate;
