import { useRef, useState, type ChangeEvent } from 'react';
import type { SavedPrompt } from '../../../../core/api-types.js';
import { PICTURE_TYPES } from '../../../../core/chat/chat-view.js';
import { promptsForSession } from '../../../../core/sessions/saved-prompts.js';
import type { Note } from '../../hooks/use-chat-dictation.js';
import { useChatPage } from '../../hooks/use-chat-page.js';
import { dictationShortcutText } from '../../state/dictation.js';
import { platformOf } from '../../state/terminal-links.js';
import { IconButton, Menu } from '../../ui/index.js';
import { fetchPrompts } from '../Dashboard/PromptsMenu.js';

interface Props {
  /** Nothing can be written now. */
  off: boolean;
  /** The commands or the files are open. */
  open: 'commands' | 'files' | null;
  listening: boolean;
  onPictures: (files: File[]) => void;
  onCommands: () => void;
  onFiles: () => void;
  onPrompt: (prompt: string) => void;
  onMic: () => void;
  tell: (note: Note | null) => void;
}

/** What you can add to a message, on the left of the box's foot. */
export function ChatComposerTools({ off, open, listening, onPictures, onCommands, onFiles, onPrompt, onMic, tell }: Props) {
  const shortcut = dictationShortcutText(platformOf(navigator.userAgent) === 'mac');
  return (
    <span className="wd-chat-composer-tools">
      <Attach off={off} onPick={onPictures} />
      <IconButton
        icon="slash"
        label="Commands"
        title="Commands: write /"
        aria-haspopup="listbox"
        aria-expanded={open === 'commands'}
        on={open === 'commands'}
        disabled={off}
        // The box keeps the focus, and with it the list that is open.
        onMouseDown={(e) => e.preventDefault()}
        onClick={onCommands}
      />
      <IconButton
        icon="at"
        label="Name a file"
        title="Name a file: write @"
        aria-haspopup="listbox"
        aria-expanded={open === 'files'}
        on={open === 'files'}
        disabled={off}
        onMouseDown={(e) => e.preventDefault()}
        onClick={onFiles}
      />
      <Prompts off={off} onPick={onPrompt} tell={tell} />
      <IconButton
        icon="mic"
        label={listening ? 'Stop listening' : 'Dictate'}
        title={`${listening ? 'Stop listening' : 'Dictate'} (${shortcut})`}
        on={listening}
        disabled={off}
        onClick={onMic}
      />
    </span>
  );
}

/** Pick pictures from a file; pasted or dropped, they come the same way. */
function Attach({ off, onPick }: { off: boolean; onPick: (files: File[]) => void }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <IconButton
        icon="picture"
        label="Attach a picture"
        title="Attach a picture: pick one, paste it or drop it here"
        disabled={off}
        onClick={() => input.current?.click()}
      />
      <input
        ref={input}
        type="file"
        hidden
        multiple
        accept={PICTURE_TYPES.join(',')}
        onChange={(e: ChangeEvent<HTMLInputElement>) => {
          onPick([...(e.target.files ?? [])]);
          e.target.value = ''; // the same file again is a new pick
        }}
      />
    </>
  );
}

/** How much of a prompt its menu shows: enough to know it by. */
const PROMPT_ABOUT = 72;
/** With less room than this beside its button the menu opens further to the left: it would be squeezed there. */
const PROMPTS_PX = 280;

/** Your saved prompts (saved-prompts.md): the one you pick is written in the box, for you to change and send. */
function Prompts({ off, onPick, tell }: { off: boolean; onPick: (prompt: string) => void; tell: (note: Note | null) => void }) {
  const { session, toBox } = useChatPage();
  const button = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; prompts: SavedPrompt[] } | null>(null);
  const open = async (): Promise<void> => {
    if (menu) return setMenu(null);
    tell(null);
    const repos = session.isGroup ? session.paths.map((p) => p.split(/[\\/]/).pop() ?? '') : [];
    let prompts: SavedPrompt[];
    try {
      prompts = promptsForSession((await fetchPrompts()).prompts, session.target, repos);
    } catch {
      return tell({ text: "Your saved prompts can't be read now." });
    }
    if (!prompts.length)
      return tell({ text: 'No saved prompts for this repo. Add some under "prompts" in Dirigent\'s config.json (dirigent config edit).' });
    const at = button.current?.getBoundingClientRect();
    if (at) setMenu({ x: Math.max(4, Math.min(at.left, window.innerWidth - PROMPTS_PX)), y: at.top - 4, prompts });
  };
  return (
    <>
      <IconButton
        ref={button}
        icon="bookmark"
        label="Saved prompts"
        aria-haspopup="menu"
        aria-expanded={!!menu}
        on={!!menu}
        disabled={off}
        // The menu closes on any press outside itself: this one would open it again.
        onMouseDown={(e) => menu && e.stopPropagation()}
        onClick={() => void open()}
      />
      {menu && (
        <Menu
          x={menu.x}
          y={menu.y}
          up
          label="Saved prompts"
          items={menu.prompts.map(({ label, prompt }) => ({
            label,
            about: prompt.length > PROMPT_ABOUT ? `${prompt.slice(0, PROMPT_ABOUT).trimEnd()}…` : prompt,
            run: () => onPick(prompt),
          }))}
          onClose={() => {
            setMenu(null);
            toBox();
          }}
        />
      )}
    </>
  );
}
