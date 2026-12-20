import { useEffect, useState, type DragEvent } from "react";
import { create } from "zustand";
import { useAssistantStore } from "../../lib/assistant";
import { currentProjectVersion } from "../projects/current";
import { WORK_DRAG } from "../create/feedLogic";
import { SNAPSHOT_DRAG, resolveSnapshotDrag } from "./imageDrag";

type ImageInput = Blob | Promise<Blob> | { work: string };
type DragSource = "canvas" | "gallery" | "file" | "unsupported";
const useTransfer = create<{ reading: boolean; error: boolean }>(() => ({ reading: false, error: false }));

let sequence = 0;
let reader: FileReader | null = null;
function reset(error = false) {
  sequence++;
  reader?.abort();
  reader = null;
  useTransfer.setState({ reading: false, error });
}

// A snapshot can finish after closing the panel, replacing the attachment, or opening another chat.
useAssistantStore.subscribe((next, previous) => {
  if (next.discussion?.id !== previous.discussion?.id || (previous.open && !next.open) ||
    next.attachedImage !== previous.attachedImage || next.attachedWorkId !== previous.attachedWorkId) reset();
});

function encode(blob: Blob): Promise<string> {
  if (!blob.size || !blob.type.startsWith("image/")) throw new TypeError();
  return new Promise<string>((resolve, reject) => {
    const input = new FileReader();
    reader = input;
    input.onload = () => typeof input.result === "string" ? resolve(input.result) : reject();
    input.onerror = input.onabort = () => reject();
    input.readAsDataURL(blob);
  });
}

async function attach(input: ImageInput) {
  reset();
  const state = useAssistantStore.getState();
  if ("work" in input) {
    const id = input.work.trim();
    if (!id) return reset(true);
    state.setAttachedImage(null, id);
    return;
  }
  const ticket = sequence;
  const project = currentProjectVersion();
  const fresh = () => ticket === sequence && currentProjectVersion() === project;
  useTransfer.setState({ reading: true });
  try {
    const blob = await input;
    if (!fresh()) return;
    const bitmap = await createImageBitmap(blob);
    bitmap.close();
    if (!fresh()) return;
    const data = await encode(blob);
    if (fresh()) state.setAttachedImage(data, null);
  } catch {
    if (fresh()) reset(true);
  } finally {
    if (ticket === sequence) reset();
  }
}

/** Open the existing draft; never start a chat request or switch work discussions. */
export function discussImage(input: ImageInput): void {
  useAssistantStore.getState().setOpen(true);
  void attach(input);
}

function source(data: DataTransfer): DragSource {
  if (data.types.includes(SNAPSHOT_DRAG)) return "canvas";
  if (data.types.includes(WORK_DRAG)) return "gallery";
  if (data.types.includes("Files") || data.files?.length) return "file";
  return "unsupported";
}
function claim(event: DragEvent<HTMLElement>) {
  event.preventDefault();
  event.stopPropagation();
}

export function useAssistantImageDrop() {
  const { reading, error } = useTransfer();
  const [over, setOver] = useState<DragSource | null>(null);
  useEffect(() => {
    if (!over) return;
    const clear = () => setOver(null);
    window.addEventListener("dragend", clear, true);
    window.addEventListener("drop", clear, true);
    window.addEventListener("blur", clear);
    return () => {
      window.removeEventListener("dragend", clear, true);
      window.removeEventListener("drop", clear, true);
      window.removeEventListener("blur", clear);
    };
  }, [over]);

  function enter(event: DragEvent<HTMLElement>) {
    claim(event);
    const kind = source(event.dataTransfer);
    event.dataTransfer.dropEffect = kind === "unsupported" ? "none" : "copy";
    setOver(kind);
  }

  return {
    reading, error, over,
    pick(file?: File) { if (file) void attach(file); },
    remove() { reset(); useAssistantStore.getState().setAttachedImage(null, null); },
    events: {
      onDragEnterCapture: enter, onDragOverCapture: enter,
      onDragLeaveCapture(event: DragEvent<HTMLElement>) {
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setOver(null);
      },
      onDropCapture(event: DragEvent<HTMLElement>) {
        claim(event);
        setOver(null);
        const data = event.dataTransfer;
        // Read before returning to the browser, while the drag data store is accessible.
        switch (source(data)) {
          case "canvas": void attach(resolveSnapshotDrag(data.getData(SNAPSHOT_DRAG))); break;
          case "gallery": void attach({ work: data.getData(WORK_DRAG) }); break;
          case "file":
            if (data.files.length === 1) void attach(data.files[0]);
            else reset(true);
            break;
          default: reset(true);
        }
      },
    },
  };
}
