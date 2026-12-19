import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import "../create/launch-feedback.css";
import { useTranslation } from "react-i18next";
import { ArrowRight, Box, Images, Pin, Sparkles, TriangleAlert, Workflow, X, type LucideIcon } from "lucide-react";
import { named } from "../../lib/a11y";
import { api, SELECTION_CHANGED, slot } from "../../lib/api";
import { codedText } from "../../lib/errorText";
import { pressed } from "../../lib/keyStore";
import { SETTINGS_CHANGED } from "../../lib/mcpBridge";
import type { ProjectSummary } from "../../lib/projectsApi";
import { useStore, type Section } from "../../store";
import { useCreate } from "../create/createStore";
import { useFeed } from "../create/feedStore";
import { ProblemList, RouteLine } from "../create/LaunchButton";
import PromptBlock from "../create/prompt/PromptBlock";
import ReferencesHost, { ReferenceButton } from "../create/sections/references/Host";
import VoiceMicButton from "../create/VoiceMicButton";
import { useVoiceStore } from "../../lib/voiceApi";
import { sceneEdit } from "../create/prompt/sceneEdit";
import { useLaunch } from "../create/useLaunch";
import { usePlanAsk } from "../create/usePlanAsk";
import { continueCards, modeKicker, ringOf } from "../projects/projectsLogic";
import { dayOf, useCover } from "../projects/cover";
import CoverPicture from "../projects/CoverPicture";
import ProjectsPage from "../projects/ProjectsPage";
import { useProjects } from "../projects/projectStore";
import { Ring } from "../projects/ProjectSwitcher";
import EmptyLibrary from "./EmptyLibrary";
import "../create/create.css";
import "../projects/projects.css";

const SAMPLES = ["e1", "e2", "e3"] as const;
// the pictures of the first-day samples, by name: `src/assets/samples/e1.webp`, `e2.webp`, `e3.webp`
const SAMPLE_PICTURES = import.meta.glob<string>("../../assets/samples/*.webp", { eager: true, query: "?url", import: "default" });
const pictureOf = (id: string): string | undefined => SAMPLE_PICTURES[`../../assets/samples/${id}.webp`];

type Start = { id: Section; Icon: LucideIcon };
const STARTS: Start[] = [
  { id: "create", Icon: Sparkles },
  { id: "models", Icon: Box },
  { id: "library", Icon: Images },
  { id: "scenarios", Icon: Workflow },
];

function ContinueCard({ project, first }: { project: ProjectSummary; first: boolean }) {
  const { t, i18n } = useTranslation();
  const tasks = useCreate((s) => s.tasks);
  const setSection = useStore((s) => s.setSection);
  const cover = useCover(project.id, true, project.running);
  const open = () => void useProjects.getState().open(project.id).then((opened) => { if (opened) setSection("create"); });
  return (
    <li className={`hm-card${first ? " first" : ""}`}>
      <button type="button" onClick={open} aria-label={t(first ? "home.continueNamed" : "projects.openNamed", { name: project.name })}>
        <span className="hm-card-cover">
          <CoverPicture cover={cover} />
          {project.running > 0 && <span className="hm-card-ring"><Ring pct={ringOf(project.id, tasks)} label={t("projects.running", { count: project.running })} /></span>}
        </span>
        {first && <span className="hm-card-first">{t("home.continueHere")}</span>}
        <b>{project.pinned && <Pin size={12} aria-hidden="true" />}{project.name}</b>
        <small>{t(`projects.groups.${project.group}`)} · {dayOf(project.opened_at, i18n.language)}</small>
      </button>
    </li>
  );
}

function HomeStart() {
  const { t } = useTranslation();
  const prompt = useCreate((s) => s.prompt);
  const set = useCreate((s) => s.set);
  const loaded = useCreate((s) => s.loaded);
  const loadError = useCreate((s) => s.loadError);
  const models = useCreate((s) => s.models);
  const model = useCreate((s) => s.models.find((card) => card.id === s.modelId));
  const submitting = useCreate((s) => s.submitting);
  const submitError = useCreate((s) => s.submitError);
  const busy = useCreate((s) => s.tasks.some((task) => task.units.some((unit) => unit.status === "queued" || unit.status === "running")));
  const projects = useProjects((s) => s.projects);
  const resume = useProjects((s) => s.resume);
  const listed = useProjects((s) => s.listed);
  const listError = useProjects((s) => s.listError);
  const unopened = useProjects((s) => s.unopened);
  const setSection = useStore((s) => s.setSection);
  const box = useRef<HTMLTextAreaElement>(null);
  const [field, setField] = useState<HTMLTextAreaElement | null>(null);
  const launchButton = useRef<HTMLButtonElement>(null);
  const [shaking, setShaking] = useState(false);
  const [starting, setStarting] = useState(false);
  const posting = useRef(false);
  const started = useRef<string | null>(null);
  const [runMode, setRunMode] = useState<string | undefined>(undefined);
  const [modeError, setModeError] = useState<string | null>(null);
  const [modeAsk, setModeAsk] = useState(0);
  useEffect(() => {
    // a mode works on the picture of the Create screen; Home starts from words
    useCreate.getState().setMode(null);
    void useCreate.getState().load();
    void useProjects.getState().refresh();
  }, []);
  useEffect(() => {
    let live = true;
    const read = () => api.engineSettings()
      .then((settings) => { if (live) { setRunMode(slot(settings.selection, "run_mode") ?? "local"); setModeError(null); } })
      .catch((problem: unknown) => { if (live) setModeError(codedText(problem)); });
    void read();
    window.addEventListener(SELECTION_CHANGED, read);
    window.addEventListener(SETTINGS_CHANGED, read);
    return () => {
      live = false;
      window.removeEventListener(SELECTION_CHANGED, read);
      window.removeEventListener(SETTINGS_CHANGED, read);
    };
  }, [modeAsk]);
  usePlanAsk();
  const launch = useLaunch({ model, task: null, busy, focusPrompt: () => box.current?.focus(), shake: () => setShaking(true) });
  // the press of Home: a new project named after the prompt, the picture queued in it, then the Create screen
  const go = async (ahead = false) => {
    if (launch.stops.length) return launch.go({ ahead });
    if (posting.current || useCreate.getState().submitting || useCreate.getState().preparingCanvas) return;
    posting.current = true;
    setStarting(true);
    try {
      // a press the service refused left its new project open: the next press goes on in it
      const mine = started.current !== null && useProjects.getState().current?.id === started.current;
      if (!mine && !(await useProjects.getState().startFromPrompt())) return;
      started.current = useProjects.getState().current?.id ?? null;
      await useCreate.getState().press({ ahead });
      if (useCreate.getState().submitError) return;
      started.current = null;
      setSection("create");
    } finally {
      posting.current = false;
      setStarting(false);
    }
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.nativeEvent.isComposing || document.querySelector('[aria-modal="true"]')) return;
    const ahead = pressed(event, "create-first");
    if (ahead || pressed(event, "prompt-create") || pressed(event, "create-go")) {
      event.preventDefault();
      if (!event.repeat) void go(ahead);
      return;
    }
    const older = pressed(event, "create-feed-prompt-older");
    if ((older || pressed(event, "create-feed-prompt-newer")) && event.target instanceof HTMLTextAreaElement) {
      event.preventDefault();
      useFeed.getState().stepPrompt(older ? "older" : "newer");
    }
  };
  const cards = continueCards(projects, resume);
  const noModels = loaded && !loadError && models.every((card) => card.unavailable);
  const firstDay = listed && !listError && projects.length === 0;
  const tryIt = (text: string) => {
    set({ prompt: text });
    box.current?.focus();
  };
  return (
    <div className="hm-screen">
      <div className="hm-in">
        {unopened && (
          <div className="pj-bar warn" role="alert">
            <TriangleAlert size={15} aria-hidden="true" />
            <span className="pj-bar-text">{t("home.unopened", { detail: unopened.detail })}</span>
            <button type="button" className="cr-chip cr-small" onClick={() => useProjects.getState().set({ page: true, unopened: null })}>{t("home.allProjects")}</button>
            <button type="button" className="pj-x" {...named(t("projects.dismiss"))} onClick={() => useProjects.getState().set({ unopened: null })}><X size={15} /></button>
          </div>
        )}
        {modeError
          ? (
            <div className="pj-fail" role="alert">
              {t("home.modeUnknown", { detail: modeError })}{" "}
              <button type="button" className="pj-link" onClick={() => setModeAsk((n) => n + 1)}>{t("projects.save.retry")}</button>
            </div>
          )
          : <div className="cr-kick">{runMode ? t(`home.kicker.${modeKicker(runMode)}`) : ""}</div>}
        <h1 className="hm-title">{t("home.title")}</h1>
        <div className={`cr-composer hm-ask${shaking ? " shake" : ""}`} onKeyDown={onKey} onAnimationEnd={(event) => { if (event.target === event.currentTarget) setShaking(false); }}>
          <PromptBlock boxRef={box} onFieldChange={setField} model={model} mode={false} value={prompt} placeholder={t("create.placeholder")} onChange={(text) => set({ prompt: text })} />
          <ReferencesHost field={field} model={model} />
          {submitError && <div className="cr-failure">{submitError}</div>}
          {loadError && <div className="cr-failure">{loadError}</div>}
          <ProblemList launch={{ ...launch, closeList: () => {
            if (document.activeElement?.closest(".cr-problems")) launchButton.current?.focus({ preventScroll: true });
            launch.closeList();
          } }} />
          <div className="cr-row">
            <ReferenceButton />
            <VoiceMicButton onText={(spoken) => {
              const current = useCreate.getState();
              if (current.mode) return;
              const scene = sceneEdit(current.prompt);
              if (scene.invalidDocument) {
                useVoiceStore.getState().setError({ code: "", detail: t("assistant.checkScene") });
                return;
              }
              current.set({ prompt: scene.append(spoken) });
            }} />
            <span className="cr-grow" />
            <span className="cr-send-anchor inline-flex">
            <button ref={launchButton} type="button" className={`cr-main${launch.stops.length ? " off" : ""}`} disabled={starting || submitting} aria-busy={starting || submitting} aria-label={launch.name}
              aria-expanded={launch.stops.length ? launch.listOpen : undefined} onClick={(event) => { if (event.detail <= 1) void go(event.shiftKey); }}>
              <span>{launch.label}</span>
            </button>
            <span role="status" className="cr-send-receipt">{starting || submitting ? t("batching.sending") : ""}</span>
            </span>
          </div>
          <RouteLine model={model} busy={busy} />
        </div>
        <div className="hm-starts">
          <span className="hm-starts-label">{t("home.startWith")}</span>
          {STARTS.map(({ id, Icon }) => (
            <button key={id} type="button" className="cr-chip" onClick={() => setSection(id)}>
              <Icon size={15} />{t(`rail.${id}`)}
            </button>
          ))}
        </div>
        {noModels && <EmptyLibrary reason={models.find((card) => card.unavailable)?.unavailable?.detail ?? null} />}
        {listError && <div className="pj-fail" role="alert">{t("projects.listFailed", { detail: listError })} <button type="button" className="pj-link" onClick={() => void useProjects.getState().refresh()}>{t("projects.save.retry")}</button></div>}
        {cards.length > 0 && (
          <section className="hm-continue" aria-label={t("home.continue")}>
            <div className="hm-continue-head">
              <h2 className="cr-kick">{t("home.continue")}</h2>
              <span className="cr-grow" />
              <button type="button" className="pj-link" onClick={() => useProjects.getState().set({ page: true })}>{t("home.allProjects")} <ArrowRight size={13} aria-hidden="true" /></button>
            </div>
            <ul className="hm-cards">{cards.map((project) => <ContinueCard key={project.id} project={project} first={project.id === resume} />)}</ul>
          </section>
        )}
        {firstDay && (
          <section className="hm-continue" aria-label={t("home.samples")}>
            <div className="hm-continue-head">
              <h2 className="cr-kick">{t("home.samples")}</h2>
            </div>
            <p className="pj-muted">{t("home.samplesAbout")}</p>
            <ul className="hm-cards hm-samples">
              {SAMPLES.map((id) => {
                const text = t(`create.examples.${id}`);
                const picture = pictureOf(id);
                return (
                  <li key={id} className="hm-card">
                    <button type="button" onClick={() => tryIt(text)} aria-label={t("home.tryNamed", { text })}>
                      {picture && <span className="hm-card-cover"><img src={picture} alt="" /></span>}
                      <span className="hm-sample-text">{text}</span>
                      <span className="hm-card-first">{t("home.try")}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
}

/** Home: one field "What to create?" that starts a new project, the ways to start from something else, and the projects to continue; "all projects" turns it into the page of projects. */
export default function HomeScreen() {
  const page = useProjects((s) => s.page);
  // held for the whole of Home, the page of projects too: going there and picking a project must not save Home's text
  useEffect(() => {
    useProjects.getState().holdSaves(true);
    return () => useProjects.getState().holdSaves(false);
  }, []);
  return page ? <ProjectsPage /> : <HomeStart />;
}
