import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import PosePresetPicker from "./PosePresetPicker";
import { poseApi, type PoseScene } from "./poseApi";

export function PoseReference({ disabled, add }: { disabled: boolean; add(files: Blob[]): Promise<void> }) {
  const { t } = useTranslation();
  const [selection, setSelection] = useState<{ scene: PoseScene; bitmap?: Blob }>();
  const scene = selection?.scene;
  const bitmap = selection?.bitmap;
  const [preview, setPreview] = useState<{ scene: PoseScene; url: string; blob: Blob }>();
  const [failed, setFailed] = useState<PoseScene>();
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!scene) return;
    const controller = new AbortController();
    let url: string | undefined;
    const render = async () => {
      try {
        const blob = bitmap ?? await poseApi.render(scene, controller.signal);
        if (controller.signal.aborted) return;
        url = URL.createObjectURL(blob);
        setPreview({ scene, blob, url });
      } catch {
        if (!controller.signal.aborted) setFailed(scene);
      }
    };
    const timer = setTimeout(render, bitmap ? 0 : 150);
    return () => {
      clearTimeout(timer);
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [scene, bitmap]);
  const ready = scene && preview?.scene === scene ? preview : undefined;
  return <div className="grid gap-2">
    <PosePresetPicker onPick={(scene, bitmap) => setSelection({ scene, bitmap })} />
    {scene && <div className="grid gap-2">
      {ready ? <img className="max-h-48 max-w-full" src={ready.url} alt={t("pose.picker.preview")} />
        : failed === scene ? <button type="button" className="cr-chip" onClick={() => setSelection({ scene: { ...scene } })}>
          {t("pose.picker.failed")} {t("pose.picker.retry")}</button> : <span role="status">{t("pose.picker.rendering")}</span>}
      {scene.people.map((person, index) => <details key={index}>
        <summary>{t("studioTools.person")} {index + 1} · {t("studioTools.joint")}</summary>
        <div className="grid max-h-52 gap-2 overflow-auto">
          {Object.entries(person.joints).map(([name, point]) => <fieldset key={name}>
            <legend>{name}</legend>
            {(["x", "y"] as const).map(axis => <label key={axis} className="flex items-center gap-2">
              {axis.toUpperCase()} <input type="range" min={Math.min(0, point[axis])} max={Math.max(1, point[axis])}
                step="0.001" value={point[axis]} onChange={event => {
                  const next = structuredClone(scene);
                  next.people[index].joints[name][axis] = event.target.valueAsNumber;
                  setSelection({ scene: next });
                }} />
              {point[axis].toFixed(3)}
            </label>)}
          </fieldset>)}
        </div>
      </details>)}
      <div className="flex flex-wrap gap-2">
        <button type="button" className="cr-chip" disabled={disabled || busy || !ready} aria-busy={busy} onClick={async () => {
          if (!ready) return;
          setBusy(true);
          try { await add([new File([ready.blob], "pose.png", { type: "image/png" })]); }
          finally { setBusy(false); }
        }}>{t("studioTools.reference")}</button>
        <button type="button" className="cr-chip" disabled={busy} onClick={() => { setSelection(undefined); setFailed(undefined); setPreview(undefined); }}>
          {t("studioTools.clear")}</button>
      </div>
    </div>}
  </div>;
}
