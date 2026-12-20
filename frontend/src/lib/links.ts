// External links of the studio: the repository, issues, licenses, the author and the support.
const REPO = "https://github.com/timoncool/art-studio";

export const LINKS = {
  repo: REPO,
  issues: `${REPO}/issues`,
  releases: `${REPO}/releases`,
  license: `${REPO}/blob/main/LICENSE`,
  modelLicenses: `${REPO}#license`,
};

export type IssueKind = "bug" | "idea" | "question";
export type ReportGpu = { name?: string | null; driverVersion?: string | null };
const languageOrder = ["en", "ru", "zh", "es", "pt", "fr"];
const forms = { bug: "1-bug", idea: "2-idea", question: "3-question" };

export function issueReportUrl(version: string, gpu: ReportGpu | null | undefined, language: string, kind: IssueKind,
  words: { what: string; steps: string; expected: string }) {
  const index = Math.max(0, languageOrder.indexOf(language.toLowerCase().split("-")[0]));
  const query = new URLSearchParams({ template: (index + 1) + "-" + languageOrder[index] + "-" + forms[kind] + ".yml" });
  if (kind !== "idea") {
    query.set("version", version);
    const agent = navigator.userAgent;
    const os = /Windows/.test(agent) ? "Windows" : /Mac OS X|Macintosh/.test(agent) ? "macOS" : /Linux/.test(agent) ? "Linux" : "";
    if (os) query.set("os", os);
    if (gpu?.name) query.set("gpu", [gpu.name, gpu.driverVersion].filter(Boolean).join(", "));
  }
  const link = () => REPO + "/issues/new?" + query.toString();
  const base = link();
  const mapping = { bug: ["what","steps","expected"], idea: ["problem","idea","examples"], question: ["question"] };
  const text = [words.what, words.steps, words.expected];
  mapping[kind].forEach((id, i) => { if (text[i].trim()) query.set(id, text[i].trim()); });
  const overflow = link().length > 7000;
  return { overflow, url: overflow ? base : link() };
}

export const DONATE = {
  lava: "https://app.lava.top/products/b2b5622d-76aa-4f3f-a551-863974877dc5/46fa7e6f-7a34-4c7c-b171-fab47d03eae0?currency=USD",
  boosty: "https://boosty.to/neuro_art",
  page: "https://timoncool.github.io/art-studio/donate.html",
};

/** Where to find the author, the same list in every studio; each link is signed "Network · name". */
export const AUTHOR_LINKS: { network: "Telegram" | "X" | "GitHub"; name: string; url: string }[] = [
  { network: "Telegram", name: "@nerual_dreming", url: "https://t.me/nerual_dreming" },
  { network: "Telegram", name: "@neuroport", url: "https://t.me/neuroport" },
  { network: "X", name: "@nerualdreming", url: "https://x.com/nerualdreming" },
  { network: "GitHub", name: "timoncool", url: "https://github.com/timoncool" },
];
