import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, Download, Loader2, Sparkles, TriangleAlert, X } from "lucide-react";
import { named } from "../../lib/a11y";
import type { Example, FileAsk, Version } from "../../lib/catalog";
import { catalog } from "../../lib/catalogClient";
import { useEscapeLayer } from "../../lib/escape";
import { fmtBytes } from "../../lib/format";
import { useCreate } from "../create/createStore";
import { useAssets } from "./assetsStore";
import { exampleLoras, failureView, installCheck, loraCard, primaryFile, searchQuery, type NamedLora } from "./modelsLogic";
import { useModels, type Opened } from "./modelsStore";
import { exampleTarget, installExample, sendToCreate, type ExampleLora } from "./toCreate";

type Found =
  | { state: "looking" }
  | { state: "installed"; asset: string }
  | { state: "found"; ask: FileAsk; sha256: string; label: string; bytes: number; url: string }
  /** The site has the LoRA, but its file needs a person's look first: a key, no stated hash, another base. */
  | { state: "manual"; page: Opened }
  | { state: "absent" }
  | { state: "failed"; why: string | null };

/** Before an example goes to the generator: the LoRAs it names, which of them the library lacks, their size against the free space, and the consent to download them. */
export default function LoraSheet({ source, version, example, free, onClose }: { source: string; version: Version; example: Example; free: number | null; onClose: () => void }) {
  const { t } = useTranslation();
  useEscapeLayer(onClose);
  const titleId = useId();
  const [loras] = useState<NamedLora[]>(() => exampleLoras(example));
  const [found, setFound] = useState<Record<string, Found>>({});
  const assets = useAssets((s) => s.assets);
  const canApply = useCreate((s) => exampleTarget(example, version.family, s.models, s.modelId) !== null);

  useEffect(() => {
    let stale = false;
    const models = useModels.getState();
    const site = models.sources.find((one) => one.id === source);
    const adult = models.adult && !!site?.adult_toggle;
    const look = async (name: string): Promise<Found> => {
      if (!site) return { state: "failed", why: null };
      if (!version.family) return { state: "absent" };
      const page = await catalog.search(searchQuery(site, { text: name, kind: "lora", families: version.family ? [version.family] : [], sort: site.sorts[0], period: "all_time" }, adult, null));
      const card = loraCard(name, page.items);
      if (!card) return { state: "absent" };
      if (card.installed && card.family === version.family) return { state: "installed", asset: card.installed };
      const entry = await catalog.entry(card.source, card.id, adult);
      const own = entry.versions.find((one) => one.family === version.family);
      const file = own ? primaryFile(own.files) : null;
      const opened = { source: card.source, id: card.id };
      if (!own || !file) return { state: "manual", page: opened };
      if (file.installed) return { state: "installed", asset: file.installed };
      const check = installCheck(file, site, null);
      if (!file.sha256 || check.needsKey || check.missing.length > 0) return { state: "manual", page: opened };
      return { state: "found", sha256: file.sha256, bytes: file.bytes, label: `${entry.name} · ${file.name}`, url: entry.url, ask: { source: card.source, entry: entry.id, version: own.id, file: file.name, adult, accept_unverified: false } };
    };
    void (async () => {
      for (const { name } of loras) {
        let result: Found;
        try { result = await look(name); } catch (problem) { result = { state: "failed", why: failureView(problem).text }; }
        if (stale) return;
        setFound((now) => ({ ...now, [name]: result }));
      }
    })();
    return () => { stale = true; };
  }, [loras, source, version.family]);

  const compatible = assets.filter((asset) => version.family !== null && asset.kind === "lora" && asset.family === version.family);
  const rows = loras.map((lora) => {
    const remote = found[lora.name];
    const asset = remote?.state === "found"
      ? compatible.find((one) => one.sha256.toLowerCase() === remote.sha256.toLowerCase())
      : remote?.state === "installed" ? compatible.find((one) => one.id === remote.asset) : loraCard(lora.name, compatible);
    let result: Found = remote ?? { state: "looking" };
    if (asset) result = { state: "installed", asset: asset.id };
    else if (result.state === "installed") result = { state: "absent" };
    return { lora, found: result, asset };
  });
  const installed = rows.flatMap(({ lora, asset }) => asset ? [{ asset, weight: lora.weight }] : []);
  const looking = rows.some((row) => row.found.state === "looking");
  const wanted = rows.flatMap((row) => (row.found.state === "found" ? [row.found] : []));
  const bytes = wanted.reduce((sum, one) => sum + one.bytes, 0);
  const short = free !== null && bytes > free;
  const go = (install: boolean) => {
    if (install) {
      const recipe = rows.flatMap(({ lora, found: one, asset }): ExampleLora[] => {
        if (asset) return [{ asset, weight: lora.weight }];
        return one.state === "found" ? [{ ...one, weight: lora.weight }] : [];
      });
      installExample(example, version.family, recipe);
      if (canApply) useModels.getState().close();
    } else if (sendToCreate(example, version.family, canApply ? installed : [])) {
      useModels.getState().close();
    }
    onClose();
  };
  const openPage = (page: Opened) => {
    onClose();
    void useModels.getState().open(page);
  };

  return (
    <div className="md-key-scrim" onClick={onClose}>
      <div className="md-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId} onClick={(event) => event.stopPropagation()}>
        <div className="md-key-head">
          <span id={titleId} className="md-kick">{t("models.loras.title")}</span>
          <button type="button" className="md-icon" {...named(t("a11y.close"))} onClick={onClose}><X size={16} /></button>
        </div>
        <p className="md-quiet">{t("models.loras.why")}</p>
        <ul className="md-bar-rows">
          {rows.map(({ lora, found: one }) => (
            <li key={lora.name} className="md-bar-row">
              {one.state === "looking" && <Loader2 size={14} className="animate-spin" />}
              {one.state === "installed" && <Check size={14} className="good" />}
              {(one.state === "absent" || one.state === "failed" || one.state === "manual") && <TriangleAlert size={14} className="warn" />}
              {one.state === "found" && <Download size={14} />}
              <span className="md-bar-text">
                <b title={lora.name}>{lora.name}</b>
                <small>
                  {one.state === "looking" && t("models.loras.looking")}
                  {one.state === "installed" && t("setup.installed")}
                  {one.state === "found" && <span className="mono">{fmtBytes(one.bytes)}</span>}
                  {one.state === "manual" && t("models.loras.manual")}
                  {one.state === "absent" && t("models.loras.absent")}
                  {one.state === "failed" && (one.why ?? t("models.error.offline"))}
                </small>
              </span>
              {one.state === "manual" && <button type="button" className="md-btn" onClick={() => openPage(one.page)}>{t("models.own.page")}</button>}
            </li>
          ))}
        </ul>
        {wanted.length > 0 && (
          <p className={`md-quiet mono${short ? " bad" : ""}`}>
            {free === null ? t("downloads.freeUnknown") : short ? t("downloads.noSpace", { need: fmtBytes(bytes), free: fmtBytes(free) }) : `${t("downloads.need", { size: fmtBytes(bytes) })} · ${t("downloads.free", { size: fmtBytes(free) })}`}
          </p>
        )}
        <div className="md-acts end">
          <button type="button" className="md-btn" onClick={onClose}>{t("common.cancel")}</button>
          <button type="button" className={`md-btn${wanted.length === 0 ? " main" : ""}`} disabled={!example.prompt?.trim()} onClick={() => go(false)}>
            <Sparkles size={14} />{t(installed.length > 0 && canApply ? "models.loras.withInstalled" : "models.loras.without")}
          </button>
          {wanted.length > 0 && (
            <button type="button" className="md-btn main" disabled={looking || short} onClick={() => go(true)}>
              <Download size={14} />{t(canApply ? "models.loras.install" : "models.loras.downloadOnly", { count: wanted.length, size: fmtBytes(bytes) })}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
