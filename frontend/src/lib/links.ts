// External links of the studio: the repository, issues, licenses, the author and the support.
const REPO = "https://github.com/timoncool/art-studio";

export const LINKS = {
  repo: REPO,
  issues: `${REPO}/issues`,
  releases: `${REPO}/releases`,
  license: `${REPO}/blob/main/LICENSE`,
  modelLicenses: `${REPO}#license`,
};

/**
 * GitHub's choice of forms (bug, idea, question) with what the studio knows passed along: the keys are the `id`s
 * of the text fields in `.github/ISSUE_TEMPLATE/*.yml`, and the chosen form fills a field from the query
 * parameter of the same name.
 */
export function issueReportUrl(version: string, gpu?: { name?: string | null; driverVersion?: string | null } | null): string {
  const query = new URLSearchParams({ version });
  const agent = navigator.userAgent;
  const os = /Windows/.test(agent) ? "Windows" : /Mac OS X|Macintosh/.test(agent) ? "macOS" : /Linux/.test(agent) ? "Linux" : "";
  if (os) query.set("os", os);
  if (gpu?.name) query.set("gpu", gpu.driverVersion ? `${gpu.name}, driver ${gpu.driverVersion}` : gpu.name);
  return `${REPO}/issues/new/choose?${query.toString()}`;
}

export const DONATE = {
  lava: "https://app.lava.top/products/b2b5622d-76aa-4f3f-a551-863974877dc5/46fa7e6f-7a34-4c7c-b171-fab47d03eae0?currency=USD",
  lavaMonthly: "https://app.lava.top/timoncool?tabId=subscriptions",
  boosty: "https://boosty.to/neuro_art",
  dalink: "https://dalink.to/nerual_dreming",
  page: "https://timoncool.github.io/art-studio/donate.html",
};

/** Where to find the author, the same list in every studio; each link is signed "Network · name". */
export const AUTHOR_LINKS: { network: "Telegram" | "X" | "GitHub"; name: string; url: string }[] = [
  { network: "Telegram", name: "@nerual_dreming", url: "https://t.me/nerual_dreming" },
  { network: "Telegram", name: "@neuroport", url: "https://t.me/neuroport" },
  { network: "X", name: "@nerualdreming", url: "https://x.com/nerualdreming" },
  { network: "GitHub", name: "timoncool", url: "https://github.com/timoncool" },
];
