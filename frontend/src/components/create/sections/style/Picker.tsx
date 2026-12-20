import PromptVoice from "../../../voice/PromptVoice";
import { useMemo, useRef, useState, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { Download, FilePlus2, ImagePlus, Palette, Pencil, Plus, Search, Star, Upload, X } from "lucide-react";
import onlinePacks from "../../../../data/online-packs.json";
import { art, type PromptStyle } from "../../../../lib/art";
import { useCreate } from "../../createStore";
import { shownOf } from "../../taskViews";
import FaultNote from "../../prompt/FaultNote";
import { faultOf, type Fault } from "../../prompt/faults";
import { useVariants } from "../../prompt/variantsStore";
import Popover from "../../prompt/Popover";
import { useAway } from "../../prompt/useAway";
import Editor from "./Editor";
import { coverState, listed, toRender } from "./logic";
import { saveText } from "./save";
import { useStyle } from "./store";
import "./style.css";

const STYLE_PACKS = onlinePacks.styles;

function Card({ style, order, model, onEdit, onFavorite }: { style: PromptStyle; order: number; model: string | undefined; onEdit: () => void; onFavorite: () => void }) {
  const { t } = useTranslation();
  const state = coverState(style, model);
  const revision = useStyle((s) => s.covers[style.id] ?? 0);
  const on = order > 0;
  return (
    <li className={`st-card${on ? " on" : ""}`}>
      <button type="button" className="st-pick" aria-pressed={on} onClick={() => useStyle.getState().toggle(style.id)}>
        <span className="st-cover">
          {state === "ready" ? <img src={art.styleCoverUrl(style, revision)} alt="" loading="lazy" draggable={false} /> : <Palette size={22} aria-hidden="true" />}
          {on && <span className="st-order mono">{order}</span>}
        </span>
        <span className="st-name">{style.name}</span>
        <small className={`st-state${state === "failed" ? " bad" : ""}`}>{state === "ready" ? "" : t(`prompts.style.cover.${state}`)}</small>
      </button>
      <span className="st-side">
        <button type="button" className={`cr-icon${style.favorite ? " on" : ""}`} aria-pressed={style.favorite} title={t("prompts.style.favorite")} aria-label={t("prompts.style.favorite")}
          onClick={onFavorite}><Star size={14} /></button>
        {!style.builtin && <button type="button" className="cr-icon" title={t("prompts.style.edit")} aria-label={t("prompts.style.edit")} onClick={onEdit}><Pencil size={14} /></button>}
      </span>
    </li>
  );
}

/** The styles as cards with the picture each is shown by; a press puts the style on or takes it off, the numbers are the order they wrap the prompt in. */
export default function Picker({ anchor, onClose }: { anchor: RefObject<HTMLElement | null>; onClose: () => void }) {
  const { t } = useTranslation();
  const { list, chosen: activeStyles, paused, phase, error, renderError, queuing, subject } = useStyle();
  const chosen = paused ?? activeStyles;
  const model = useCreate((s) => s.models.find((card) => card.id === s.modelId));
  const work = useCreate((s) => shownOf(s).unit?.work ?? null);
  const [text, setText] = useState("");
  const [liked, setLiked] = useState(false);
  const [editing, setEditing] = useState<PromptStyle | "new" | null>(null);
  const [path, setPath] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const [fault, setFault] = useState<Fault | null>(null);
  useAway(anchor, ".st-pop", onClose);
  const shown = useMemo(() => listed(list, text, liked), [list, text, liked]);
  const pending = toRender(list, model?.id, subject.trim() || undefined).length;
  const rendering = list.filter((style) => style.preview_job).length;
  const renderPreviews = (all = false) => {
    if (model) void useStyle.getState().render(model.id, all, () => useCreate.getState().modelId);
  };
  const last = useRef<(() => Promise<string | null>) | null>(null);
  const run = async (work: () => Promise<string | null>) => {
    last.current = work;
    setFault(null);
    setNote(null);
    try {
      setNote(await work());
      await useStyle.getState().load();
    } catch (problem) {
      setFault(faultOf(problem));
    }
  };
  const fromPicture = () => run(async () => {
    if (!work) return null;
    const made = await art.createStyle({ name: t("prompts.style.fromPictureName", { id: work.slice(0, 8) }), from_work: work });
    useStyle.getState().toggle(made.id);
    return t("prompts.style.fromPictureDone", { name: made.name });
  });
  const importFile = (overrideUrl?: string) => run(async () => {
    const raw = (overrideUrl ?? path).trim();
    const isUrl = /^https?:\/\//i.test(raw);
    const report = await art.importStyles(isUrl ? { url: raw } : raw);
    useVariants.getState().retry();
    return t("prompts.style.imported", { created: report.created.length, skipped: report.skipped.length, failed: report.failed.length });
  });
  const exportAs = (format: "csv" | "json") => run(async () => {
    const made = await art.exportStyles(format);
    saveText(`styles.${format}`, made.text, format === "csv" ? "text/csv" : "application/json");
    return t("prompts.style.exported", { n: made.count });
  });
  return (
    <Popover anchor={anchor} className="pf-guide st-pop" role="dialog" label={t("create.prompt.styles")} align="right" focus>
      <div className="pf-head">
        <h3>{t("create.prompt.styles")}</h3>
        <button type="button" className="cr-icon" title={t("a11y.close")} aria-label={t("a11y.close")} onClick={onClose}><X size={16} /></button>
      </div>
      {editing ? (
        <Editor key={editing === "new" ? "new" : editing.id} style={editing === "new" ? null : editing} onDone={() => setEditing(null)} />
      ) : (
        <>
          <div className="st-bar">
            <label className="st-search"><Search size={14} aria-hidden="true" />
              <input className="cr-input" value={text} placeholder={t("prompts.style.search")} aria-label={t("prompts.style.search")} onChange={(event) => setText(event.target.value)} />
            </label>
            <button type="button" className={`cr-chip cr-small${liked ? " on" : ""}`} aria-pressed={liked} onClick={() => setLiked(!liked)}><Star size={14} />{t("prompts.style.likedOnly")}</button>
          </div>
          {phase === "error" && error && (
            <FaultNote fault={error} what={t("prompts.style.loadFailed", { detail: error.detail })} why={t("prompts.fix.other")}
              action={{ label: t("create.prompt.retry"), run: () => void useStyle.getState().load() }} />
          )}
          {phase !== "error" && list.length === 0 && <p className="st-muted" aria-busy={phase !== "ready"}>{phase === "ready" ? t("prompts.style.none") : t("prompts.style.loading")}</p>}
          {list.length > 0 && shown.length === 0 && (
            <p className="st-muted">
              {liked && text.trim() === "" ? t("prompts.style.noLiked") : t("prompts.style.nothing", { text })}
              <button type="button" className="cr-chip cr-small" onClick={() => { setText(""); setLiked(false); }}>{t("models.resetFilters")}</button>
            </p>
          )}
          <ul className="st-grid" aria-label={t("create.prompt.styles")}>
            {shown.map((style) => <Card key={style.id} style={style} order={chosen.indexOf(style.id) + 1} model={model?.id} onEdit={() => setEditing(style)}
              onFavorite={() => void run(async () => { await art.updateStyle(style.id, { favorite: !style.favorite }); return null; })} />)}
          </ul>
          <div className="st-acts">
            <button type="button" className="cr-chip cr-small" disabled={!model || pending === 0 || queuing} title={model ? t("prompts.style.renderHint", { model: model.name }) : t("create.noModel")}
              onClick={() => renderPreviews()}><ImagePlus size={14} />{t("prompts.style.render", { n: pending })}</button>
            <button type="button" className="cr-chip cr-small" disabled={!model || list.length === 0 || queuing} onClick={() => renderPreviews(true)}>
              <ImagePlus size={14} />{t("prompts.style.renderAll", { n: list.length })}</button>
            {rendering > 0 && <span className="st-muted" role="status">{t("prompts.style.rendering", { n: rendering })}</span>}
            <button type="button" className="cr-chip cr-small" onClick={() => setEditing("new")}><Plus size={14} />{t("prompts.style.new")}</button>
            <button type="button" className="cr-chip cr-small" disabled={!work} title={work ? undefined : t("prompts.style.fromPictureNone")} onClick={() => void fromPicture()}><FilePlus2 size={14} />{t("prompts.style.fromPicture")}</button>
            <button type="button" className="cr-chip cr-small" disabled={chosen.length === 0} onClick={() => useStyle.getState().clear()}>{t("prompts.style.clear")}</button>
          </div>
          {renderError && (
            <FaultNote fault={renderError} what={t("prompts.style.renderFailed", { detail: renderError.detail })} why={t("prompts.fix.other")}
              action={model ? { label: t("create.prompt.retry"), run: () => renderPreviews() } : undefined} />
          )}
          <div className="flex items-end gap-2">
            <label className="st-subject min-w-0 flex-1">{t("prompts.style.subject")}
              <input className="cr-input" value={subject} placeholder={t("prompts.style.subjectPlaceholder")} onChange={(event) => useStyle.getState().setSubject(event.target.value)} />
            </label>
            <PromptVoice fieldKey="style:subject" label={t("prompts.style.subject")} value={subject}
              onChange={next => useStyle.getState().setSubject(next)} disabled={queuing} />
          </div>
          <div className="st-import">
            <input className="cr-input mono" value={path} placeholder={t("prompts.style.importUrlOrPathPlaceholder")} aria-label={t("prompts.style.importUrlOrPathPlaceholder")} onChange={(event) => setPath(event.target.value)} />
            <button type="button" className="cr-chip cr-small" disabled={path.trim() === ""} onClick={() => void importFile()}><Upload size={14} />{t("prompts.style.import")}</button>
          </div>
          <div className="st-acts">
            <span className="st-muted">{t("prompts.style.packsTitle")}:</span>
            {STYLE_PACKS.map((pack) => (
              <button key={pack.url} type="button" className="cr-chip cr-small" onClick={() => void importFile(pack.url)}>
                <Download size={14} />{pack.label}
              </button>
            ))}
          </div>
          <div className="st-acts">
            {(["csv", "json"] as const).map((format) => (
              <button key={format} type="button" className="cr-chip cr-small" onClick={() => void exportAs(format)}><Download size={14} />{t(`prompts.style.export_${format}`)}</button>
            ))}
          </div>
          {note && <p className="st-muted" role="status">{note}</p>}
          {fault && <FaultNote fault={fault} action={{ label: t("create.prompt.retry"), run: () => { if (last.current) void run(last.current); } }} />}
        </>
      )}
    </Popover>
  );
}
