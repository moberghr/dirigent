import { useEffect, useRef, useState, type RefObject } from 'react';
import { PICTURE_TYPES } from '../../../../core/chat/chat-view.js';
import { discardPastedImage, uploadPastedImage } from '../../api/panes.js';
import { changeDraft, draftOf, numbered, onScreen, type ChatDraft, type ChatPicture } from '../../state/chat.js';
import { Button, IconButton } from '../../ui/index.js';

/** The pictures that go with the message, over its text: a click opens one large. */
export function ChatPictures({
  pictures,
  onOpen,
  onRemove,
}: {
  pictures: ChatPicture[];
  onOpen: (url: string) => void;
  onRemove: (picture: ChatPicture) => void;
}) {
  return (
    <ul className="wd-chat-composer-pictures" aria-label="Pictures to send">
      {pictures.map((p) => (
        <li key={p.url}>
          <Button variant="link" title="Open it large" onClick={() => onOpen(p.url)}>
            <img src={p.url} alt={`Picture ${p.n}`} />
          </Button>
          {p.error ? <span className="wd-chat-bad">{p.error}</span> : !p.id && <span className="wd-chat-quiet">On its way…</span>}
          <IconButton icon="close" size="sm" label={`Remove picture ${p.n}`} title="Remove" onClick={() => onRemove(p)} />
        </li>
      ))}
    </ul>
  );
}

// ---- Their way into the draft ----

/** As many as dirigent web takes with one message (MAX_PASTED_IMAGES in core/sessions/pasted-images.ts, which isn't for the page). */
export const MOST_PICTURES = 10;

/** dirigent web has it, so a message can go with it. */
export const isKept = (p: ChatPicture): p is ChatPicture & { id: string } => !!p.id;

const draftNow = (sessionId: string): ChatDraft => onScreen.get(sessionId)?.now() ?? draftOf(sessionId);

/** Shown at once, and kept by dirigent web meanwhile: the message can go once it has them. */
export function addPictures(sessionId: string, files: File[]): void {
  const room = Math.max(0, MOST_PICTURES - draftNow(sessionId).pictures.length);
  const added = files.slice(0, room).map((file) => ({ file, url: URL.createObjectURL(file) }));
  changeDraft(
    sessionId,
    (d) => ({ ...d, pictures: numbered([...d.pictures, ...added.map(({ url }) => ({ n: 0, url }))]) }),
    files.length > room ? `A message takes ${MOST_PICTURES} pictures at most.` : null,
  );
  for (const { file, url } of added) {
    uploadPastedImage(file).then(
      (id) => settlePicture(sessionId, url, { id }),
      (err: Error) => settlePicture(sessionId, url, { error: err.message }),
    );
  }
}

function settlePicture(sessionId: string, url: string, now: Pick<ChatPicture, 'id' | 'error'>): void {
  if (draftNow(sessionId).pictures.some((p) => p.url === url))
    changeDraft(sessionId, (d) => ({ ...d, pictures: d.pictures.map((p) => (p.url === url ? { ...p, ...now } : p)) }));
  // Removed while it was on its way.
  else if (now.id) discardPastedImage(now.id);
}

export function removePicture(sessionId: string, { url, id }: ChatPicture): void {
  changeDraft(sessionId, (d) => ({ ...d, pictures: numbered(d.pictures.filter((p) => p.url !== url)) }), null);
  URL.revokeObjectURL(url);
  if (id) discardPastedImage(id);
}

// ---- Dropped on the Chat ----

export const isPicture = (file: File): boolean => (PICTURE_TYPES as readonly string[]).includes(file.type);

/** Between two parts of the page a drag leaves the one before it is over the next. */
const LEAVES_MS = 100;

/**
 * Files dragged over the Chat `box` is in; true: they are over it now. `onDrop` null: it takes none. Nowhere on the page are
 * they the browser's while a Chat is shown: it would open the file in place of the page.
 */
export function useDroppedFiles(box: RefObject<Element | null>, shown: boolean, onDrop: ((files: File[]) => void) | null): boolean {
  const [over, setOver] = useState(false);
  const take = useRef(onDrop);
  take.current = onDrop;
  useEffect(() => {
    if (!shown) return;
    let leaves: ReturnType<typeof setTimeout> | undefined;
    const isOurs = (e: DragEvent): boolean =>
      !!e.dataTransfer?.types.includes('Files') && !e.defaultPrevented && !(e.target as Element).closest?.('input[type="file"]');
    const isHere = (e: DragEvent): boolean => !!take.current && !!box.current?.closest('.wd-chat')?.contains(e.target as Node);
    const onOver = (e: DragEvent): void => {
      if (!isOurs(e)) return;
      e.preventDefault();
      clearTimeout(leaves);
      if (e.dataTransfer) e.dataTransfer.dropEffect = isHere(e) ? 'copy' : 'none';
      setOver(isHere(e));
    };
    const onLeave = (): void => {
      clearTimeout(leaves);
      leaves = setTimeout(() => setOver(false), LEAVES_MS);
    };
    const onDropped = (e: DragEvent): void => {
      if (!isOurs(e)) return;
      e.preventDefault();
      clearTimeout(leaves);
      setOver(false);
      if (isHere(e)) take.current?.([...(e.dataTransfer?.files ?? [])]);
    };
    window.addEventListener('dragover', onOver);
    window.addEventListener('dragleave', onLeave);
    window.addEventListener('drop', onDropped);
    return () => {
      clearTimeout(leaves);
      setOver(false);
      window.removeEventListener('dragover', onOver);
      window.removeEventListener('dragleave', onLeave);
      window.removeEventListener('drop', onDropped);
    };
  }, [box, shown]);
  return over;
}
