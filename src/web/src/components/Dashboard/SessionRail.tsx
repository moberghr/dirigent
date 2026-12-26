import { useEffect, useMemo, useRef, useState } from 'react';
import { behindText } from './BehindChip.js';
import {
  EMPTY_RAIL_LAYOUT,
  MAX_SECTION_NAME,
  placeForGroup,
  RAIL_COLOR_LABEL,
  type RailColor,
  type PlacePatch,
  type RailGroup,
  type RailLayout,
  type SectionOp,
} from '../../../../core/rail/rail-layout.js';
import { newSectionId, railMenuItems, tagClass } from '../../state/rail-menu.js';
import { StatusIcon } from './StatusIcon.js';
import type { SessionSummary } from '../../api/client.js';
import { otherBranchText, owedBadgeClass, RailPrMarks } from './SessionBits.js';
import { StatusLegend } from './StatusLegend.js';
import { DISPLAY_LABEL, displayStatus, OLDER_GROUP, owedBadge, type PrLookup } from '../../state/session-display.js';
import { railCard, railName, railPrMarks, railPrsText, railStatus, railTime, type RailPrMark } from '../../state/rail-row.js';
import {
  cardHome,
  groupsForView,
  projectOfGroup,
  RAIL_VIEWS,
  readRailView,
  stateGroupOf,
  writeRailView,
  type RailView,
} from '../../state/rail-views.js';
import { moveSession } from '../../../../core/rail/session-order.js';
import { keyLabel, useKeyCommand, useKeyCommands } from '../../state/keyboard.js';
import { accountLabel, DEFAULT_ACCOUNT, hasAccounts, hasMultipleAccounts, identityOf, type KnownAccounts } from '../../state/accounts.js';
import { snoozeLabel } from '../../../../core/rail/snooze.js';
import { Badge, Button, Input, Menu, Segmented, type MenuItem } from '../../ui/index.js';
import { creationFraction, creationTitle, logMark, progressLabel, type Creation } from '../../state/creations.js';
import { modalOpen } from '../../state/modal-open.js';
import { CARD_DESCRIBED_BY, RailHoverCard, useRailCard } from './RailHoverCard.js';
import { usePermissionAnswer, type AnswerPrompt } from './PermissionAnswer.js';
import type { SessionDraft } from '../../state/session-drafts.js';

interface Props {
  sessions: SessionSummary[];
  /** Worktrees being made in the background: a row each, with a bar, until their session exists (state/creations.ts). */
  creating?: Creation[];
  /** Currently-drilled-into session, if any. Highlights the matching
   *  rail item. */
  activeSessionId: string | null;
  /** The agent's accounts, when known (a row's tooltip names its account by them). */
  accounts?: KnownAccounts;
  onSelect: (id: string) => void;
  /** Open New worktree; with a project when asked from its heading (the Project view's +). */
  onNewWorktree: (project?: string) => void;
  /** Temporary sessions (New worktree, not created yet): a row each above the list, `onSelect` opens one, × discards it. */
  drafts?: SessionDraft[];
  onDiscardDraft?: (id: string) => void;
  /** Open PRs for a session (from the PRs pane data); optional — rows just
   *  skip the badge without it. */
  prsFor?: PrLookup;
  /** Your drag order (session ids, top first). */
  order?: string[];
  /** Set when rows can be dragged (or moved with Alt+↑/↓) into a new order. */
  onReorder?: (order: string[]) => void;
  /** Set when sessions can be renamed here: F2, or right-click → Rename. An
   *  empty title goes back to the automatic one. */
  onRename?: (id: string, title: string) => Promise<void>;
  /** A row's right-click menu after Rename: archive, open, copy, delete… (the app builds it). */
  menuFor?: (s: SessionSummary) => MenuItem[];
  /** Your pins and sections (rail-layout.ts). */
  layout?: RailLayout;
  /** Set when rows can be pinned or moved into sections (menu, or a drag into another group). */
  onPlace?: (id: string, patch: PlacePatch) => void;
  /** Set when sections can be added, renamed, reordered, removed (one change at a time, applied by the server). */
  onSections?: (op: SectionOp) => Promise<void>;
  /** The view was picked here: remember it (the server's `layout.view` is what the next window opens in). */
  onViewChange?: (view: RailView) => void;
  /** The rows as shown, top to bottom (headings folded or not, Older among
   *  them), whenever that changes — so Alt+J/K walk what's on screen. */
  onShownChange?: (ids: string[]) => void;
  /** Allow / Deny on a row's card (a permission prompt): the Inbox's call by default; tests swap it. */
  onAnswer?: AnswerPrompt;
}

/** What the "keep" mark on a row means (the rail and the Sessions table). */
export const KEEP_TITLE = 'Kept after its PR merges: it isn’t archived then. Right-click → Archive after its PR merges to undo.';

/** "in background: /mtk:code-review-and-quality Re-review…" — what's running while its prompt is free. Pure. */
export function backgroundLine(b: { what: string | null; command?: boolean }): string {
  return b.what ? `in background: ${b.what}` : b.command ? 'a background command is running' : 'a background agent is at work';
}

/**
 * What a rail row doesn't show on its face, for its tooltip: what runs in
 * the background while its prompt is free, until when it's snoozed, what it waits on, its PRs by number
 * with where each stands (the row shows them as dots: `prs`, else the PR watch's line), notes waiting for
 * Claude, your note, where its Claude runs.
 * Not its +/− lines: those are the Diff tab's. Pure (`now` for the snooze's wording). `prs: null` leaves the PRs out
 * (the Project view's card lists them itself). `accounts`, when known: with several, the default account is named
 * too, and each with its organisation.
 */
export function railDetails(
  s: SessionSummary,
  now = new Date(),
  prs?: { shown: RailPrMark[]; more: RailPrMark[] } | null,
  accounts?: KnownAccounts,
): string {
  const c = s.agents ?? s.claudes;
  // Only a session whose agent has accounts is on one of them.
  const known = hasAccounts(s) ? accounts : null;
  const bits = [
    s.attention?.background ? backgroundLine(s.attention.background) : '',
    s.snoozed ? `snoozed ${snoozeLabel(s.snoozed, now)}` : '',
    s.blockedBy?.length ? `waits on ${s.blockedBy.map((b) => b.label).join(', ')}` : '',
    prs === null ? '' : (prs && railPrsText(prs)) || (s.prStage?.text ?? ''),
    s.pendingForClaudeCount ? `${s.pendingForClaudeCount} waiting for Claude` : '',
    s.hasNote ? 'has notes' : '',
    s.keepAfterMerge ? 'kept after its PR merges' : '',
    accountLabel(s.account, hasMultipleAccounts(known), identityOf(known, s.account || DEFAULT_ACCOUNT)),
    c?.duplicate ? 'two Claudes on one conversation' : c?.inTerminal ? 'running in a terminal' : '',
  ].filter(Boolean);
  return bits.length ? `\n${bits.join(' · ')}` : '';
}

/**
 * Left navigation rail — every non-archived session as a compact two-line
 * row, the same four places on every row (`state/rail-row.ts`): its name (a
 * branch's `feat/` muted) and a time, then its project and one status (what
 * you owe, else snoozed, else in review), `keep` and a dot per PR. Always
 * visible across dashboard tabs so the user can context-switch in one click
 * without losing the lens they're on.
 *
 * Order is yours: drag a row (or Alt+↑/↓ on it) and it stays there, in
 * every window (state.db). Rows you never placed come first, in the stable
 * order (project, then most recently entered — stableSessionOrder). Urgency
 * ordering lives in the Inbox and on Alt+I.
 *
 * Grouped too, when you want: pinned sessions on top, then your sections
 * (right-click a row → Pin / Move to / New section…, or drag it under a
 * heading), then the rest, then Older (not entered in 14 days and not
 * running; folded until you open it). Headings fold (remembered in this
 * browser). A color (right-click → Color) marks a row without moving it: a
 * bar down its left edge. Alt+1…9 opens the first nine rows as shown.
 *
 * That is the Mine view. The header's switch has State too (`state/rail-views.ts`): the same rows under Needs you,
 * Working, Idle, Snoozed and Older, in your order inside each; nothing is dragged or placed there (a row's menu
 * still pins and moves it in Mine). And Project: a heading per project with a + that starts a worktree there, then
 * Older; its rows are one line (the heading says the project), and hovering or focusing one shows a card beside the
 * rail with what the line has no room for (`RailCardView`). The view is remembered in this browser.
 */
export function SessionRail({
  sessions,
  creating = [],
  activeSessionId,
  accounts,
  onSelect,
  onNewWorktree,
  drafts = [],
  onDiscardDraft,
  prsFor,
  order,
  onReorder,
  onRename,
  menuFor,
  layout = EMPTY_RAIL_LAYOUT,
  onPlace,
  onSections,
  onViewChange,
  onShownChange,
  onAnswer,
}: Props) {
  const [dragId, setDragId] = useState<string | null>(null);
  const [drop, setDrop] = useState<{ id: string; before: boolean } | { group: string } | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const [sectionMenu, setSectionMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  // Naming a section: a new one (for the session it was asked from), or renaming one.
  const [naming, setNaming] = useState<{ kind: 'new'; sessionId: string | null } | { kind: 'rename'; sectionId: string } | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(readCollapsed);
  const [view, setView] = useState<RailView>(readRailView);
  // The remembered view, taken once when the layout arrives: after that (or after a pick here) this window keeps its own.
  const viewSettled = useRef(false);
  useEffect(() => {
    if (!layout.view || viewSettled.current) return;
    viewSettled.current = true;
    setView(layout.view);
    writeRailView(layout.view);
  }, [layout.view]);
  // The narrow rail's view menu, where its button is.
  const [viewMenu, setViewMenu] = useState<{ x: number; y: number } | null>(null);
  // A row's card (RailHoverCard), in every view: after a short wait on hover, at once on the keyboard's focus; never
  // while a row is dragged or a menu or dialog is up.
  const dragging = useRef(dragId);
  dragging.current = dragId;
  const { card, hide: hideCard, rowHandlers, cardHandlers, cardEl } = useRailCard(() => dragging.current !== null || modalOpen());
  // Allow / Deny on a card: the Inbox's answer (one per session at a time; a refusal is said on the card).
  const { answering, answerError, answer } = usePermissionAnswer(onAnswer);
  // Mine: every current session in its group (the selected one and the pinned ones too, however old), then the rest
  // of the older ones under Older. State: the same rows by what they need.
  const { groups, nest, flat } = useMemo(
    () => groupsForView(view, sessions, { order, layout, activeId: activeSessionId }),
    [view, sessions, order, layout, activeSessionId],
  );
  const anySessions = groups.some((g) => g.sessions.length > 0);
  const folded = (key: string) => isFolded(collapsed, key);
  // A coordinator's children under it (rail-views.ts nestUnderCoordinators), folded with it (`kids:<id>`, as a heading is).
  const parentRow = useMemo(() => new Map([...nest.kids].flatMap(([p, ks]) => ks.map((k) => [k, p] as const))), [nest]);
  const kidsKey = (id: string) => `kids:${id}`;
  const underFolded = (id: string): boolean => {
    for (let p = parentRow.get(id); p; p = parentRow.get(p)) if (folded(kidsKey(p))) return true;
    return false;
  };
  // A folded group, or coordinator, still shows the selected row.
  const rowsOf = (g: RailGroup<SessionSummary>) =>
    (folded(g.key) ? g.sessions.filter((s) => s.id === activeSessionId) : g.sessions).filter(
      (s) => s.id === activeSessionId || !underFolded(s.id),
    );
  const byId = useMemo(() => new Map(sessions.map((s) => [s.id, s])), [sessions]);
  /** How many sessions a coordinator started itself (the label), and how many under it, all the way down, want you. */
  const familyOf = (id: string): { started: number; needs: number } => {
    let needs = 0;
    const walk = (p: string) => {
      for (const k of nest.kids.get(p) ?? []) {
        const ks = byId.get(k);
        if (ks && stateGroupOf(ks) === 'needs') needs++;
        walk(k);
      }
    };
    walk(id);
    return { started: nest.kids.get(id)?.length ?? 0, needs };
  };
  /** On a child's row, its guide line as a button: folds the sessions its coordinator started. */
  const guideOf = (id: string) => {
    const parent = parentRow.get(id);
    if (!parent) return null;
    const coordinator = byId.get(parent);
    const n = familyOf(parent).started;
    const who = coordinator ? `${railName(coordinator).prefix}${railName(coordinator).rest}` : 'its coordinator';
    const what = `the ${n === 1 ? 'session' : `${n} sessions`} ${who} started`;
    return (
      <button
        type="button"
        className="wd-rail-guide"
        onClick={() => toggle(kidsKey(parent))}
        title={`Fold ${what}`}
        aria-label={`Fold ${what}`}
      />
    );
  };
  /** An item's classes in its group's panel: whether it is in one, and ends it (rows, the kids line, the empty hint). */
  const panelPiece = (inPanel: boolean, end: boolean) => (inPanel ? ` wd-rail-panel${end ? ' wd-rail-panel-end' : ''}` : '');
  const visible = groups.flatMap(rowsOf);
  const groupOf = new Map(groups.flatMap((g) => g.sessions.map((s) => [s.id, g] as const)));
  // Older is not a section: a row is never placed into it or out of it, and moves only among its own kind.
  const inOlder = (id: string | null) => !!id && groupOf.get(id)?.key === OLDER_GROUP;
  // Placement is Mine's: in State nothing is dragged, moved with Alt+↑/↓ or dropped onto a heading.
  // The card is placed where its row was when it showed: when the rows change under it (one moved, went, came), or
  // one is being renamed, it goes rather than point at another row. A row that unmounts fires no leave or blur.
  const cardRowsKey = visible.map((s) => s.id).join('\n');
  useEffect(() => hideCard(), [cardRowsKey, renamingId, hideCard]);
  const mine = view === 'mine';
  // Project's rows are one line.
  const compact = view === 'project';
  const canReorder = mine && !!onReorder;
  const canPlace = mine && !!onPlace;
  const changeView = (v: RailView) => {
    viewSettled.current = true;
    setView(v);
    writeRailView(v);
    if (v !== view) onViewChange?.(v);
    // Nothing half done in the view left behind: a drag, a section being named, its menu, a card.
    hideCard();
    setDragId(null);
    setDrop(null);
    setNaming(null);
    setSectionMenu(null);
  };

  const toggle = (key: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      const mark = foldMark(key);
      if (!next.delete(mark)) next.add(mark);
      writeCollapsed(next);
      return next;
    });

  // Alt+1…9 (by default; core/settings/keymap.ts `nav.rail-N`) opens the rail's first nine rows as shown (pinned
  // first) — from anywhere, a terminal included (the dispatcher's capture phase), not over a dialog or menu.
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const railKeys = useMemo(
    () =>
      Object.fromEntries(
        [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => [
          `nav.rail-${n}`,
          () => {
            const target = visibleRef.current[n - 1];
            if (!target) return false;
            onSelect(target.id);
          },
        ]),
      ),
    [onSelect],
  );
  useKeyCommands(railKeys);
  /** The rail row that has the focus, if one does. */
  const focusedRow = (): string | null =>
    (document.activeElement as HTMLElement | null)?.closest?.('[data-rail-row]')?.getAttribute('data-rail-row') ?? null;
  // F2 renames the focused row, else the open session — not with a dialog up.
  useKeyCommand(
    'session.rename',
    () => {
      const id = focusedRow() ?? activeSessionId;
      if (!id) return false;
      setRenamingId(id);
    },
    { enabled: !!onRename },
  );

  const shownIds = visible.map((s) => s.id);
  // Alt+↑/↓ (by default: `row.move-up/down`) moves the focused row, else the open session, up or down the list (Mine only).
  const moveFocused = (delta: -1 | 1) => () => {
    const id = focusedRow() ?? activeSessionId;
    if (!id || !canReorder) return false;
    const i = shownIds.indexOf(id);
    if (i < 0) return false;
    if (delta < 0 && i > 0) move(id, shownIds[i - 1]);
    if (delta > 0 && i < shownIds.length - 1) move(id, shownIds[i + 2] ?? null);
  };
  useKeyCommand('row.move-up', moveFocused(-1));
  useKeyCommand('row.move-down', moveFocused(1));
  const shownKey = shownIds.join(',');
  useEffect(() => {
    onShownChange?.(shownKey ? shownKey.split(',') : []);
  }, [shownKey, onShownChange]);
  // The order saved is the view's own, before nesting: a child shown under its coordinator isn't stored there (review).
  const flatIds = useMemo(() => flat.flatMap((g) => g.sessions.map((x) => x.id)), [flat]);
  const move = (id: string, beforeId: string | null) => {
    if (canReorder) onReorder?.(moveSession(flatIds, id, beforeId, order ?? []));
  };
  // Dropped into another group: it moves there (pinned, a section, or out of one). Never into or out of Older.
  const moveToGroup = (id: string, g: RailGroup<SessionSummary> | undefined) => {
    if (!canPlace || !g || g.key === OLDER_GROUP || inOlder(id) || groupOf.get(id)?.key === g.key) return;
    onPlace?.(id, placeForGroup(g));
  };
  const endDrag = () => {
    setDragId(null);
    setDrop(null);
  };
  // A release does what the rail shows: the bar (or the highlighted heading) last drawn. The list takes the drop, not
  // the row under the pointer — between rows, or in the list's padding, there is none, and the browser showed 🚫 and
  // did nothing while the bar still promised a move.
  const applyDrop = () => {
    if (dragId && drop) {
      if ('group' in drop)
        moveToGroup(
          dragId,
          groups.find((g) => g.key === drop.group),
        );
      else if (drop.id !== dragId) {
        moveToGroup(dragId, groupOf.get(drop.id));
        const i = shownIds.indexOf(drop.id);
        move(dragId, drop.before ? drop.id : (shownIds[i + 1] ?? null));
      }
    }
    endDrag();
  };

  const saveSectionName = async (name: string) => {
    const n = naming;
    if (!n || !onSections || !name) return;
    if (n.kind === 'rename') return onSections({ op: 'rename', id: n.sectionId, name });
    const id = newSectionId();
    await onSections({ op: 'add', id, name });
    if (n.sessionId) onPlace?.(n.sessionId, { pinned: false, section: id });
  };
  const moveSection = (id: string, by: -1 | 1) => void onSections?.({ op: 'move', id, by }).catch(() => {});

  /**
   * A row. `oneLine`: Project's row under a project heading; under Older, which mixes projects and names none, a row
   * keeps its two lines (the project among them), in every view. Under a titled group it is a piece of the group's
   * panel (`piece`: `panelPiece`'s classes). A color of its own is a bar at its left. Every row has the hover card (no
   * tooltip: two hovers would cover each other); a screen reader gets its state and the agent's line from a hidden
   * description, the whole card while it shows.
   */
  const renderRow = (s: SessionSummary, oneLine: boolean, piece: string) => {
    // Under its coordinator: indented, a guide line down its left (rail-views.ts nestUnderCoordinators).
    const depth = nest.depth.get(s.id) ?? 0;
    const kind = displayStatus(s);
    const isActive = s.id === activeSessionId;
    // Your name for it, when you gave one; else its branch (its `feat/` apart, drawn muted).
    const name = railName(s);
    const time = railTime(s, kind);
    const status = railStatus(s);
    const marks = railPrMarks(s, prsFor?.(s) ?? []);
    const summary = s.attention?.summary;
    const request = kind === 'needs_input' ? s.attention?.request : undefined;
    const descId = `wd-rail-desc-${s.id}`;
    // Your color for it: a bar at the row's left. Its project's color is only its name's on line 2 (and, in the
    // Project view, the heading's): a bar on every row of a project said nothing.
    const color = layout.places[s.id]?.color;
    const projectColor = layout.projectColors?.[s.target];
    const pieceStyle = depth ? ({ ['--rail-depth' as string]: String(depth) } as React.CSSProperties) : undefined;
    const colored = (color ? ` wd-rail-own ${tagClass(color)}` : '') + piece + (depth ? ' wd-rail-child' : '');
    if (onRename && renamingId === s.id) {
      return (
        <li key={s.id} className={colored.trim() || undefined} style={pieceStyle}>
          <RenameRow
            session={s}
            dot={<StatusIcon kind={kind} />}
            onDone={() => setRenamingId(null)}
            onSave={(title) => onRename(s.id, title)}
          />
        </li>
      );
    }
    const over = drop && 'id' in drop && drop.id === s.id && dragId !== s.id ? drop : null;
    // The one status: what waits on you is a status Badge, "snoozed" / "in review" small quiet text. No hover of its
    // own: the card says it.
    const statusEl =
      status?.kind === 'owed' ? (
        <span className={owedBadgeClass(status.owed, ' wd-dash-rail-status-pill')}>{status.text}</span>
      ) : (
        status && (
          <span className={'wd-dash-rail-status ' + (status.kind === 'snoozed' ? 'wd-rail-slot-snoozed' : 'wd-rail-slot-waiting')}>
            {status.text}
          </span>
        )
      );
    const nameEl = (
      <span className={'wd-dash-rail-name' + (name.named ? '' : ' wd-mono')} data-rail-fill>
        {name.prefix && <span className="wd-dash-rail-prefix">{name.prefix}</span>}
        {name.rest}
      </span>
    );
    const colorEl = color && <span className="wd-visually-hidden">Color: {RAIL_COLOR_LABEL[color]}</span>;
    return (
      <li
        key={s.id}
        draggable={canReorder || canPlace}
        className={
          (dragId === s.id ? 'wd-dash-rail-dragging' : '') +
          (over ? (over.before ? ' wd-dash-rail-drop-before' : ' wd-dash-rail-drop-after') : '') +
          colored
        }
        style={pieceStyle}
        onDragStart={(e) => {
          if (!canReorder && !canPlace) return;
          hideCard();
          setDragId(s.id);
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', s.id);
        }}
        onDragOver={(e) => {
          if (!dragId) return;
          if (inOlder(dragId) !== inOlder(s.id)) {
            // Across Older's edge: no drop here (a release moves nothing).
            if (drop) setDrop(null);
            return;
          }
          e.preventDefault();
          const r = e.currentTarget.getBoundingClientRect();
          const before = e.clientY < r.top + r.height / 2;
          if (!over || over.before !== before) setDrop({ id: s.id, before });
        }}
        onDragEnd={endDrag}
      >
        <button
          type="button"
          className={
            'wd-dash-rail-item' +
            (oneLine ? ' wd-dash-rail-item-compact' : '') +
            (isActive ? ' wd-dash-rail-item-active' : '') +
            ((kind === 'needs_input' || !!owedBadge(s)) && !s.snoozed ? ' wd-dash-rail-item-unseen' : '')
          }
          onClick={() => {
            hideCard();
            onSelect(s.id);
          }}
          onContextMenu={(e) => {
            hideCard();
            if (!onRename && !menuFor && !onPlace) return;
            e.preventDefault();
            setMenu({ id: s.id, x: e.clientX, y: e.clientY });
          }}
          {...rowHandlers(s.id)}
          aria-describedby={card?.id === s.id ? CARD_DESCRIBED_BY : descId}
          data-rail-row={s.id}
        >
          <StatusIcon kind={kind} labelled muted={!!s.snoozed} />
          {/* Every row the same four places: its name and a time, then its project (and branch, when you named
              it) and one status, with `keep` and its PRs at the right: pills when all fit, else dots. The rest is in the tooltip. */}
          {oneLine ? (
            // Project: one line. Its heading says the project; `keep`, the branch of one you named and the rest are in the card.
            <span className="wd-dash-rail-lines">
              <span className="wd-dash-rail-line">
                {s.baseCheckout && <HomeIcon />}
                {nameEl}
                {colorEl}
                {statusEl}
                <RailPrMarks marks={marks} plain />
                <span className={'wd-dash-rail-slot ' + time.cls}>{time.text}</span>
              </span>
            </span>
          ) : (
            <span className="wd-dash-rail-lines">
              <span className="wd-dash-rail-line">
                {nameEl}
                {colorEl}
                <span className={'wd-dash-rail-slot ' + time.cls}>{time.text}</span>
              </span>
              <span className="wd-dash-rail-line wd-dash-rail-sub">
                <span className="wd-dash-rail-summary" data-rail-fill>
                  {projectColor ? (
                    <span
                      className="wd-rail-project"
                      style={{ ['--rail-project' as string]: `var(--tag-${projectColor})` } as React.CSSProperties}
                    >
                      {s.target}
                    </span>
                  ) : (
                    s.target
                  )}
                  {name.named ? ` · ${s.branch}` : ''}
                </span>
                {statusEl}
                {/* Kept once its PR merges (its menu's Keep after its PR merges): said on the row, beside the PRs it is about. */}
                {s.keepAfterMerge && (
                  <Badge dashed className="wd-rail-keep">
                    keep
                  </Badge>
                )}
                <RailPrMarks marks={marks} plain />
              </span>
            </span>
          )}
        </button>
        {/* What its card says first, for a screen reader while no card shows (the row points at it). */}
        <span id={descId} hidden>
          {DISPLAY_LABEL[kind]}
          {summary ? ` — ${summary}` : ''}
          {request ? `: ${request.tool} ${request.detail}` : ''}
        </span>
        {/* The guide line down its left folds the sessions its coordinator started (asked for: the line that said
            "N started by it" took a row of its own; folded, one slim line says how many and who needs you). */}
        {guideOf(s.id)}
      </li>
    );
  };

  return (
    <aside className="wd-dash-rail" role="navigation" aria-label="Sessions" data-tour="rail">
      {/* The view switch, the legend and New worktree. Finding a session by name is the switcher (QuickSwitcher, `palette.sessions`). */}
      <header className="wd-dash-rail-header">
        <Segmented
          kind="tabs"
          className="wd-dash-rail-views"
          label="Group the sessions by"
          options={RAIL_VIEWS}
          value={view}
          onChange={changeView}
        />
        {/* A rail too narrow for the three (rail.css's container query): one button naming the view, a menu of the three. */}
        <button
          type="button"
          className="wd-dash-rail-view-pick"
          aria-haspopup="menu"
          aria-expanded={viewMenu !== null}
          title="Group the sessions by"
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            setViewMenu(viewMenu ? null : { x: r.left, y: r.bottom + 4 });
          }}
        >
          {RAIL_VIEWS.find((v) => v.value === view)?.label}
          <span aria-hidden="true" className="wd-dash-rail-view-caret">
            ▾
          </span>
        </button>
        {/* One piece: in a rail too narrow for one row the two go to the next row together. */}
        <span className="wd-dash-rail-actions">
          <StatusLegend />
          <button type="button" className="wd-dash-rail-new" onClick={() => onNewWorktree()} title="New worktree" aria-label="New worktree">
            +
          </button>
        </span>
      </header>
      {drafts.length > 0 && (
        <ul className="wd-dash-rail-drafts" aria-label="New sessions not created yet">
          {drafts.map((d) => {
            const id = d.id;
            const project = d.summary?.project ?? d.initial?.target ?? '';
            const branch = d.summary?.branch ?? d.initial?.branch ?? '';
            return (
              <li key={id} className="wd-dash-rail-draft">
                <button
                  type="button"
                  className={'wd-dash-rail-item wd-dash-rail-item-draft' + (id === activeSessionId ? ' wd-dash-rail-item-active' : '')}
                  onClick={() => onSelect(id)}
                  title="New session: not created yet. Its text and settings are kept while you look at other sessions."
                >
                  <span className="wd-dash-rail-lines">
                    <span className="wd-dash-rail-line">
                      <span className="wd-dash-rail-name">{branch || 'New session'}</span>
                      <span className="wd-dash-rail-slot">draft</span>
                    </span>
                    <span className="wd-dash-rail-line wd-dash-rail-sub">
                      <span className="wd-dash-rail-summary">{project || 'no project yet'}</span>
                    </span>
                  </span>
                </button>
                {onDiscardDraft && (
                  <button
                    type="button"
                    className="wd-dash-rail-draft-discard"
                    onClick={() => onDiscardDraft(id)}
                    disabled={d.summary?.busy}
                    title="Discard this new session"
                    aria-label="Discard this new session"
                  >
                    ×
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {creating.length > 0 && (
        <ul className="wd-rail-creating" aria-label="Being created">
          {creating.map((c) => (
            <CreatingRow key={c.opId} creation={c} />
          ))}
        </ul>
      )}
      {!anySessions && drafts.length === 0 && creating.length === 0 ? (
        <p className="wd-dash-rail-empty">No worktrees yet. Click + to create one.</p>
      ) : (
        <ul
          className="wd-dash-rail-list"
          onScroll={hideCard}
          onDragOver={(e) => {
            // Anywhere in the list while a row is dragged (a row or a heading set where first): keep the drop allowed.
            if (dragId && drop) e.preventDefault();
          }}
          onDragLeave={(e) => {
            // Out of the list: no bar, and a release there moves nothing. Told by where the pointer is, not
            // relatedTarget, which WebKit (the macOS app) leaves null going from one row to the next.
            if (!dragId) return;
            const r = e.currentTarget.getBoundingClientRect();
            if (e.clientX <= r.left || e.clientX >= r.right || e.clientY <= r.top || e.clientY >= r.bottom) setDrop(null);
          }}
          onDrop={(e) => {
            e.preventDefault();
            applyDrop();
          }}
        >
          {mine && naming?.kind === 'new' && (
            <li>
              <SectionNameInput initial="" placeholder="New section name" onSave={saveSectionName} onDone={() => setNaming(null)} />
            </li>
          )}
          {groups.map((g) => {
            const isFoldedNow = folded(g.key);
            const rows = rowsOf(g);
            const older = g.key === OLDER_GROUP;
            const project = projectOfGroup(g.key);
            const dropHere = drop && 'group' in drop && drop.group === g.key;
            // Every titled group but Older is a panel: its heading on top, its rows under it; a project's heading in
            // its color, the rest neutral. Older is a label over plain rows.
            const panel = g.title !== null && !older;
            const projectColor = project !== null ? layout.projectColors?.[project] : undefined;
            const showEmpty = mine && !isFoldedNow && g.sessions.length === 0;
            // On the heading and on the field that takes its place while a section is renamed, so the panel keeps its top.
            const headPiece = panel
              ? ' wd-rail-panel wd-rail-panel-head' + (rows.length === 0 && !showEmpty ? ' wd-rail-panel-end' : '')
              : '';
            const home = project !== null ? cardHome(g.sessions) : null;
            return [
              g.title !== null &&
                (naming?.kind === 'rename' && naming.sectionId === g.sectionId ? (
                  <li key={`h:${g.key}`} className={headPiece.trim()}>
                    <SectionNameInput
                      initial={g.title}
                      placeholder="Section name"
                      onSave={saveSectionName}
                      onDone={() => setNaming(null)}
                    />
                  </li>
                ) : (
                  <GroupHeading
                    key={`h:${g.key}`}
                    name={g.title}
                    count={g.sessions.length}
                    folded={isFoldedNow}
                    onToggle={() => toggle(g.key)}
                    hint={
                      g.sectionId
                        ? 'Fold or unfold; right-click to rename, move or remove it'
                        : older
                          ? 'Sessions not entered in the last 14 days and not running. Fold or unfold'
                          : 'Fold or unfold'
                    }
                    piece={(dropHere ? ' wd-dash-rail-group-drop' : '') + headPiece}
                    project={
                      project !== null
                        ? {
                            color: projectColor,
                            open: home
                              ? { title: `Open ${project}'s own checkout (${home.branch})`, run: () => onSelect(home.id) }
                              : undefined,
                            onNew: () => onNewWorktree(project),
                          }
                        : undefined
                    }
                    onMenu={g.sectionId && onSections ? (x, y) => setSectionMenu({ id: g.sectionId!, x, y }) : undefined}
                    onDragOver={(e) => {
                      if (!dragId || !canPlace) return;
                      if (older || inOlder(dragId)) {
                        // Older is not a section: nothing goes into it or out of it.
                        if (drop) setDrop(null);
                        return;
                      }
                      e.preventDefault();
                      if (!dropHere) setDrop({ group: g.key });
                    }}
                  />
                )),
              ...(() => {
                // Each row, and under a coordinator the line that folds its sessions: the last of them ends the panel.
                // No kids line in a folded group: only the open row shows there (review: it drew "▾" with nothing under it).
                const items = rows.flatMap((s) => [
                  { kind: 'row' as const, s },
                  // Only while they are folded: open, the guide line down their left is what folds them.
                  ...(!isFoldedNow && (nest.kids.get(s.id)?.length ?? 0) > 0 && folded(kidsKey(s.id))
                    ? [{ kind: 'kids' as const, s }]
                    : []),
                ]);
                return items.map((it, i) => {
                  const piece = panelPiece(panel, i === items.length - 1 && !showEmpty);
                  if (it.kind === 'row') return renderRow(it.s, compact && !older, piece);
                  const key = kidsKey(it.s.id);
                  const shut = folded(key);
                  const fam = familyOf(it.s.id);
                  const depth = (nest.depth.get(it.s.id) ?? 0) + 1;
                  return (
                    <li
                      key={`k:${it.s.id}`}
                      className={'wd-rail-kids wd-rail-kids-folded' + piece}
                      style={{ ['--rail-depth' as string]: String(depth) } as React.CSSProperties}
                    >
                      <Button
                        variant="quiet"
                        size="sm"
                        className="wd-rail-kids-toggle"
                        aria-expanded={false}
                        onClick={() => toggle(key)}
                        title="Show the sessions it started"
                        aria-label={`Show the ${fam.started} ${fam.started === 1 ? 'session' : 'sessions'} it started`}
                      >
                        <span aria-hidden="true">▸</span> {fam.started} started
                        {shut && fam.needs > 0 && (
                          <span className="wd-rail-kids-needs">
                            {' '}
                            · {fam.needs} need{fam.needs === 1 ? 's' : ''} you
                          </span>
                        )}
                      </Button>
                    </li>
                  );
                });
              })(),
              showEmpty && (
                <li key={`e:${g.key}`} className={'wd-dash-rail-group-empty' + panelPiece(panel, true)}>
                  {g.sectionId
                    ? `Drag a session here, or right-click one → Move to “${g.title}”.`
                    : 'Drag a session here to unpin it or take it out of its section.'}
                </li>
              ),
            ];
          })}
        </ul>
      )}
      {card &&
        (() => {
          const s = visible.find((x) => x.id === card.id);
          if (!s) return null;
          const kind = displayStatus(s);
          const prs = prsFor?.(s) ?? [];
          const color = layout.places[s.id]?.color;
          const at = visible.indexOf(s);
          const other = otherBranchText(s);
          const behind = behindText(s);
          // After its PRs (the card lists them): where its checkout really is, what it is stacked on, how far behind,
          // its automatic title, what you owe, then the details, and its key (Alt+1…9).
          const notes = [
            [other, s.stackedOn ? `stacked on ${s.stackedOn.branch}` : '', behind].filter(Boolean).join(' · '),
            s.title && !s.titleIsYours ? s.title : '',
            owedBadge(s)?.title ?? '',
            s.keepAfterMerge ? KEEP_TITLE : '',
            railDetails(s, new Date(), null, accounts).trim(),
            color ? `Color: ${RAIL_COLOR_LABEL[color]}` : '',
            at >= 0 && at < 9 ? keyLabel(`nav.rail-${at + 1}`) : '',
          ].filter(Boolean);
          return (
            <RailHoverCard
              at={card}
              card={railCard(s, kind, prs)}
              notes={notes}
              session={s}
              answering={answering[s.id]}
              answerError={answerError[s.id]}
              // Answered: the card has done its part. Refused: it stays, saying why.
              onAnswer={(x, choice) => void answer(x, choice).then((ok) => ok && hideCard())}
              cardEl={cardEl}
              handlers={cardHandlers}
            />
          );
        })()}
      {menu && (
        <Menu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          items={(() => {
            const s = sessions.find((x) => x.id === menu.id);
            if (!s) return [];
            const rename = onRename ? [{ label: 'Rename', hint: keyLabel('session.rename'), run: () => setRenamingId(menu.id) }] : [];
            const place = onPlace
              ? railMenuItems(s, layout, {
                  place: (x, patch) => onPlace(x.id, patch),
                  // A section is Mine's: from State, name it there, where it will show.
                  newSection: (x) => {
                    if (!mine) changeView('mine');
                    setNaming({ kind: 'new', sessionId: x.id });
                  },
                })
              : [];
            const rest = menuFor ? menuFor(s).map((item, i) => (i === 0 ? { ...item, separated: true } : item)) : [];
            return [...rename, ...place, ...rest];
          })()}
        />
      )}
      {viewMenu && (
        <Menu
          x={viewMenu.x}
          y={viewMenu.y}
          onClose={() => setViewMenu(null)}
          items={RAIL_VIEWS.map((v) => ({ label: v.label, hint: v.hint, checked: v.value === view, run: () => changeView(v.value) }))}
        />
      )}
      {sectionMenu && (
        <Menu
          x={sectionMenu.x}
          y={sectionMenu.y}
          onClose={() => setSectionMenu(null)}
          items={[
            { label: 'Rename section', run: () => setNaming({ kind: 'rename', sectionId: sectionMenu.id }) },
            { label: 'Move up', run: () => moveSection(sectionMenu.id, -1) },
            { label: 'Move down', run: () => moveSection(sectionMenu.id, 1) },
            { label: 'New section…', run: () => setNaming({ kind: 'new', sessionId: null }), separated: true },
            {
              label: 'Remove section',
              hint: 'its sessions stay',
              danger: true,
              separated: true,
              run: () => void onSections?.({ op: 'remove', id: sectionMenu.id }).catch(() => {}),
            },
          ]}
        />
      )}
    </aside>
  );
}

/**
 * A group's heading, the one for every view: fold it, its name, its count. A project's (`project`) has its color, a name
 * that is a button of its own (it opens the repo's own checkout when that has a session, else folds too), and a +.
 */
function GroupHeading({
  name,
  count,
  folded,
  onToggle,
  hint,
  piece,
  project,
  onMenu,
  onDragOver,
}: {
  name: string;
  count: number;
  folded: boolean;
  onToggle: () => void;
  /** The fold button's tooltip. */
  hint: string;
  /** Its classes in its panel, and as a drop target. */
  piece: string;
  project?: { color?: RailColor; open?: { title: string; run: () => void }; onNew: () => void };
  /** Its right-click menu, at a point (a section's). */
  onMenu?: (x: number, y: number) => void;
  onDragOver: (e: React.DragEvent) => void;
}) {
  const total = <span className="wd-dash-rail-group-count">{count}</span>;
  return (
    <li
      className={'wd-dash-rail-group' + (project ? ' wd-dash-rail-group-project' : '') + piece}
      style={project?.color ? ({ ['--rail-group' as string]: `var(--tag-${project.color})` } as React.CSSProperties) : undefined}
      onDragOver={onDragOver}
    >
      <button
        type="button"
        className={'wd-dash-rail-group-toggle' + (project ? ' wd-rail-group-fold' : '')}
        aria-expanded={!folded}
        aria-label={project ? `${folded ? 'Unfold' : 'Fold'} ${name}` : undefined}
        title={hint}
        onClick={onToggle}
        onContextMenu={(e) => {
          if (!onMenu) return;
          e.preventDefault();
          onMenu(e.clientX, e.clientY);
        }}
      >
        <span className="wd-dash-rail-group-caret" aria-hidden="true">
          {folded ? '▸' : '▾'}
        </span>
        {!project && <span className="wd-dash-rail-group-name">{name}</span>}
        {!project && total}
      </button>
      {project && (
        <>
          <button type="button" className="wd-rail-group-link" onClick={project.open?.run ?? onToggle} title={project.open?.title ?? hint}>
            {name}
          </button>
          {total}
          <button
            type="button"
            className="wd-dash-rail-group-add"
            onClick={project.onNew}
            title={`New worktree in ${name}`}
            aria-label={`New worktree in ${name}`}
          >
            +
          </button>
        </>
      )}
    </li>
  );
}

/** A repo's own checkout, under its project's heading (first, and what the heading's name opens). */
function HomeIcon() {
  return (
    <svg className="wd-rail-home" width="11" height="11" viewBox="0 0 12 12" role="img" aria-label="Its own checkout">
      <title>Its own checkout</title>
      <path d="M2 6 L6 2.5 L10 6 M3.2 5 V10 H8.8 V5" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" />
    </svg>
  );
}

const COLLAPSED_KEY = 'work-web:rail-collapsed';
/** In the stored list: you opened Older, which starts folded. */
const OLDER_OPEN = 'older:open';

/**
 * The stored list's entry that turns a heading from how it starts: a heading's key once you folded it (they start
 * unfolded); for Older, which starts folded, `older:open` once you opened it.
 */
function foldMark(key: string): string {
  return key === OLDER_GROUP ? OLDER_OPEN : key;
}

/** Is this heading folded, by the stored list? Older is until you open it; the rest are once you fold them. */
function isFolded(stored: ReadonlySet<string>, key: string): boolean {
  return key === OLDER_GROUP ? !stored.has(OLDER_OPEN) : stored.has(key);
}

/** Which groups you folded (and whether you opened Older): this browser's, not every window's (a view preference). */
function readCollapsed(): Set<string> {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? '[]');
    return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}

function writeCollapsed(keys: Set<string>): void {
  try {
    localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...keys]));
  } catch {
    /* storage blocked: it just won't be remembered */
  }
}

/** A section's name being typed: Enter saves, Esc or leaving it cancels. */
function SectionNameInput({
  initial,
  placeholder,
  onSave,
  onDone,
}: {
  initial: string;
  placeholder: string;
  onSave: (name: string) => Promise<void> | void;
  onDone: () => void;
}) {
  const [draft, setDraft] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = () => {
    const name = draft.trim();
    if (!name) return onDone();
    setSaving(true);
    Promise.resolve(onSave(name)).then(onDone, (err: Error) => {
      setSaving(false);
      setError(err.message);
    });
  };
  return (
    <div className="wd-dash-rail-group wd-dash-rail-group-naming">
      <Input
        compact
        className="wd-dash-rail-rename"
        autoFocus
        value={draft}
        disabled={saving}
        maxLength={MAX_SECTION_NAME}
        placeholder={placeholder}
        aria-label={placeholder}
        title={error ?? 'Enter to save, Esc to cancel'}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => !saving && onDone()}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            save();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            onDone();
          }
        }}
      />
      {error && <span className="wd-dash-rail-group-error">⚠ {error}</span>}
    </div>
  );
}

/** A rail row being renamed: Enter saves, Esc or leaving it cancels. */
function RenameRow({
  session,
  dot,
  onSave,
  onDone,
}: {
  session: SessionSummary;
  dot: React.ReactNode;
  onSave: (title: string) => Promise<void>;
  onDone: () => void;
}) {
  const [draft, setDraft] = useState(session.titleIsYours ? (session.title ?? '') : '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = () => {
    setSaving(true);
    setError(null);
    onSave(draft.trim()).then(onDone, (err: Error) => {
      setSaving(false);
      setError(err.message);
    });
  };
  return (
    <div className="wd-dash-rail-item wd-dash-rail-item-renaming">
      {dot}
      <span className="wd-dash-rail-lines">
        <Input
          compact
          className="wd-dash-rail-rename"
          autoFocus
          value={draft}
          disabled={saving}
          placeholder={session.title ?? 'Name this session'}
          aria-label={`Name for ${session.branch || session.target}`}
          title={error ?? 'Enter to save, Esc to cancel; empty goes back to the automatic name'}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => !saving && onDone()}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              save();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              onDone();
            }
          }}
        />
        <span className="wd-dash-rail-line wd-dash-rail-sub">
          <span className="wd-dash-rail-summary">{error ? `⚠ ${error}` : `${session.target} · ${session.branch}`}</span>
        </span>
      </span>
    </div>
  );
}

/** A worktree being made: its name, what it is doing, and a bar that fills as the repos are done. Its log is the tooltip. */
function CreatingRow({ creation }: { creation: Creation }) {
  const fraction = creationFraction(creation.progress);
  const log = creation.progress?.log ?? [];
  return (
    <li
      className="wd-rail-creating-row"
      title={log
        .slice(-12)
        .map((l) => `${logMark(l.kind)} ${l.text}`)
        .join('\n')}
    >
      <span className="wd-rail-creating-name">{creationTitle(creation)}</span>
      <span className="wd-rail-creating-what">{progressLabel(creation.progress, creation.waiting)}</span>
      <span className="wd-rail-creating-last">{log.length ? `${logMark(log[log.length - 1].kind)} ${log[log.length - 1].text}` : ' '}</span>
      <progress
        className="wd-rail-creating-bar"
        aria-label={`Creating ${creationTitle(creation)}`}
        {...(fraction === null ? {} : { max: 1, value: fraction })}
      />
    </li>
  );
}
