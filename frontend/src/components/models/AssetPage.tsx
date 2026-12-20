import RichText from "../RichText";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ExternalLink, FileSearch, ShieldAlert, ShieldCheck, Sparkles, Trash2, TriangleAlert, X } from "lucide-react";
import { api } from "../../lib/api";
import { named } from "../../lib/a11y";
import type { Asset, KeptExample, Media } from "../../lib/catalog";
import { catalog } from "../../lib/catalogClient";
import { useStore } from "../../store";
import { useCreate } from "../create/createStore";
import { askPromptFocus } from "../create/promptFocus";
import { useEscapeLayer } from "../../lib/escape";
import { activationWords } from "../../lib/catalog";
import { fmtBytes } from "../../lib/format";
import { exampleFacts } from "./exampleFacts";
import ExampleGenerate from "./ExampleGenerate";
import Lightbox from "../viewer/Lightbox";
import type { LightboxItem } from "../viewer/lightboxLogic";
import { useAssets } from "./assetsStore";
import Cover from "./Cover";
import { baseWord, blurRadius, exampleRecipe, type Family } from "./modelsLogic";
import { useModels } from "./modelsStore";
import { addToPrompt, sendToCreate } from "./toCreate";

const EXAMPLE_TILE = 220;
const HASH_SHOWN = 16;

const triggerKey = (word: string) => word.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, "").toLowerCase().replace(/\u03c2/g, "\u03c3");

const mediaOf = (asset: Asset, example: KeptExample): Media => ({
  url: catalog.exampleUrl(asset.id, example.n, true), preview_url: catalog.exampleUrl(asset.id, example.n), width: example.width, height: example.height, kind: "image", adult_level: example.adult_level,
});

/** An installed file's page: what it is, where it lies and came from, its trigger words and the examples kept on the disk with it. */
export default function AssetPage({ asset, families }: { asset: Asset; families: Family[] }) {
  const { t, i18n } = useTranslation();
  const adult = useModels((s) => s.adult);
  const close = () => useAssets.getState().open(null);
  const id = asset.kind === "checkpoint" && asset.verified ? "checkpoint-" + asset.sha256.toLowerCase() : null;
  const checkpoint = useCreate(s => id && s.models.find(m => m.id === id && m.place === "local" && !m.unavailable));
  const models = useCreate(s => s.models);
  const bases = models.filter(m => m.place === "local" && m.engine === "sdcpp" && !m.unavailable && m.id === m.family);
  const [savingBase, setSavingBase] = useState(false);
  const [baseError, setBaseError] = useState("");
  const changeBase = async (family: string) => {
    if (!id || savingBase) return;
    setSavingBase(true);
    setBaseError("");
    try {
      await api.setSelection(id, family);
      await useCreate.getState().load();
    } catch (error) {
      setBaseError(String(error));
    } finally {
      setSavingBase(false);
    }
  };
  const chooseCheckpoint = () => {
    if (!checkpoint || !useCreate.getState().models.includes(checkpoint)) return;
    useCreate.getState().set({ modelId: checkpoint.id });
    close();
    askPromptFocus();
    useStore.getState().setSection("create");
  };
  useEscapeLayer(close, true, false);
  const sheet = useRef<HTMLElement>(null);
  const [viewing, setViewing] = useState<string | null>(null);
  const [added, setAdded] = useState(false);
  useEffect(() => {
    sheet.current?.focus();
    const id = asset.id;
    return () => { document.querySelector<HTMLElement>(`[data-tile="${CSS.escape(`asset:${id}`)}"]`)?.focus(); };
  }, [asset.id]);

  const description = asset.description?.trim() ?? "";
  const shown: LightboxItem[] = useMemo(
    () => asset.examples.filter((example) => blurRadius(example.adult_level, EXAMPLE_TILE, adult) === 0).map((example) => ({
      id: String(example.n), prompt: example.prompt ?? "", width: example.width ?? 0, height: example.height ?? 0,
      ...exampleFacts(example.params),
      remote: { file: catalog.exampleUrl(asset.id, example.n, true), thumb: catalog.exampleUrl(asset.id, example.n) },
    })),
    [asset, adult],
  );
  const base = baseWord(asset, families);
  const words = activationWords(asset.triggers);
  const exactCounts = new Map<string, number>();
  const normalizedCounts = new Map<string, number>();
  for (const { word, count } of asset.header?.tags ?? []) {
    if (!Number.isInteger(count) || count <= 0) continue;
    const key = triggerKey(word);
    if (!exactCounts.has(word)) exactCounts.set(word, count);
    if (!normalizedCounts.has(key)) normalizedCounts.set(key, count);
  }
  const frequencyFormat = new Intl.NumberFormat(i18n.language);
  const date = asset.installed_at === null ? null : new Intl.DateTimeFormat(i18n.language, { dateStyle: "medium" }).format(asset.installed_at * 1000);
  const { origin } = asset;
  const toSite = () => {
    if (!origin) return;
    close();
    void useModels.getState().open({ source: origin.source, id: origin.entry });
  };
  const toCreate = (example: KeptExample) => {
    if (!sendToCreate(example, asset.family)) return;
    close();
  };

  return (
    <>
      <div className="md-scrim" onClick={close} />
      <aside ref={sheet} className="md-sheet" role="dialog" aria-label={asset.name} tabIndex={-1}>
        <header className="md-sheet-head">
          <div className="md-sheet-title">
            <b>{asset.name}</b>
            <span className="md-chips">
              <span className="md-chip" title={asset.sub_kind ?? undefined}>{t(`models.kind.${asset.kind}`)}</span>
              {base && <span className="md-chip">{base}</span>}
              <span className="md-chip good">{t("setup.installed")}</span>
            </span>
          </div>
          {origin && <button type="button" className="md-btn" onClick={toSite}><FileSearch size={14} />{t("models.own.page")}</button>}
          {origin && <a className="md-btn" href={origin.url} target="_blank" rel="noreferrer"><ExternalLink size={14} />{t("models.openSite")}</a>}
          <button type="button" className="md-icon" {...named(t("a11y.close"))} onClick={close}><X size={18} /></button>
        </header>
        <div className="md-cols">
          <div className="md-left">
            {asset.kind === "checkpoint" && <section className="md-block">
              {id && bases.length > 0 && <>
                <label className="flex items-center gap-2">
                  <span className="md-kick">{t("models.checkpointFamily")}</span>
                  <select aria-describedby="checkpoint-warning" className="min-w-0 flex-1" disabled={savingBase}
                    value={checkpoint && checkpoint.family !== asset.family ? checkpoint.family : "auto"} onChange={e => void changeBase(e.target.value)}>
                    <option value="auto">{t("models.checkpointAuto")}{asset.family && " · " + (bases.find(m => m.id === asset.family)?.name ?? asset.family)}</option>
                    {bases.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
                  </select>
                </label>
                <p id="checkpoint-warning" className="flex items-start gap-2 text-xs leading-relaxed">
                  <TriangleAlert size={15} className="mt-0.5 shrink-0 text-[var(--color-warn)]" aria-hidden="true" />
                  {t("models.checkpointWarning")}
                </p>
                {baseError && <p role="alert">{baseError}</p>}
              </>}
              {checkpoint && !savingBase
                ? <button type="button" className="md-btn" onClick={chooseCheckpoint}><Sparkles size={14} />{t("models.toCreate")}</button>
                : (!id || !bases.length) && <p className="md-quiet">{t("models.checkpointOffline")}</p>}
            </section>}
            {description && (
              <section className="md-block">
                <span className="md-kick">{t("models.page.description")}</span>
                <RichText className="md-desc" text={description} />
              </section>
            )}
            <section className="md-block">
              <span className="md-kick">{t("models.page.examples")}</span>
              {asset.examples.length === 0 && <p className="md-quiet">{t("models.own.noExamples")}</p>}
              <div className="md-gallery">
                {asset.examples.map((example) => {
                  const viewable = shown.some((item) => item.id === String(example.n));
                  const usable = exampleRecipe(example, null) !== null;
                  return (
                    <figure key={example.n} className="md-example">
                      <button type="button" className="md-example-pic" disabled={!viewable} aria-label={example.prompt || t("viewer.open")} title={viewable ? t("viewer.open") : undefined}
                        onClick={() => setViewing(String(example.n))}>
                        <Cover media={mediaOf(asset, example)} blur={blurRadius(example.adult_level, EXAMPLE_TILE, adult)} label={asset.name} />
                      </button>
                      {(example.prompt || usable) && (
                        <figcaption>
                          {example.prompt && <p className="md-prompt" title={example.prompt}>{example.prompt}</p>}
                          {usable && <button type="button" className="md-btn" onClick={() => toCreate(example)}><Sparkles size={14} />{t("models.toCreate")}</button>}
                        </figcaption>
                      )}
                    </figure>
                  );
                })}
              </div>
            </section>
          </div>
          <div className="md-right">
            <section className="md-block">
              <span className="md-kick">{t("models.own.file")}</span>
              <div className="md-file">
                <span className="md-file-text">
                  <b className="mono" title={asset.file}>{asset.file}</b>
                  <small>
                    <span className="mono">{fmtBytes(asset.bytes)}</span>
                    {date && <span>{date}</span>}
                    {asset.sha256 && <span className="mono" title={asset.sha256}>{asset.sha256.slice(0, HASH_SHOWN)}</span>}
                  </small>
                  {!asset.read_only && <small className={asset.verified ? "good" : "warn"}>
                    {asset.verified ? <ShieldCheck size={12} /> : <ShieldAlert size={12} />}{asset.verified ? t("models.own.verified") : t("models.own.unverified")}
                  </small>}
                  {asset.copies.length > 0 && <small title={asset.copies.join("\n")}>{t("models.own.copies", { count: asset.copies.length })}</small>}
                </span>
              </div>
              {asset.problems.map((problem) => <p key={problem} className="md-missing"><TriangleAlert size={14} />{problem}</p>)}
            </section>
            <section className="md-block">
              <span className="md-kick">{t("models.own.sets")}</span>
              {asset.used_by && asset.used_by.length > 0 ? (
                <div className="md-chips">
                  {asset.used_by.map(({ id, name }) => <span key={id} className="md-chip">{name}</span>)}
                </div>
              ) : (
                <p className="md-quiet">{t(asset.used_by == null ? "create.unavailable.other" : "pluginRegistry.scopeNone")}</p>
              )}
            </section>
            {words.length > 0 && (
              <section className="md-block">
                <span className="md-kick">{t("models.page.triggers")}</span>
                <div className="md-words">
                  {words.map((word) => {
                    const count = exactCounts.get(word) ?? normalizedCounts.get(triggerKey(word));
                    const frequency = count === undefined ? null : frequencyFormat.format(count);
                    return (
                      <button key={word} type="button" className="md-pick" aria-label={word} onClick={() => { addToPrompt([word]); setAdded(true); }}>
                        {word}{frequency !== null && <small> ({frequency})</small>}
                      </button>
                    );
                  })}
                </div>
                <div className="md-acts">
                  <button type="button" className="md-btn" onClick={() => { addToPrompt(words); setAdded(true); }}>{t("models.page.allToPrompt")}</button>
                  {added && <span className="md-quiet" role="status">{t("models.page.addedToPrompt")}</span>}
                </div>
              </section>
            )}
            {!asset.read_only && (
              <section className="md-block">
                <button type="button" className="md-btn danger" onClick={() => useAssets.getState().askDelete([asset])}><Trash2 size={14} />{t("models.delete.ask", { size: fmtBytes(asset.bytes) })}</button>
              </section>
            )}
          </div>
        </div>
        {viewing !== null && <Lightbox items={shown} currentId={viewing} onChange={setViewing} onClose={() => setViewing(null)}
          actions={item => {
            const example = asset.examples.find(one => String(one.n) === item.id);
            return example && <ExampleGenerate example={example} family={asset.family}
              checkpoint={asset.kind === "checkpoint" ? asset.name : null} close={close} />;
          }} />}
      </aside>
    </>
  );
}
