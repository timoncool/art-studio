import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, Clock, Folder, FolderOpen, FolderPlus, Layers, Type, WandSparkles, WholeWord } from "lucide-react";
import { useTranslation } from "react-i18next";
import { art } from "../../lib/art";
import { useEscapeLayer } from "../../lib/escape";
import { keyLabel, useKeymap } from "../../lib/keyStore";
import { useCommands } from "../../lib/commands";
import { chooseOutputFolder, getOutputFolder, modes, validFolderName } from "../../lib/outputFolder";
import { useProjects } from "../projects/projectStore";
import "./outputFolder.css";

const icons = { auto: WandSparkles, month: Clock, model: Layers, word: Type, words: WholeWord };
const choices = ["auto", ...modes] as const;

export default function OutputFolderMenu() {
  const { t } = useTranslation();
  const [value, setValue] = useState(getOutputFolder);
  const open = useProjects(s => s.switcher);
  const [query, setQuery] = useState("");
  const [names, setNames] = useState<string[]>([]);
  const [failed, setFailed] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const previous = useRef<HTMLElement | null>(null);
  useKeymap();
  const keys = keyLabel("projects");
  const label = value?.startsWith("name:") ? value.slice(5) : t(`outputFolder.${modes.find(m => m === value) ?? "auto"}`);
  const show = (switcher: boolean) => useProjects.getState().set({ switcher });
  const close = (focus = true) => {
    show(false);
    if (focus) (previous.current?.isConnected ? previous.current : trigger.current)?.focus();
    setQuery("");
  };
  useEscapeLayer(() => close(), open);
  useCommands("folders", [
    { id: "output-folder", label: t("outputFolder.title"), group: t("rail.create"), run: () => show(true) },
  ]);
  useEffect(() => {
    if (!open) return;
    let active = true;
    previous.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    box.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus();
    void art.workFolders().then(reply => {
      if (active) { setNames(reply.folders); setFailed(false); }
    }).catch(() => { if (active) setFailed(true); });
    const outside = (event: Event) => {
      if (!box.current?.contains(event.target as Node)) {
        show(false);
        setQuery("");
      }
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside);
    return () => {
      active = false;
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside);
    };
  }, [open]);
  const select = (next?: string) => {
    chooseOutputFolder(next);
    setValue(next);
    close();
  };
  const name = query.trim();
  const valid = validFolderName(name);
  const custom = value?.startsWith("name:") ? value.slice(5) : null;
  const visible = [...new Set(custom ? [custom, ...names] : names)]
    .filter(n => n.toLowerCase().includes(name.toLowerCase()));
  const exact = visible.find(n => n === name);
  return <div ref={box} className="out-folder">
    <button ref={trigger} type="button" className="pj-chip" data-active={!!value}
      aria-expanded={open} aria-haspopup="dialog" aria-label={t("outputFolder.title") + ": " + label}
      title={t("outputFolder.title") + ": " + label + " · " + keys}
      onClick={() => open ? close() : show(true)}>
      {value ? <FolderOpen size={15} /> : <Folder size={15} />}
      <span className="pj-chip-name">{label}</span><ChevronDown size={13}/>
    </button>
    {open && <div role="dialog" aria-label={t("outputFolder.title")} className="out-picker"
      onKeyDown={event => {
        if (!["ArrowDown", "ArrowUp"].includes(event.key)) return;
        const options = [...event.currentTarget.querySelectorAll<HTMLElement>("button:not(:disabled), input")];
        const index = options.indexOf(document.activeElement as HTMLElement);
        event.preventDefault();
        event.stopPropagation();
        options[(index + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length]?.focus();
      }}>
      <h3>{t("outputFolder.title")}</h3>
      {choices.map(mode => {
        const Icon = icons[mode];
        const active = (value ?? "auto") === mode;
        return <button type="button" key={mode} aria-pressed={active}
          onClick={() => select(mode === "auto" ? undefined : mode)}>
          <Icon size={15}/><span>{t(`outputFolder.${mode}`)}</span>
          {mode === "auto" && <small>{t("outputFolder.day")}</small>}
          {active && <Check size={15}/>}
        </button>;
      })}
      <h3>{t("outputFolder.session")}</h3>
      <form onSubmit={event => { event.preventDefault(); if (valid) select("name:" + (exact ?? name)); }}>
        <input aria-label={t("outputFolder.name")} placeholder={t("outputFolder.name")} value={query}
          aria-invalid={!!name && !valid} onChange={event => setQuery(event.target.value)} />
        <button type="submit" disabled={!valid} title={t("outputFolder.use")} aria-label={t("outputFolder.use")}>
          {exact ? <Check size={16}/> : <FolderPlus size={16}/>}
        </button>
      </form>
      {!!name && !valid && <p role="alert">{t("outputFolder.invalid")}</p>}
      {failed && <p role="status">{t("outputFolder.failed")}</p>}
      {visible.length > 0 && <div className="out-names">
        {visible.map(n => <button type="button" title={n} key={n} aria-pressed={n === custom} onClick={() => select("name:" + n)}>
          <Folder size={14}/><span>{n}</span>{n === custom && <Check size={15}/>}
        </button>)}
      </div>}
    </div>}
  </div>;
}
