import { Undo2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { createLibraryTrash } from "./libraryTrash";

type LibraryTrashNoticeProps = {
  store: ReturnType<typeof createLibraryTrash>;
  beforeAction?: () => void;
};

export default function LibraryTrashNotice({ store, beforeAction }: LibraryTrashNoticeProps) {
  const { t } = useTranslation();
  const count = store((state) => state.pending.length);
  const failed = store((state) => state.failure?.ids.length ?? 0);
  const undo = store((state) => state.undo);
  const retry = store((state) => state.retry);

  return (
    <>
      {count > 0 && (
        <div className="cr-note flex flex-wrap items-center gap-2">
          <p role="status">{t("create.feed.deleted", { count })}</p>
          <button type="button" className="cr-chip cr-small" onClick={() => {
            beforeAction?.();
            undo();
          }}>
            <Undo2 size={14} aria-hidden="true" />{t("create.feed.undo")}
          </button>
        </div>
      )}
      {failed > 0 && (
        <div className="cr-note warn flex flex-wrap items-center gap-2">
          <p role="alert">{t("create.feed.deleteFailed", { count: failed })}</p>
          <button type="button" className="cr-chip cr-small" onClick={() => {
            beforeAction?.();
            void retry();
          }}>{t("create.search.retry")}</button>
        </div>
      )}
    </>
  );
}
