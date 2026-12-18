import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { AtSign, Bug, CodeXml, ExternalLink, Send, type LucideIcon } from "lucide-react";
import { api, type GpuReport } from "../../lib/api";
import { AUTHOR_LINKS, DONATE, LINKS, issueReportUrl } from "../../lib/links";

const ICONS: Record<(typeof AUTHOR_LINKS)[number]["network"], LucideIcon> = { Telegram: Send, X: AtSign, GitHub: CodeXml };

const button = "inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-2)] text-[12px] text-[var(--color-text)] hover:border-[var(--color-accent)] transition-colors";
const heading = "flex items-baseline gap-2 text-[11px] uppercase tracking-[0.14em] text-[var(--color-muted)]";
const block = "space-y-2 border-t border-[var(--color-border)] pt-4 first:border-t-0 first:pt-0";

// The studio, the author and the support of the author: the same three blocks in the help window and in Settings.
export default function AboutBlocks({ prefix = "" }: { prefix?: string } = {}) {
  const { t, i18n } = useTranslation();
  const [gpu, setGpu] = useState<GpuReport | null>(null);
  const supportPage = new URL(DONATE.page);
  supportPage.searchParams.set("from", "app");
  supportPage.searchParams.set("lang", (i18n.resolvedLanguage ?? i18n.language).split("-")[0]);
  useEffect(() => {
    api.setupStatus().then((status) => setGpu(status.gpu), (e: unknown) => console.error("[ERROR] the report link goes without the graphics card:", e));
  }, []);

  return (
    <div className="space-y-4">
      <section aria-labelledby={prefix + "about-studio"} className={block}>
        <h4 id={prefix + "about-studio"} className={heading}>
          {t("app.name")}
          <span className="mono normal-case tracking-normal">v{__APP_VERSION__}</span>
        </h4>
        <p className="text-[13px] leading-5 text-[var(--color-muted)]">{t("app.tagline")}</p>
        <div className="flex flex-wrap gap-2">
          <a href={issueReportUrl(__APP_VERSION__, gpu)} target="_blank" rel="noreferrer" className={button}><Bug size={13} aria-hidden="true" />{t("prefs.issues")}</a>
          <a href={LINKS.repo} target="_blank" rel="noreferrer" className={button}><CodeXml size={13} aria-hidden="true" />GitHub</a>
        </div>
      </section>

      <section aria-labelledby={prefix + "about-author"} className={block}>
        <h4 id={prefix + "about-author"} className={heading}>
          {t("help.authorTitle")}
          <span className="normal-case tracking-normal font-medium text-[13px] text-[var(--color-text)]">Nerual Dreming</span>
        </h4>
        <p className="text-[13px] leading-5 text-[var(--color-muted)]">{t("help.authorLede")}</p>
        <div className="flex flex-wrap gap-2">
          {AUTHOR_LINKS.map((link) => {
            const Icon = ICONS[link.network];
            return (
              <a key={link.url} href={link.url} target="_blank" rel="noreferrer" className={button}>
                <Icon size={13} aria-hidden="true" />
                <span>{link.network} · {link.name}</span>
              </a>
            );
          })}
        </div>
      </section>

      <section aria-labelledby={prefix + "about-support"} className={block}>
        <h4 id={prefix + "about-support"} className={heading}>{t("help.donateTitle")}</h4>
        <p className="text-[13px] leading-5 text-[var(--color-muted)]">{t("help.supportLine")}</p>
        <div className="grid gap-2.5 [grid-template-columns:repeat(auto-fit,minmax(min(100%,16rem),1fr))]">
          {[
            { href: DONATE.lava, title: t("help.supportAnyCountry"), frequency: t("help.supportAnyCountryDetail"), currencies: "RUB · USD · EUR", methods: t("help.supportAnyCountryMethods") },
            { href: DONATE.boosty, title: t("help.supportCis"), frequency: t("help.supportCisDetail"), currencies: null, methods: t("help.supportCisMethods") },
          ].map((item) => (
            <a key={item.href} href={item.href} target="_blank" rel="noopener noreferrer"
              className="block rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-2)] p-3 text-[13px] leading-5 text-[var(--color-muted)] transition-colors hover:border-[var(--color-accent)] focus-visible:outline-2 focus-visible:outline-offset-2">
              <span className="flex items-start justify-between gap-2 font-semibold text-[var(--color-text)]">
                {item.title}<ExternalLink size={14} aria-hidden="true" className="mt-0.5 shrink-0" />
              </span>
              <span className="mt-1 block font-medium text-[var(--color-text)]">{item.frequency}</span>
              {item.currencies && <span className="block">{item.currencies}</span>}
              <span className="mt-1 block">{item.methods.split(/(Apple Pay|Diners Club|MB WAY|iDEAL \/ Wero|Visa \/ Mastercard)/).map((part, i) =>
                i % 2 ? <span key={i} className="whitespace-nowrap">{part}</span> : part)}</span>
            </a>
          ))}
        </div>
        <a href={supportPage.href} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-9 items-center gap-1.5 text-[13px] font-medium underline underline-offset-4">
          {t("help.supportPageButton")}<ExternalLink size={13} aria-hidden="true" />
        </a>
        <p className="text-[13px] leading-5 text-[var(--color-muted)]">{t("help.supportThanks")}</p>
      </section>
    </div>
  );
}
