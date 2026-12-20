import { ArchiveX, Check, Download, Maximize, Star, Undo2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { canvasReader } from "../assistant/canvasReader";
import { dragSnapshot, endSnapshotDrag } from "../assistant/imageDrag";
import { useCreate } from "./createStore";
import { useFeed } from "./feedStore";

/** Same saved-work actions on either side of the editor overlay. Only a drag exports the visible layers. */
export default function PictureTools({ id, editor = false }: { id: string; editor?: boolean }) {
  const { t } = useTranslation();
  const marks = useCreate(s => s.marks[id]);
  const mark = useCreate(s => s.mark);
  const labels = { favorite: t("libraryReview.favorite"), disliked: t(marks?.disliked ? "libraryReview.restore" : "libraryReview.disliked"), kept: t("libraryReview.kept") };
  return <div className="cr-hover-tools">
    {editor && <button type="button" className="cr-icon cr-open-result" draggable
      title={t("viewer.open")} aria-label={t("viewer.open")}
      onDragStart={event => dragSnapshot(event, canvasReader(id))} onDragEnd={endSnapshotDrag}
      onClick={() => useCreate.getState().set({ viewing: id })}><Maximize size={17} /></button>}
    <button type="button" className="cr-icon" onClick={() => void useFeed.getState().saveWorks([id])}
      title={t("create.cell.download")} aria-label={t("create.cell.download")}><Download size={17} /></button>
    <div className="cr-ratings">
      {(["disliked", "kept", "favorite"] as const).map(kind => {
        const Icon = { favorite: Star, kept: Check, disliked: marks?.disliked ? Undo2 : ArchiveX }[kind];
        return <button type="button" key={kind} className={`cr-icon ${kind === "favorite" ? "cr-like" : kind === "kept" ? "cr-keep" : "cr-dislike"}`}
          title={labels[kind]} aria-label={labels[kind]} aria-pressed={!!marks?.[kind]}
          onClick={() => void mark(id, kind)}><Icon size={17} /></button>;
      })}
    </div>
  </div>;
}
