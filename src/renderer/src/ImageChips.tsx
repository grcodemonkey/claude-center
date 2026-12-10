import { useEffect, useMemo, useState, type ClipboardEvent } from "react";
import { addImages, pastedFiles } from "./decision-state";

/** The pasted images of one text box. Bytes are read only at send time, so a cancel leaves no file. */
export function usePastedImages() {
  const [images, setImages] = useState<File[]>([]);
  const [note, setNote] = useState<string | null>(null);
  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = pastedFiles(e.clipboardData);
    if (files.length === 0) return; // a text paste stays as it is
    e.preventDefault();
    const r = addImages(images, files);
    setImages(r.images);
    setNote(r.refused);
  };
  const remove = (i: number) => {
    setImages(images.filter((_, j) => j !== i));
    setNote(null);
  };
  return { images, note, onPaste, remove };
}

function ImageChip({ file, n, disabled, onRemove }: { file: File; n: number; disabled: boolean; onRemove: () => void }) {
  const url = useMemo(() => URL.createObjectURL(file), [file]);
  useEffect(() => () => URL.revokeObjectURL(url), [url]);
  return (
    <li className="image-chip">
      <img src={url} alt="" />
      <span>Image {n}</span>
      <button type="button" aria-label={`Remove image ${n}`} disabled={disabled} onClick={onRemove}>
        ×
      </button>
    </li>
  );
}

type Props = { images: File[]; note: string | null; disabled: boolean; onRemove: (i: number) => void };

export function ImageChips({ images, note, disabled, onRemove }: Props) {
  return (
    <>
      {images.length > 0 && (
        <ul className="image-chips" aria-label="Pasted images">
          {images.map((f, i) => (
            <ImageChip key={i} file={f} n={i + 1} disabled={disabled} onRemove={() => onRemove(i)} />
          ))}
        </ul>
      )}
      {/* Always in the DOM, so a screen reader reads each refusal. */}
      <p className="paste-note" role="status">
        {note}
      </p>
    </>
  );
}
