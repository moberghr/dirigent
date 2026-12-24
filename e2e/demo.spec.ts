import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test, expect, type Page } from '@playwright/test';

/**
 * `dirigent web --demo` end to end: the built binary, the real SPA, the
 * simulated API. Run under an EMPTY home and assert afterwards that it
 * created no state there — the demo touches no repos, agents or ~/.work.
 */

const BIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'bin.js');
let home: string;
let child: ChildProcess;
let url: string;

/** Ship lives in the session header's ⋯ menu. */
/** Runs a command from the palette (Ctrl+Shift+P): the way to one with no key by default (only the leader's). */
// A `Mod+` key (core/settings/keymap.ts) is ⌘ on a Mac, where Ctrl is a key of its own: press it as ControlOrMeta.
async function runCommand(page: Page, title: string) {
  await page.keyboard.press('ControlOrMeta+Shift+KeyP');
  const palette = page.getByRole('dialog', { name: 'Run a command' });
  await palette.getByRole('combobox').fill(`>${title}`);
  await expect(palette.getByRole('option').first()).toContainText(title);
  await page.keyboard.press('Enter');
  await expect(palette).toHaveCount(0);
}

async function shipFromMenu(page: Page) {
  await page.getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name: /^Ship/ }).click();
}

test.beforeEach(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'work-demo-'));
  child = spawn(process.execPath, [BIN, 'web', '--demo', '--no-open'], {
    env: { ...process.env, HOME: home, USERPROFILE: home, NO_COLOR: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  url = await new Promise<string>((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => reject(new Error(`demo did not start: ${out}`)), 20_000);
    const onData = (d: Buffer) => {
      out += d.toString();
      const m = out.match(/DEMO at (http:\/\/127\.0\.0\.1:\d+\/)/);
      if (m) {
        clearTimeout(timer);
        resolve(m[1]);
      }
    };
    child.stderr!.on('data', onData);
    child.stdout!.on('data', onData);
  });
});
test.afterEach(async () => {
  child.kill();
  await new Promise((r) => setTimeout(r, 300));
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

test('the real dashboard runs on simulated data, and nothing real is touched', async ({ page }) => {
  await page.goto(`${url}#/inbox`);
  await expect(page.locator('.wd-inbox-rank-0 .wd-inbox-row')).toContainText('feat/invoice-export');
  await expect(page).toHaveTitle(/\(\d+\) Dirigent/);

  // Answer the blocked agent in its (simulated) terminal.
  await page.locator('.wd-inbox-rank-0 .wd-inbox-row', { hasText: 'feat/invoice-export' }).click();
  await expect(page).toHaveURL(/\/term$/);
  await page.locator('.wd-pty-host .xterm').click();
  await page.keyboard.type('1');
  await page.keyboard.press('Enter');
  await expect(page.locator('.wd-session-status, .wd-session-detail')).toContainText(/Working/);

  // Ship half of the group.
  const shopRow = page.locator('.wd-dash-rail-item', { hasText: 'feat/checkout-v2' });
  await shopRow.click();
  await shipFromMenu(page);
  const panel = page.getByRole('dialog', { name: 'Ship session' });
  await panel.getByRole('button', { name: 'Create PR' }).click();
  await expect(panel.locator('.wd-ship-results')).toContainText('PR opened');
  await expect(panel).toContainText('checks still running');
  // Simulated checks go green after a few seconds; reopen to re-check.
  await page.waitForTimeout(7_000);
  await page.keyboard.press('Escape');
  await shipFromMenu(page);
  await panel.getByLabel('Merge frontend').uncheck();
  await panel.getByRole('button', { name: 'Merge 1…' }).click();
  await panel.getByRole('alertdialog', { name: 'Confirm merge' }).getByRole('button', { name: 'Confirm merge' }).click();
  await expect(panel).toContainText('✓ merged');

  // Nothing but the startup debug log was written into this HOME.
  // (A first install's folder is ~/.dirigent; ~/.work is looked at too, so neither name hides a write.)
  const created = ['.dirigent', '.work'].flatMap((d) => (fs.existsSync(path.join(home, d)) ? fs.readdirSync(path.join(home, d)) : []));
  expect(created.filter((f) => !f.startsWith('debug.log'))).toEqual([]);
  expect(fs.existsSync(path.join(home, '.claude'))).toBe(false);
});

test('the Changes picker narrows the diff to a turn: the last, or any one of them', async ({ page }) => {
  await page.goto(url);
  await page.locator('.wd-dash-rail-item', { hasText: 'fix/login-redirect' }).click();
  await page.getByRole('tab', { name: /^Diff/ }).click();
  const files = page.locator('.wd-web-review-main article');
  await expect(files).toHaveCount(2);

  const picker = page.locator('.wd-history-btn');
  await picker.click();
  await page.locator('.wd-checkpoint-pop-preset', { hasText: 'Last turn' }).click();
  await expect(picker).toContainText('Last turn');
  await expect(files).toHaveCount(1);
  await expect(files).toContainText('src/auth.test.ts');

  await picker.click();
  await page.locator('.wd-history-row', { hasText: 'Implemented the change' }).click();
  await expect(picker).toContainText('Turn 1 · Implemented the change');
  await expect(files).toHaveCount(1);
  await expect(files).not.toContainText('auth.test.ts');
  await expect(files).toContainText('src/auth.ts');

  await page.getByRole('tab', { name: 'Uncommitted' }).click();
  await expect(files).toHaveCount(2);
});

test('revert a file from the diff, and Claude is told', async ({ page }) => {
  await page.goto(url);
  await page.locator('.wd-dash-rail-item', { hasText: 'fix/login-redirect' }).click();
  await page.getByRole('tab', { name: /^Diff/ }).click();
  const files = page.locator('.wd-web-review-main article');
  await expect(files).toHaveCount(2);

  await page.getByRole('button', { name: 'Revert file: src/auth.test.ts' }).click();
  // Asked in the page (state/ask.ts), never the browser's own pop-up.
  await page.getByRole('alertdialog').getByRole('button', { name: 'Revert' }).click();
  await expect(files).toHaveCount(1);
  await expect(files).not.toContainText('auth.test.ts');
  await expect(page.locator('.wd-web-review-sidebar, .wd-comments-panel').first()).toContainText('I reverted your uncommitted change');

  // Not offered where it would mean rewriting history.
  await page.getByRole('tab', { name: 'Since branch' }).click();
  await expect(page.getByRole('button', { name: /^Revert/ })).toHaveCount(0);
});

test('a finished session notifies only when you are not looking, and the click jumps to it', async ({ page }) => {
  // Record notifications instead of showing real ones.
  await page.addInitScript(() => {
    const w = window as unknown as { __notes: Array<{ title: string; click: () => void }> };
    w.__notes = [];
    class N {
      static permission = 'granted';
      static requestPermission = async () => 'granted';
      onclick: (() => void) | null = null;
      constructor(public title: string) {
        w.__notes.push({ title, click: () => this.onclick?.() });
      }
      close() {}
    }
    (window as unknown as { Notification: unknown }).Notification = N;
  });
  await page.goto(`${url}#/inbox`);
  // Granted: nothing left to offer (the Inbox says nothing about it then).
  await expect(page.locator('.wd-tab-inbox h1')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Enable notifications' })).toHaveCount(0);

  // Answer the blocked agent, then look elsewhere while it works.
  await page.locator('.wd-inbox-rank-0 .wd-inbox-row', { hasText: 'feat/invoice-export' }).click();
  await page.locator('.wd-pty-host .xterm').click();
  await page.keyboard.type('1');
  await page.keyboard.press('Enter');
  await page.locator('.wd-dash-rail-item', { hasText: 'fix/login-redirect' }).click();

  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __notes: Array<{ title: string }> }).__notes.map((n) => n.title)), {
      timeout: 20_000,
    })
    .toContain('Finished — api · feat/invoice-export');
  await page.evaluate(() =>
    (window as unknown as { __notes: Array<{ title: string; click: () => void }> }).__notes
      .find((n) => n.title.startsWith('Finished'))!
      .click(),
  );
  await expect(page.locator('.wd-dash-rail-item[aria-current], .wd-dash-rail-item-active').first()).toContainText('feat/invoice-export');
});

test('start a worktree dev server and get a preview link on its port', async ({ page }) => {
  await page.goto(url);
  await page.locator('.wd-dash-rail-item', { hasText: 'fix/login-redirect' }).click();
  // Nothing runs yet: no chip; ⋯ starts it on the worktree's port.
  const chip = page.locator('.wd-dev-chip');
  await expect(chip).toHaveCount(0);
  await page.getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name: /Start dev server/ }).click();
  await expect(chip).toContainText(/:\d+/);
  await expect(chip.getByRole('link', { name: 'Preview ↗' })).toHaveAttribute('href', /^http:\/\/localhost:\d+\/$/, { timeout: 10_000 });
  await chip.getByRole('button', { name: /Stop/ }).click();
  await expect(chip.getByRole('link', { name: 'Preview ↗' })).toHaveCount(0);
});

test('failing CI is one line under the header; the PR tab has the rest, and Claude fixes it on request', async ({ page }) => {
  await page.goto(url);
  await page.locator('.wd-dash-rail-item', { hasText: 'chore/deps-update' }).click();
  const bar = page.locator('.wd-needs-you');
  await expect(bar).toContainText('#212 checks failing');
  await bar.getByRole('button', { name: 'PR tab ▸' }).click();
  await expect(page).toHaveURL(/\/pr$/);
  const pr = page.locator('.wd-pr-section', { hasText: '#212' });
  await expect(pr).toContainText('Checks failing: test (node 22), typecheck');
  await pr.getByRole('button', { name: 'Ask Claude to fix' }).click();
  await expect(pr).toContainText('Sent to Claude ✓');
  await expect(pr).toContainText('Checks running', { timeout: 10_000 });
  await expect(pr).toContainText('Checks passing', { timeout: 15_000 });
  // The reply Claude drafted waits under its PR, to post.
  await expect(pr).toContainText('reply to post');
});

test('j/k never navigate while the Ship dialog is open, and a session switch closes it', async ({ page }) => {
  await page.goto(url);
  await page.locator('.wd-dash-rail-item', { hasText: 'feat/checkout-v2' }).click();
  await expect(page).toHaveURL(/#\/s\//);
  const before = page.url();
  await shipFromMenu(page);
  const panel = page.getByRole('dialog', { name: 'Ship session' });
  await expect(panel).toBeVisible();

  // Out of habit, j while the confirm is up: nothing moves.
  await page.keyboard.press('j');
  await page.keyboard.press('k');
  await expect(page).toHaveURL(before);
  await expect(page.locator('.wd-session-detail-branch')).toHaveText('feat/checkout-v2');
  await expect(panel).toBeVisible();

  // The backdrop blocks the rail; what CAN switch session under an open
  // dialog is a notification click or the browser (back, a pasted link).
  // That must close the dialog, not carry it over to the other session.
  const sessions = (await (await page.request.get(`${url}api/sessions`)).json()).sessions as Array<{ id: string; branch: string }>;
  const other = sessions.find((s) => s.branch === 'fix/login-redirect')!;
  await page.evaluate((id) => (location.hash = `#/s/${id}`), other.id);
  await expect(page.locator('.wd-session-detail-branch')).toHaveText('fix/login-redirect');
  await expect(page.getByRole('dialog', { name: 'Ship session' })).toHaveCount(0);
});

test('Alt+J/K walk the rail in the order it shows', async ({ page }) => {
  await page.goto(url);
  const rail = page.locator('.wd-dash-rail-item .wd-dash-rail-name');
  await expect(rail.first()).toBeVisible();
  const order = await rail.allTextContents();
  await page.locator('.wd-dash-rail-item').first().click();
  await expect(page.locator('.wd-session-detail-branch')).toHaveText(order[0]);
  // From the diff (which Alt+J/K keep).
  await page.getByRole('tab', { name: /^Diff/ }).click();
  await page.locator('body').click({ position: { x: 5, y: 5 } }); // keys go to the page, not a field
  for (const expected of order.slice(1, 4)) {
    await page.keyboard.press('Alt+j');
    await expect(page.locator('.wd-session-detail-branch')).toHaveText(expected);
  }
  await page.keyboard.press('Alt+k');
  await expect(page.locator('.wd-session-detail-branch')).toHaveText(order[2]);
});

test('a permission prompt is answered from the inbox, showing the command it allows', async ({ page }) => {
  await page.goto(`${url}#/inbox`);
  const item = page.locator('.wd-inbox-rank-0 .wd-inbox-item', { hasText: 'feat/invoice-export' });
  await expect(item.locator('.wd-inbox-request')).toHaveText('Bash npm test -- invoices');
  await item.getByRole('button', { name: 'Allow' }).click();
  // It leaves the Inbox (working is the rail's), which says what was allowed.
  await expect(page.locator('.wd-inbox-rank-0', { hasText: 'feat/invoice-export' })).toHaveCount(0);
  await expect(page.locator('.wd-inbox-rest')).toContainText(/\d+ working/);
  await expect(page.locator('.wd-dash-rail-item', { hasText: 'feat/invoice-export' })).toHaveAccessibleDescription(
    /Allowed Bash: npm test -- invoices/,
  );
});

test('"Review all" walks the finished sessions, each on its last turn, and Alt+I moves on', async ({ page }) => {
  await page.goto(`${url}#/inbox`);
  const done = page.locator('.wd-inbox-rank-1 .wd-inbox-item');
  await expect(done.first()).toBeVisible();
  const total = await done.count();
  expect(total).toBeGreaterThan(0);
  await page.getByRole('button', { name: 'Review all' }).click();

  const bar = page.locator('.wd-review-queue-bar');
  for (let i = 1; i <= total; i++) {
    await expect(bar).toContainText(`${i} of ${total}`);
    await expect(page.locator('.wd-history-btn')).toContainText('Last turn');
    await page.locator('body').press('Alt+i');
  }
  // Past the last one: back to the inbox, nothing left unseen.
  await expect(page).toHaveURL(/#\/inbox$/);
  await expect(page.locator('.wd-inbox-rank-1')).toHaveCount(0);
});

test('two sessions changing the same file are flagged, and the warning links to the other one', async ({ page }) => {
  await page.goto(`${url}#/sessions`);
  await page.locator('.wd-dash-rail-item', { hasText: 'feat/invoice-export' }).click();
  const chip = page.locator('.wd-session-strip .wd-overlap');
  await expect(chip).toContainText('Same files as chore/deps-update (1 file)');
  await expect(chip).toHaveAttribute('title', /api\/package\.json/);
  await chip.getByRole('button', { name: 'chore/deps-update' }).click();
  await expect(page.locator('.wd-session-strip .wd-overlap')).toContainText('Same files as feat/invoice-export');
});

test('a Jira issue on Start starts a session with a first prompt, opened on its terminal', async ({ page }) => {
  // The old Jira page's link still opens Issues (the address stays as it was).
  await page.goto(`${url}#/jira`);
  await expect(page).toHaveURL(/#\/jira$/);
  const jira = page.getByRole('region', { name: 'Jira issues assigned to you' });
  await jira.getByRole('button', { name: 'Start', exact: true }).first().click();
  const dialog = page.getByRole('dialog');
  const prompt = dialog.locator('textarea');
  await expect(prompt).toHaveValue(/^Work on [A-Z]+-\d+: /);
  // A pick that names its branch fills the field (the suggestion is only an empty field's placeholder).
  await expect(dialog.locator('input[name="branch"]')).toHaveValue(/^feat\/[A-Z]+-\d+$/);
  // More than one project: it is yours to pick (none is guessed for you).
  await dialog.getByPlaceholder('Type to find a project…').click();
  await dialog.getByRole('option').first().click();
  await prompt.fill('Work on it: add the export button');
  await dialog.getByRole('button', { name: 'Create and start' }).click();
  await expect(page).toHaveURL(/\/term$/);
  // Its Claude got the prompt: its summary says so — in the Sessions table (the session header no longer shows it).
  await page.goto(`${url}#/sessions`);
  await expect(page.locator('.wd-st-summary', { hasText: 'Work on it: add the export button' })).toBeVisible();
});

test('a saved prompt is sent to a session from its ⋯ menu, and shows in its comments on the Diff', async ({ page }) => {
  await page.goto(`${url}#/sessions`);
  await page.locator('.wd-dash-rail-item', { hasText: 'fix/login-redirect' }).click();
  await page.getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name: 'Send a prompt…' }).click();
  await page.getByRole('menuitem', { name: 'Add tests' }).click();
  await expect(page.locator('.wd-prompts-state')).toContainText('"Add tests"');
  await page.getByRole('tab', { name: /Diff/ }).click();
  await expect(page.locator('.wd-comments-panel')).toContainText('Add tests for what changed on this branch');
});

test('Today lists what each session did, and the palette gets there', async ({ page }) => {
  await page.goto(`${url}#/inbox`);
  // The keys are the dashboard's: once it's on screen (pressed while it loads, nothing hears them).
  await expect(page.getByRole('heading', { name: /^Inbox/ })).toBeVisible();
  await runCommand(page, 'Go to Today');
  await expect(page).toHaveURL(/#\/today$/);
  const card = page.locator('.wd-today-card', { hasText: 'feat/invoice-export' });
  await expect(card).toContainText('Add CSV export to the invoices endpoint');
  await expect(card).toContainText('needs your input');
  await card.locator('.wd-today-title').click();
  await expect(page).toHaveURL(/#\/s\/demo-api-feat-invoice-export\/diff$/);
});

test('Today is a view of Sessions, and Tasks is a panel in the top bar', async ({ page }) => {
  await page.goto(`${url}#/sessions`);
  await page.getByRole('button', { name: 'Today', exact: true }).click();
  await expect(page).toHaveURL(/#\/today$/);
  await expect(page.getByRole('tab', { name: 'Sessions' })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('button', { name: 'Now', exact: true }).click();
  await expect(page).toHaveURL(/#\/sessions$/);

  await page.getByRole('button', { name: 'Tasks', exact: true }).click();
  const panel = page.getByRole('dialog', { name: 'Tasks' });
  await expect(panel).toContainText('Rate-limit the public invoices API');
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  // The palette's Tasks opens it, and again closes it (a popover leaves the keys working).
  await runCommand(page, 'Tasks (open / close)');
  await expect(panel).toBeVisible();
  await runCommand(page, 'Tasks (open / close)');
  await expect(panel).toHaveCount(0);
});

test('a split-view diff lays its columns out at full width', async ({ page }) => {
  // A stray `.wd-context { display: inline-flex }` (the diff's own row class)
  // once shrank every cell to 50 px; the demo's data was fine, so only a
  // layout measurement catches it.
  await page.goto(`${url}#/s/demo-api-feat-invoice-export/diff`);
  const cell = page.locator('table.wd-diff-table.wd-side td.wd-content').first();
  await expect(cell).toBeVisible();
  const table = page.locator('table.wd-diff-table.wd-side').first();
  const [cellBox, tableBox] = await Promise.all([cell.boundingBox(), table.boundingBox()]);
  expect(cellBox!.width).toBeGreaterThan(tableBox!.width * 0.35); // ~half the table, minus line numbers
  await expect(cell).toHaveCSS('display', 'table-cell');
});

test('Today and Inbox scroll when their content is taller than the window', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 360 });
  for (const tab of ['today', 'inbox']) {
    await page.goto(`${url}#/${tab}`);
    const pane = page.locator(`.wd-tab-${tab}`);
    await expect(pane.locator(tab === 'today' ? '.wd-today-card' : '.wd-inbox-item').first()).toBeVisible();
    expect(await pane.evaluate((el) => el.scrollHeight > el.clientHeight), `${tab} is taller than the window`).toBe(true);
    // A real wheel, not scrollTop: script can scroll an overflow:hidden box.
    const box = (await pane.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height - 40);
    await page.mouse.wheel(0, 600);
    await expect.poll(() => pane.evaluate((el) => el.scrollTop), { message: `${tab} scrolls` }).toBeGreaterThan(0);
    await expect(pane.locator('.wd-tab-header')).toBeInViewport(); // header stays
  }
});

test('an approved, green PR comes back to the Inbox as ready to merge, and leaves once you have looked; one in review stays out', async ({
  page,
}) => {
  await page.goto(`${url}#/inbox`);
  const ready = page.locator('.wd-inbox-rank-2 .wd-inbox-item', { hasText: 'feat/order-history' });
  await expect(ready).toContainText('#209 ready to merge');
  await expect(page.locator('.wd-inbox-item', { hasText: 'feat/tax-report' })).toHaveCount(0);
  await expect(page.locator('.wd-inbox-rest')).toContainText('in review');
  await ready.getByRole('button', { name: 'Open' }).click();
  await expect(page.locator('.wd-session-strip .wd-pr-stage')).toHaveText('#209 · ready to merge');
  // Its row on the left carries the PR (its pill when there is room, else a dot), named for a screen reader; the row's
  // card says which on hover.
  await expect(
    page.locator('.wd-dash-rail-item', { hasText: 'feat/order-history' }).locator('.wd-rail-pr-marks > [role="link"]'),
  ).toHaveAttribute('aria-label', /#209 · ready to merge/);
  await page.goto(`${url}#/inbox`);
  await expect(page.locator('.wd-inbox-item', { hasText: 'feat/order-history' })).toHaveCount(0);
  // Seen: out of the Inbox, but the rail still says it's yours to merge (the badge), and the waiting one says in review.
  await expect(page.locator('.wd-dash-rail-item', { hasText: 'feat/order-history' }).locator('.wd-rail-slot-owed')).toHaveText('merge');
  await expect(page.locator('.wd-dash-rail-item', { hasText: 'feat/tax-report' }).locator('.wd-rail-slot-waiting')).toHaveText('in review');
});

test('Welcome walks the first run: folders, repos inline, the tools, then New worktree', async ({ page }) => {
  await page.goto(`${url}#/welcome`);
  await expect(page.getByRole('heading', { name: 'Welcome to Dirigent' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Your repos' }).locator('.wd-repos-row').first()).toBeVisible();
  await expect(page.getByRole('region', { name: 'Tools' })).toContainText('Claude Code');
  await page.getByRole('region', { name: 'Start' }).getByRole('button', { name: 'New worktree' }).click();
  await expect(page.locator('.wd-modal')).toBeVisible();
});

test('keyboard: Ctrl+/ lists the shortcuts, Alt+N opens New worktree, and an open session takes Alt+Shift+2, its menu and Archive', async ({
  page,
}) => {
  await page.goto(`${url}#/sessions`);
  await page.locator('body').press('ControlOrMeta+Slash');
  await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toContainText('Ship (push, PR, merge)…');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Alt+n');
  await expect(page.locator('.wd-modal')).toBeVisible();
  // Esc closes the project field's list first, then the dialog. (The list opens a moment after the dialog: an Esc before it is lost.)
  await expect(page.locator('.wd-modal').getByRole('combobox')).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(page.locator('.wd-modal')).toHaveCount(0);

  await page.locator('.wd-dash-rail-item', { hasText: 'feat/tax-report' }).click();
  await page.locator('.wd-session-detail-header h1').click(); // out of the terminal
  await page.keyboard.press('Alt+Shift+Digit2');
  await expect(page).toHaveURL(/\/diff$/);
  await runCommand(page, 'Its ⋯ menu');
  await expect(page.getByRole('menuitem', { name: /Catch me up/ })).toBeVisible();
  await page.keyboard.press('Escape');
  // Archive asks first ("Archive …?", in the page), and archives on yes.
  await runCommand(page, 'Archive / Restore');
  const ask = page.getByRole('alertdialog');
  await expect(ask).toContainText(/^Archive “.+”\?/);
  await ask.getByRole('button', { name: 'Archive' }).click();
  await expect(page.locator('.wd-archived-pill')).toBeVisible();
});

test('Issues has its own tab; Repos goes back to Start; the pages scroll when they are taller than the window', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 420 });
  await page.goto(`${url}#/start`);
  await page.getByRole('tab', { name: 'Issues' }).click();
  await expect(page).toHaveURL(/#\/issues$/);
  await expect(page.getByRole('region', { name: 'Jira issues assigned to you' })).toBeVisible();
  await page.getByRole('tab', { name: 'Start' }).click();
  await page.getByRole('button', { name: 'Repos & groups' }).click();
  const repos = page.locator('.wd-tab-repos');
  await expect(repos.locator('.wd-repos-row').first()).toBeVisible();
  // Taller than the window: it scrolls, its header stays.
  await expect.poll(() => repos.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
  await repos.evaluate((el) => el.scrollTo(0, el.scrollHeight));
  await expect.poll(() => repos.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  await page.getByRole('button', { name: '← Start' }).click();
  await expect(page).toHaveURL(/#\/start$/);
});

test("Help in the top bar says which Dirigent runs, checks for updates, and opens What's new", async ({ page }) => {
  await page.goto(`${url}#/sessions`);
  await page.getByRole('button', { name: /^Help: Dirigent v2\.1\.0/ }).click();
  const panel = page.getByRole('dialog', { name: 'Help' });
  await expect(panel).toContainText('Dirigent v2.1.0');
  await panel.getByRole('button', { name: 'Check for updates' }).click();
  await expect(panel).toContainText('You have the newest Dirigent (2.1.0).');
  await panel.getByRole('button', { name: "What's new" }).click();
  const notes = page.getByRole('dialog', { name: "What's new" });
  await expect(notes.getByRole('heading', { name: /Dirigent 2\.1\.0/ })).toBeVisible();
  await expect(notes).toContainText('Jira has its own tab again');
  await notes.getByRole('button', { name: 'Close' }).click();
  await expect(notes).toHaveCount(0);
});

test('archived sessions come only when shown: Archived lists them, and a link to one opens it', async ({ page }) => {
  const all = (await (await fetch(`${url}api/sessions?archived=1`)).json()) as {
    sessions: Array<{ id: string; branch: string; archivedAt: string | null }>;
  };
  const gone = all.sessions.find((s) => s.archivedAt)!;
  await page.goto(`${url}#/sessions`);
  const row = page.locator('tr', { hasText: gone.branch });
  const scope = page.getByRole('group', { name: 'Which sessions' });
  await scope.getByRole('button', { name: /^Live/ }).click();
  await expect(row).toHaveCount(0);
  await scope.getByRole('button', { name: /^Archived/ }).click();
  await expect(row.first()).toBeVisible();
  await expect(row.first().getByRole('button', { name: 'Restore' })).toBeVisible();
  await scope.getByRole('button', { name: /^Live/ }).click();
  // A link straight to an archived session: it is fetched, never "not found".
  await page.goto(`${url}#/s/${gone.id}/timeline`);
  await expect(page.locator('.wd-archived-pill')).toBeVisible();
  await expect(page.getByText('Session not found')).toHaveCount(0);
});

test('Repos: add a found repo from Start, make a group with it, and New worktree offers both', async ({ page }) => {
  await page.goto(`${url}#/start`);
  await page.getByRole('button', { name: 'Repos & groups' }).click();
  await expect(page).toHaveURL(/#\/repos$/);
  const billing = page.locator('.wd-repos-row').filter({ has: page.locator('.wd-repos-folder', { hasText: /^billing$/ }) });
  await expect(billing.getByRole('textbox', { name: 'Alias for billing' })).toHaveValue('billing');
  await billing.getByRole('button', { name: 'Add' }).click();
  await expect(billing).toHaveCount(0);

  const groups = page.getByRole('region', { name: 'Groups' });
  await groups.getByRole('textbox', { name: 'New group name' }).fill('money');
  await groups.getByRole('checkbox', { name: 'api' }).check();
  await groups.getByRole('checkbox', { name: 'billing' }).check();
  await groups.getByRole('button', { name: 'Create group' }).click();
  await expect(groups.locator('.wd-repos-group', { hasText: 'money' })).toContainText('billing');

  await page.getByRole('button', { name: 'New worktree' }).first().click();
  const project = page.locator('.wd-modal').getByRole('combobox');
  await project.fill('mon');
  await expect(page.getByRole('option', { name: /money/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: /Repos & groups…/ }).click();
  await expect(page).toHaveURL(/#\/repos$/);
});

test('Clean up finds the old merged worktree and removes it after a confirm', async ({ page }) => {
  await page.goto(`${url}#/sessions`);
  await page.getByRole('button', { name: 'Clean up', exact: true }).click();
  await expect(page).toHaveURL(/#\/cleanup$/);
  const item = page.locator('.wd-cleanup-safe .wd-cleanup-item', { hasText: 'spike/dark-mode' });
  await expect(item).toContainText("Nothing here that isn't in origin/HEAD");
  await expect(item.getByRole('checkbox')).toBeChecked();
  await page.getByRole('button', { name: 'Apply' }).click();
  await page.getByRole('button', { name: /^Confirm: remove 1/ }).click();
  await expect(page.locator('.wd-cleanup-results')).toContainText('1 done.');
  await expect(page.locator('.wd-dash-rail-item', { hasText: 'spike/dark-mode' })).toHaveCount(0);
});

test('Ctrl+K opens the assistant, which knows the tab you are on', async ({ page }) => {
  await page.goto(`${url}#/sessions`);
  const panel = page.locator('.wd-assistant');
  await expect(panel).toBeHidden();
  await page.keyboard.press('ControlOrMeta+k');
  await expect(panel).toBeVisible();
  await expect(panel.locator('.wd-assistant-seeing')).toHaveText('sees: the Sessions tab');
  // It tells the server what is on screen (the prompt hook reads that), and
  // again when the view changes. (The terminal draws on a canvas, so its
  // text isn't in the DOM to assert on.)
  const told = page.waitForRequest((r) => r.url().endsWith('/api/assistant/context') && r.postDataJSON()?.tab === 'inbox');
  await page.evaluate(() => {
    location.hash = '#/inbox';
  });
  await told;
  await expect(panel.locator('.wd-assistant-seeing')).toHaveText('sees: the Inbox tab');
  await panel.locator('.xterm').click();
  // Ctrl+K again closes it — even with focus inside its terminal.
  await page.keyboard.press('ControlOrMeta+k');
  await expect(panel).toBeHidden();
});

test('a session opens on its terminal, and going back to one is instant (same connection)', async ({ page }) => {
  const sockets: string[] = [];
  page.on('websocket', (ws) => sockets.push(ws.url()));
  await page.goto(url);
  await page.locator('.wd-dash-rail-item', { hasText: 'fix/login-redirect' }).click();
  await expect(page).toHaveURL(/\/term$/);
  await expect(page.getByRole('tab', { name: 'Terminal' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.wd-term-deck .xterm').first()).toBeVisible();

  await page.locator('.wd-dash-rail-item', { hasText: 'feat/invoice-export' }).click();
  await expect(page.locator('.wd-session-detail-branch')).toHaveText('feat/invoice-export');
  await page.locator('.wd-dash-rail-item', { hasText: 'fix/login-redirect' }).click();
  await expect(page.locator('.wd-session-detail-branch')).toHaveText('fix/login-redirect');

  const terminals = sockets.filter((u) => u.includes('/terminal'));
  expect(terminals).toHaveLength(2); // one per session, none reopened
});

/**
 * Opens the demo's session in Chat. `terminals`: every terminal the page asked for since, by the request each starts with. Its
 * connection comes only after the answer, and one that is refused has none.
 */
async function openChat(page: Page) {
  const terminals: string[] = [];
  page.on('request', (r) => {
    if (/\/api\/terminals\/[^/]+\/ticket$/.test(r.url())) terminals.push(r.url());
  });
  await page.goto(url);
  await page.locator('.wd-dash-rail-item', { hasText: 'fix/webhook-retries' }).click();
  await expect(page.getByRole('tab', { name: 'Chat', exact: true })).toHaveAttribute('aria-selected', 'true');
  const log = page.getByRole('log');
  await expect(log).toContainText('Opened PR #221: a webhook recovers only on a 2xx probe.');
  const box = page.getByRole('textbox', { name: /^Message to / });
  await expect(box).toBeFocused();
  return {
    terminals,
    log,
    box,
    yours: (text: string) => log.locator('.wd-chat-you', { hasText: text }),
    say: async (text: string) => {
      await box.fill(text);
      await box.press('Enter');
      await expect(box).toHaveValue('');
    },
    idle: () => expect(page.locator('.wd-chat')).toHaveAttribute('data-work', 'idle'),
  };
}

test('a session in Chat (SC15): it opens at the end of its conversation, older messages come as you scroll up, and no terminal is opened', async ({
  page,
}) => {
  const { log, terminals } = await openChat(page);
  const first = log.getByText('its webhooks are lost for good');
  await expect(first).toHaveCount(0);
  await expect.poll(() => log.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThan(2);

  // The older page is held back, to see that what you read stays where it is when it comes in above.
  let letGo = () => {};
  const held = new Promise<void>((done) => (letGo = done));
  await page.route(/\/chat\?before=/, async (route) => {
    await held;
    await route.continue();
  });
  await log.hover();
  await page.mouse.wheel(0, -20_000);
  await expect(log.getByRole('button', { name: 'Loading older messages…' })).toBeInViewport();
  const reading = await log.locator('.wd-chat-item').first().elementHandle();
  const before = (await reading!.boundingBox())!.y;
  const items = await log.locator('.wd-chat-item').count();
  letGo();
  await expect.poll(() => log.locator('.wd-chat-item').count()).toBeGreaterThan(items);
  expect(Math.abs((await reading!.boundingBox())!.y - before)).toBeLessThan(3);

  await expect
    .poll(async () => {
      await page.mouse.wheel(0, -20_000);
      return first.count();
    })
    .toBe(1);
  await expect(first).toBeInViewport();
  // All of it is there: nothing more to ask for.
  await expect(log.getByRole('button', { name: /older messages/ })).toHaveCount(0);

  // Another session's terminal is the only one there is, also once you are back.
  await page.locator('.wd-dash-rail-item', { hasText: 'fix/login-redirect' }).click();
  await expect(page.locator('.wd-term-deck .xterm').first()).toBeVisible();
  await page.locator('.wd-dash-rail-item', { hasText: 'fix/webhook-retries' }).click();
  await expect(log).toContainText('Opened PR #221');
  await expect(page.locator('.wd-term-deck-item[aria-hidden="false"]')).toHaveCount(0);
  expect(terminals).toHaveLength(1);
  expect(terminals[0]).toContain('fix-login-redirect');
});

test('a message in Chat is shown at once and once, and answered as it is written; Stop ends a turn; `/` commands go by keyboard', async ({
  page,
}) => {
  const { log, box, yours, say, idle } = await openChat(page);
  await say('Is a 301 a success?\nI would say no.');
  await expect(yours('Is a 301 a success?')).toHaveCount(1);
  const live = log.locator('.wd-chat-live');
  await expect(live).toContainText('You wrote');
  await expect(yours('Is a 301 a success?')).toHaveCount(1);
  // The furthest the list went back up from here on, looked at in each frame.
  const back = await log.evaluateHandle((el) => {
    const seen = { px: 0, top: el.scrollTop };
    const look = () => {
      seen.px = Math.max(seen.px, seen.top - el.scrollTop);
      seen.top = el.scrollTop;
      requestAnimationFrame(look);
    };
    look();
    return seen;
  });
  // The text being written gives way to its message: one of the two, never both.
  await expect(live).toHaveCount(0);
  await expect(log.locator('.wd-chat-text', { hasText: 'You wrote “Is a 301 a success?”' })).toHaveCount(1);
  await idle();
  // Nothing jumped as it did, and its end is in view.
  expect(await back.evaluate((seen) => seen.px)).toBeLessThan(3);
  expect(await log.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThan(2);
  await expect(yours('Is a 301 a success?')).toHaveCount(1);
  await expect(log).not.toContainText('Sending…');

  // One sent while it works waits for the turn's end; Stop ends that turn, and it goes next.
  await say('Then look at the redirects');
  const stop = page.getByRole('button', { name: 'Stop', exact: true });
  await expect(stop).toBeVisible();
  await say('And write it down');
  await expect(log).toContainText('Waits until this turn is over');
  // Under what is being written, where it stays once that is a message.
  await expect(live).toBeVisible();
  await expect(log.locator('.wd-chat-live ~ .wd-chat-pending')).toContainText('And write it down');
  await stop.click();
  // The button is off, then gone: the keyboard is in the box again.
  await expect(box).toBeFocused();
  await expect(log).toContainText('Interrupted');
  await expect(log).toContainText('You wrote “And write it down”.');
  await idle();
  await expect(stop).toHaveCount(0);
  await expect(yours('And write it down')).toHaveCount(1);
  await expect(log).not.toContainText('You wrote “Then look at the redirects”.');

  await box.pressSequentially('/co');
  const commands = page.getByRole('listbox', { name: 'Commands' });
  // The names that start with it, then the one that has it in it.
  const names = [/^\/code-review/, /^\/compact/, /^\/config/, /^\/context/, /^\/cost/, /^\/pr-comments/];
  await expect(commands.getByRole('option')).toHaveText(names);
  await expect(commands.getByRole('option', { selected: true })).toContainText('/code-review');
  await box.press('ArrowDown');
  await expect(commands.getByRole('option', { selected: true })).toContainText('/compact');
  await box.press('Enter');
  await expect(box).toHaveValue('/compact ');
  await expect(commands).toHaveCount(0);
  await box.pressSequentially('keep the redirects');
  await box.press('Enter');
  await expect(log.locator('.wd-chat-command', { hasText: '/compact keep the redirects' })).toHaveCount(1);
  await idle();

  // One that needs a terminal isn't sent: the switch is offered.
  await box.fill('/vim');
  await box.press('Enter');
  await expect(page.locator('.wd-chat-foot')).toContainText("/vim isn't one of the commands that work without a terminal");
  await expect(box).toHaveValue('/vim');
  await expect(page.getByRole('button', { name: 'Switch to Terminal' })).toBeVisible();
});

test('a message in Chat that is refused stays where it was sent, with the reason, also after a reload; Edit takes it to the box', async ({
  page,
}) => {
  const { log, box, yours, say, idle } = await openChat(page);
  await say('refuse this');
  const note = log.getByRole('alert');
  await expect(note).toHaveText(/^Not sent: \S/);
  await expect(yours('refuse this')).toHaveCount(1);
  await expect(box).toBeFocused();
  await page.reload();
  await expect(note).toHaveText(/^Not sent: \S/);
  await expect(log.getByRole('button', { name: 'Send again' })).toBeVisible();

  await box.fill('and this');
  await log.getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(box).toHaveValue('refuse this\n\nand this');
  await expect(box).toBeFocused();
  await expect(yours('refuse this')).toHaveCount(0);
  await say('Take this');
  await expect(log).toContainText('You wrote “Take this”');
  await idle();
  await expect(note).toHaveCount(0);

  await say('refuse this too');
  await log.getByRole('button', { name: 'Remove' }).press('Enter');
  await expect(yours('refuse this too')).toHaveCount(0);
  await expect(box).toBeFocused();
});

test('the message box grows with its text, and the conversation stays at its end, also in a browser that doesn’t do it by itself', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const supports = CSS.supports.bind(CSS) as (...asked: string[]) => boolean;
    CSS.supports = (...asked: string[]) => asked[0] !== 'field-sizing' && supports(...asked);
  });
  const { log, box } = await openChat(page);
  await page.addStyleTag({ content: '.wd-chat-composer-text { field-sizing: fixed !important; }' });
  const heightOf = async () => (await box.boundingBox())!.height;
  const before = await heightOf();
  // A card in the window's corner (an update, a restart) is never over it, nor over the line above it, however tall it gets.
  await page.evaluate(() => document.body.appendChild(document.createElement('div')).classList.add('wd-update-strip'));
  const clear = async () => {
    const [card, foot] = [page.locator('.wd-update-strip').last(), page.locator('.wd-chat-foot')];
    const { y, height } = (await card.boundingBox())!;
    return (await foot.boundingBox())!.y - (y + height);
  };
  expect(await clear()).toBeGreaterThan(0);
  for (let line = 1; line <= 6; line++) {
    await box.pressSequentially(`line ${line}`);
    await box.press('Shift+Enter');
  }
  expect(await heightOf()).toBeGreaterThan(before + 40);
  await expect.poll(() => log.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThan(2);
  await expect(page.getByRole('button', { name: /newest/ })).toHaveCount(0);
  await box.fill('line\n'.repeat(60));
  expect(await clear()).toBeGreaterThan(0);
  // Nor with a picture to send, which stands between the two.
  await box.evaluate((el) => {
    const data = new DataTransfer();
    data.items.add(new File(['x'], 'shot.png', { type: 'image/png' }));
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await expect(page.getByRole('img', { name: 'Picture 1' })).toBeVisible();
  expect(await clear()).toBeGreaterThan(0);
});

test('a Chat stays at its end when it is shorter for less than a frame, and any way up leaves it; a press counts where it went down', async ({
  page,
}) => {
  const { log, say, yours, idle } = await openChat(page);
  const newest = page.getByRole('button', { name: /newest/ });
  const below = () => log.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop);
  // An item goes and comes back, and the list is measured in between: a browser moves it up then.
  const blink = () =>
    log.evaluate(async (el) => {
      const item = [...el.querySelectorAll<HTMLElement>('.wd-chat-item')].at(-1)!;
      item.style.display = 'none';
      void el.scrollTop;
      item.style.display = '';
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    });
  for (let i = 0; i < 5; i++) await blink();
  await expect(newest).toHaveCount(0);
  expect(await below()).toBeLessThan(2);

  // As a screen reader does it: no wheel, no key.
  await log.evaluate((el) => (el.scrollTop -= 30));
  await expect(newest).toBeVisible();
  await blink();
  await expect(newest).toBeVisible();
  await newest.click();
  await expect(newest).toHaveCount(0);

  await say('Take a long one');
  await expect(page.locator('.wd-chat')).toHaveAttribute('data-work', 'working');
  await say('Not this');
  const takeBack = log.locator('.wd-chat-pending', { hasText: 'Not this' }).getByRole('button', { name: 'Take back' });
  await takeBack.hover();
  await page.mouse.down();
  const was = (await takeBack.boundingBox())!;
  // Something comes in under it before you let go: the button is somewhere else then.
  await log.evaluate((el) => (el.querySelector<HTMLElement>('.wd-chat-messages')!.style.paddingBottom = '120px'));
  await expect.poll(async () => Math.abs((await takeBack.boundingBox())!.y - was.y)).toBeGreaterThan(was.height);
  await page.mouse.up();
  await expect(yours('Not this')).toHaveCount(0);
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await idle();
});

test('the caret of a text being written stands where the text ends: it never adds a line, whatever that ends with', async ({ page }) => {
  const { log } = await openChat(page);
  /** As marked makes them, and which element has the caret, by its words. Code and a table have no place for one at their end. */
  const texts: Array<[html: string, caret: string[]]> = [
    ['<p>one</p>\n<p>two</p>\n', ['two']],
    ['<p>one</p>\n<h2>two</h2>\n', ['two']],
    ['<ul>\n<li>one</li>\n<li>two <code>x</code></li>\n</ul>\n', ['two x']],
    ['<ol>\n<li><p>one</p>\n</li>\n<li><p>two</p>\n</li>\n</ol>\n', ['two']],
    ['<ol>\n<li>one<ul>\n<li>a</li>\n<li>b</li>\n</ul>\n</li>\n</ol>\n', ['b']],
    ['<ol>\n<li><p>one</p>\n<ul>\n<li>a</li>\n<li>b</li>\n</ul>\n</li>\n</ol>\n', ['b']],
    ['<blockquote>\n<p>one</p>\n<p>two</p>\n</blockquote>\n', ['two']],
    ['<blockquote>\n<p>one</p>\n<ul>\n<li>a</li>\n</ul>\n</blockquote>\n', ['a']],
    ['<p>one</p>\n<pre><code class="language-sh">npm test\n</code></pre>\n', []],
    ['<ol>\n<li><p>one</p>\n<pre><code>npm test\n</code></pre>\n</li>\n</ol>\n', []],
    ['<table>\n<thead>\n<tr>\n<th>a</th>\n</tr>\n</thead>\n<tbody><tr>\n<td>1</td>\n</tr>\n</tbody></table>\n', []],
  ];
  const drawn = await log.locator('.wd-chat-messages').evaluate((list, all) => {
    const heightOf = (el: Element) => Math.round(el.getBoundingClientRect().height);
    return all.map(([html]) => {
      const text = document.createElement('div');
      text.className = 'wd-chat-item wd-chat-text wd-chat-live';
      text.innerHTML = `<div>${html}</div>`;
      list.append(text);
      const caret = [...text.querySelectorAll('*')].filter((el) => getComputedStyle(el, '::after').content !== 'none');
      const withCaret = heightOf(text);
      text.classList.remove('wd-chat-live');
      const adds = withCaret - heightOf(text);
      text.remove();
      return { html, caret: caret.map((el) => el.textContent), adds };
    });
  }, texts);
  expect(drawn).toEqual(texts.map(([html, caret]) => ({ html, caret, adds: 0 })));
});

test('what a Chat asks is answered in it: a permission prompt allowed, a question with two of its options', async ({ page }) => {
  const { log, box, say, idle } = await openChat(page);
  await say('Check it, you have my permission');
  const prompt = page.getByRole('group', { name: 'A permission prompt' });
  await expect(prompt).toContainText('Allow Bash?');
  await expect(prompt).toContainText('npm test');
  await expect(log.locator('.wd-chat-tool-waiting')).toHaveText(/waits for you/);
  await prompt.getByRole('button', { name: 'Allow', exact: true }).click();
  await expect(prompt).toHaveCount(0);
  await expect(log).toContainText('All 84 tests pass.');
  await idle();

  await say('One question before you push');
  const question = page.getByRole('group', { name: 'A question for you' });
  await expect(question).toContainText('Which checks should run before I push?');
  const answer = question.getByRole('button', { name: 'Answer' });
  await expect(answer).toBeDisabled();
  await question.getByRole('checkbox', { name: /Unit tests/ }).check();
  // A look at the diff, to answer it: what you had picked is still there, and you can write at once.
  await page.getByRole('tab', { name: /^Diff/ }).click();
  await expect(question).toBeHidden();
  await page.getByRole('tab', { name: 'Chat', exact: true }).click();
  await expect(box).toBeFocused();
  await expect(question.getByRole('checkbox', { name: /Unit tests/ })).toBeChecked();
  await question.getByRole('checkbox', { name: /Browser tests/ }).check();
  await answer.click();
  await expect(question).toHaveCount(0);
  await expect(log).toContainText('Then before each push: Unit tests, Browser tests.');
  await idle();
});

test('Chat is one column at every width: where you are, the conversation, the box and what opens over it have the same edges', async ({
  page,
}) => {
  const { log, box, say } = await openChat(page);
  const edgesOf = (parts: string[]) =>
    page.evaluate(
      (all) =>
        all.map((part) => {
          const { left, right } = document.querySelector(part)!.getBoundingClientRect();
          return [Math.round(left), Math.round(right)];
        }),
      parts,
    );
  const PARTS = ['.wd-chat-where', '.wd-chat-status', '.wd-chat-composer-card', '.wd-popover'];
  const sideways = () => page.locator('.wd-chat').evaluate((el) => el.scrollWidth - el.clientWidth);
  await say('/context');
  const panel = page.getByRole('dialog', { name: 'Context' });
  await expect(panel).toContainText('Messages');
  await expect(panel.locator(':focus')).toHaveCount(1);
  const [first, text] = await edgesOf([PARTS[0], '.wd-chat-messages']);
  // Once the panel has opened: it grows into its place.
  await expect.poll(() => edgesOf(PARTS)).toEqual(PARTS.map(() => first));
  expect(Math.abs(text[0] - first[0])).toBeLessThan(20);
  expect(Math.abs(text[1] - first[1])).toBeLessThan(20);
  // Nothing of it hides the end of the conversation's column, and it goes with Esc, the keyboard back in the box.
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect(box).toBeFocused();
  // It knows that you write in it again.
  await box.pressSequentially('/co');
  await expect(page.getByRole('listbox', { name: 'Commands' })).toBeVisible();
  await box.fill('');

  await page.setViewportSize({ width: 320, height: 640 });
  await expect(box).toBeVisible();
  await expect.poll(sideways).toBe(0);
  expect((await box.boundingBox())!.width).toBeGreaterThan(200);
  await expect.poll(() => log.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThan(2);
  // Low as it is, a panel is no higher than its room, and neither the box nor what it is asked is off the page.
  await say('/mcp');
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Close' })).toBeInViewport({ ratio: 1 });
  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
  await say('Run it, you have my permission');
  const prompt = page.getByRole('group', { name: 'A permission prompt' });
  // Its answers don't all fit: you see that there are more of them than the ones that allow it. (The top bar is wider than this
  // window, and Playwright may have scrolled the page to the side for a click.)
  await page.evaluate(() => scrollTo(0, 0));
  await expect(prompt.getByRole('button', { name: 'Deny', exact: true })).toBeInViewport({ ratio: 0.2 });
  await prompt.getByRole('button', { name: 'Allow', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeInViewport({ ratio: 1 });
  await box.fill('And then?');
  const tops = await page.locator('.wd-chat-composer-picks .wd-pill').evaluateAll((all) => all.map((p) => p.getBoundingClientRect().top));
  expect(new Set(tops).size).toBe(1);
  // The model's name is whole: the mode's gives way.
  const model = page.getByRole('button', { name: /^Model/ }).locator('.wd-pill-text');
  expect(await model.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
});

test('a low or narrow window shows all of Chat: that a prompt goes on, its answers, and by scrolling the box’s foot', async ({ page }) => {
  const { log, say } = await openChat(page);
  /** The colours of these places on the page, as they are painted. */
  const painted = async (...places: Array<{ x: number; y: number }>): Promise<string[]> => {
    const picture = (await page.screenshot()).toString('base64');
    return page.evaluate(
      async ({ data, at }) => {
        const image = new Image();
        image.src = `data:image/png;base64,${data}`;
        await image.decode();
        const canvas = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height });
        const drawn = canvas.getContext('2d')!;
        drawn.drawImage(image, 0, 0);
        const scale = image.width / innerWidth;
        return at.map(({ x, y }) => [...drawn.getImageData(x * scale, y * scale, 1, 1).data].join());
      },
      { data: picture, at: places },
    );
  };

  // The conversation is at its end: the wheel over it goes on to what stands below the window.
  await page.setViewportSize({ width: 911, height: 433 });
  const send = page.getByRole('button', { name: 'Send', exact: true });
  await expect(send).not.toBeInViewport({ ratio: 1 });
  await log.hover();
  await page.mouse.wheel(0, 2_000);
  await expect(send).toBeInViewport({ ratio: 1 });

  // A plan higher than its place: a shade lies at the edge where there is more of it, and only there.
  await page.setViewportSize({ width: 1280, height: 600 });
  await say('Make a plan');
  const text = page.getByRole('group', { name: 'A permission prompt' }).locator('.wd-chat-ask-scroll');
  await expect(text).toBeVisible();
  const isShaded = async (): Promise<{ above: boolean; below: boolean }> => {
    const { x, y, height } = (await text.boundingBox())!;
    const [plain, above, below] = await painted({ x: x - 4, y: y + height / 2 }, { x: x + 1, y: y + 1 }, { x: x + 1, y: y + height - 2 });
    return { above: above !== plain, below: below !== plain };
  };
  await expect.poll(isShaded).toEqual({ above: false, below: true });
  await text.evaluate((el) => (el.scrollTop = 40));
  await expect.poll(isShaded).toEqual({ above: true, below: true });
  await text.evaluate((el) => (el.scrollTop = el.scrollHeight));
  await expect.poll(isShaded).toEqual({ above: true, below: false });
  await page.getByRole('button', { name: 'Go ahead', exact: true }).click();

  // A title of two lines, an answer wider than its card: no answer is out of sight, or cut.
  await page.setViewportSize({ width: 320, height: 640 });
  await say('Send me a link');
  const link = page.getByRole('group', { name: 'A form for you' });
  await page.evaluate(() => scrollTo(0, 0));
  await expect(link.getByRole('button', { name: 'Decline' })).toBeInViewport({ ratio: 0.2 });
  await link.getByRole('button', { name: 'Decline' }).click();
  await say('Run it, you have my permission');
  const prompt = page.getByRole('group', { name: 'A permission prompt' });
  await prompt.evaluate((el) => (el.style.width = '180px'));
  const [card, ...answers] = await prompt.evaluate((el) =>
    [el, ...el.querySelectorAll('button')].map((b) => ({ right: b.getBoundingClientRect().right, cut: b.scrollWidth - b.clientWidth })),
  );
  for (const answer of answers) expect(answer).toEqual({ right: expect.any(Number), cut: 0 });
  expect(Math.max(...answers.map((a) => a.right))).toBeLessThan(card.right);
  // Where there is room for more, the place of a short prompt is no higher than the prompt.
  await prompt.evaluate((el) => (el.style.width = ''));
  await page.setViewportSize({ width: 470, height: 800 });
  await expect.poll(() => prompt.evaluate((el) => el.parentElement!.clientHeight - el.getBoundingClientRect().height)).toBeLessThan(2);

  // What has no ring of its own has the accent's, not the browser's, which is black on a dark theme.
  await prompt.getByRole('button', { name: 'Allow', exact: true }).click();
  await say('One question before you push');
  await page.getByRole('group', { name: 'A question for you' }).getByRole('checkbox').first().focus();
  await page.keyboard.press('Tab');
  const [ring, accent] = await page.evaluate(() => {
    const probe = document.body.appendChild(Object.assign(document.createElement('i'), { style: 'color: var(--accent)' }));
    const found = [getComputedStyle(document.activeElement!).outlineColor, getComputedStyle(probe).color];
    probe.remove();
    return found;
  });
  expect(ring).toBe(accent);
});

test('the terminal’s menus open over the box in Chat: MCP servers, another conversation, files put back, and the pills in its foot', async ({
  page,
}) => {
  const { log, box, say, yours, idle } = await openChat(page);
  await say('/mcp');
  const servers = page.getByRole('dialog', { name: 'MCP servers' });
  const row = (name: string) => servers.getByRole('listitem').filter({ hasText: name });
  await expect(row('postgres')).toContainText('failed');
  await row('postgres').getByRole('button', { name: 'Reconnect' }).click();
  await expect(row('postgres')).toContainText('connected');
  await row('linear').getByRole('button', { name: 'Reconnect' }).click();
  await expect(servers.getByRole('alert')).toContainText('sign in');
  await servers.getByRole('button', { name: 'Close' }).click();

  await say('/rewind');
  const rewind = page.getByRole('dialog', { name: 'Put files back' });
  await rewind.locator('.wd-list-row').last().click();
  await expect(rewind).toContainText('.ts');
  await rewind.getByRole('button', { name: 'Put this file back' }).click();
  await expect(rewind).toHaveCount(0);

  const model = page.getByRole('button', { name: /^Model/ });
  await model.click();
  await page.getByRole('menuitemradio', { name: /^Haiku/ }).click();
  await expect(model).toHaveText('Haiku');
  // One that can't be told how hard to think.
  await expect(page.getByRole('button', { name: /^Effort/ })).toHaveCount(0);

  await say('/resume');
  const resume = page.getByRole('dialog', { name: 'Go on in another conversation' });
  await resume.getByRole('button', { name: /four seconds to open/ }).click();
  await expect(yours('Why does the webhook list take four seconds to open?')).toHaveCount(1);
  await expect(log).not.toContainText('Opened PR #221');
  await expect(resume).toHaveCount(0);
  await say('And now?');
  await expect(log).toContainText('You wrote “And now?”');
  await idle();
  await expect(box).toBeFocused();
});

test('what a Chat runs in the background is over the box: what it does now, and its own Stop', async ({ page }) => {
  const { log, say, idle } = await openChat(page);
  await say('Run them in the background');
  const running = page.locator('.wd-chat-running');
  const line = running.getByRole('button', { name: '1 running: Run the webhook tests in a browser' });
  await expect(line).toHaveAttribute('aria-expanded', 'false');
  await expect(log.locator('.wd-chat-tool-background')).toHaveText(/in the background/);
  // Its turn is over, and it goes on.
  await idle();
  await line.click();
  await expect(running.getByRole('listitem')).toContainText(/ok +\d+ /);
  await running.getByRole('button', { name: 'Stop: Run the webhook tests in a browser' }).click();
  await expect(running).toHaveCount(0);
  await expect(log).toContainText('In the background: “Run the webhook tests in a browser” was stopped');
  await expect(log.locator('.wd-chat-tool-stopped')).toHaveText(/stopped/);
});

test('F6 and Shift+F6 go round the parts of a Chat, past the dashboard’s own keys: from the box Shift+Tab is the next mode', async ({
  page,
}) => {
  const { log, box, say, idle } = await openChat(page);
  await say('Run them in the background');
  const running = page.locator('.wd-chat-running');
  await expect(running).toBeVisible();
  await idle();
  await expect(box).toBeFocused();
  await page.keyboard.press('Shift+F6');
  await expect(running.getByRole('button').first()).toBeFocused();
  await page.keyboard.press('Shift+F6');
  await expect(log.locator(':focus')).toHaveCount(1);
  await page.keyboard.press('Shift+F6');
  await expect(box).toBeFocused();
  await page.keyboard.press('F6');
  await expect(log).toBeFocused();
});

test('a Chat told no with what to do instead goes on with that; an MCP server’s form is filled in there', async ({ page }) => {
  const { log, box, say, idle } = await openChat(page);
  await say('Make a plan');
  const plan = page.getByRole('group', { name: 'A permission prompt' });
  await expect(plan.getByRole('heading', { name: 'Follow a redirect once' })).toBeVisible();
  await plan.getByRole('button', { name: 'Say what to change' }).click();
  await page.keyboard.type('leave the delivery alone');
  await page.keyboard.press('Enter');
  await expect(plan).toHaveCount(0);
  await expect(box).toBeFocused();
  await expect(log).toContainText('You said “leave the delivery alone”: I do that instead.');
  await idle();

  await say('Fill in the form');
  const form = page.getByRole('group', { name: 'A form for you' });
  await expect(form).toContainText('The MCP server linear asks you something');
  await expect(form.getByRole('textbox', { name: 'Title' })).toHaveValue('Webhooks: follow a redirect once');
  const send = form.getByRole('button', { name: 'Send' });
  await expect(send).toBeDisabled();
  await form.getByRole('combobox').selectOption({ label: 'High' });
  await send.click();
  await expect(form).toHaveCount(0);
  await expect(log).toContainText('Filed as PAY-231');
  await idle();
});

test('a message that waits in a Chat can be taken back or edited, and what was said is found with Ctrl+F', async ({ page }) => {
  const { log, box, say, yours, idle } = await openChat(page);
  await say('Take a long one');
  await expect(page.locator('.wd-chat')).toHaveAttribute('data-work', 'working');
  await say('Not this');
  await say('Nor this');
  const waits = (text: string) => log.locator('.wd-chat-pending', { hasText: text });
  await expect(waits('Not this')).toContainText('Waits until this turn is over');
  await expect(page.locator('.wd-chat-status')).toContainText('2 messages wait');
  await waits('Not this').getByRole('button', { name: 'Take back' }).click();
  await expect(yours('Not this')).toHaveCount(0);
  await waits('Nor this').getByRole('button', { name: 'Edit' }).click();
  await expect(box).toHaveValue('Nor this');
  await expect(yours('Nor this')).toHaveCount(0);
  // With something to send, Send stands beside it.
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await idle();
  // Neither went.
  await expect(log).not.toContainText('You wrote “No');

  await box.press('ControlOrMeta+f');
  const find = page.getByRole('textbox', { name: 'Find in the conversation' });
  await expect(find).toBeFocused();
  await find.fill('take a long one');
  await find.press('Enter');
  await expect(yours('Take a long one')).toBeInViewport();
  await find.press('Escape');
  await expect(box).toBeFocused();
});

test('Terminal | Chat: a session switches to its terminal and back on one conversation, and asks first while its agent works', async ({
  page,
}) => {
  const { log, box, terminals, say, yours } = await openChat(page);
  await say('Remember the number 42');
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();

  const runsIn = page.getByRole('group', { name: 'Its agent runs in' });
  await runsIn.getByRole('button', { name: 'Terminal' }).click();
  const ask = page.getByRole('alertdialog');
  await expect(ask).toContainText('cuts that turn off');
  await ask.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('tab', { name: 'Chat', exact: true })).toBeVisible();
  expect(terminals).toHaveLength(0);

  await runsIn.getByRole('button', { name: 'Terminal' }).click();
  await ask.getByRole('button', { name: 'Switch anyway' }).click();
  await expect(page.getByRole('tab', { name: 'Terminal', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.wd-term-deck-item[aria-hidden="false"] .xterm')).toBeVisible();
  await expect(log).toHaveCount(0);
  expect(terminals).toHaveLength(1);

  // Idle: nothing to ask. Its terminal is let go.
  await runsIn.getByRole('button', { name: 'Chat' }).click();
  await expect(box).toBeFocused();
  await expect(yours('Remember the number 42')).toHaveCount(1);
  await expect(log).toContainText('Interrupted');
  await expect(page.locator('.wd-term-deck-item')).toHaveCount(0);
  expect(terminals).toHaveLength(1);
});

test('the terminal follows the window both ways: it grows, and shrinks back', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 700 });
  await page.goto(url);
  await page.locator('.wd-dash-rail-item', { hasText: 'fix/login-redirect' }).click();
  // What xterm drew against the box it sits in. `.xterm-screen` is sized to the grid by either renderer: the WebGL
  // canvas is inside it, and a software rasterizer (Playwright's headless shell, CI) gets the DOM renderer and no canvas.
  const term = page.locator('.wd-term-deck .wd-term-deck-item[aria-hidden="false"] .xterm');
  await expect(term).toBeVisible();
  const widths = async () =>
    term.evaluate((el) => {
      const host = el.closest('.wd-pty-host') as HTMLElement;
      const drawn = (el.querySelector('.xterm-screen') as HTMLElement | null)?.getBoundingClientRect().width ?? 0;
      return { screen: drawn, host: host.getBoundingClientRect().width };
    });
  const small = await widths();

  await page.setViewportSize({ width: 1900, height: 700 });
  await expect.poll(async () => (await widths()).screen).toBeGreaterThan(small.screen + 300);

  await page.setViewportSize({ width: 1280, height: 700 });
  await expect.poll(async () => (await widths()).screen).toBeLessThan(small.screen + 30);
  const after = await widths();
  expect(after.screen).toBeLessThanOrEqual(after.host); // nothing drawn past the edge
});

test("Code tab: the session's files, a changed one read with its highlighting; Timeline moved to the ⋯ menu", async ({ page }) => {
  await page.goto(`${url}#/s/demo-web-fix-login-redirect`);
  await page.getByRole('tab', { name: 'Code' }).click();
  await expect(page).toHaveURL(/\/code$/);
  await page.locator('button.wd-code-dir', { hasText: 'src' }).click();
  await page.locator('button.wd-code-file', { hasText: 'auth.ts' }).first().click();
  await expect(page.locator('.wd-code-path')).toHaveText(/auth/);
  await expect(page.locator('.wd-code-table .wd-fileview-row').first()).toBeVisible();
  await page.locator('.wd-code-filter').fill('readme');
  await expect(page.locator('button.wd-code-file')).toHaveText(['README.md']);

  // Search the code (Ctrl+T in the app; the button here): a type by name, then a line of text, opened at its line.
  await page.locator('.wd-code-search-btn').click();
  const box = page.getByRole('dialog', { name: 'Search the code' });
  await box.getByRole('combobox').fill('login');
  await expect(box.locator('.wd-code-search-heading').first()).toHaveText('Types & members');
  await expect(box.getByRole('option').first()).toContainText('afterLogin');
  await box.getByRole('option', { name: /never redirects back/ }).click();
  await expect(page.locator('.wd-code-path')).toHaveText('src/auth.test.ts');
  await expect(page.locator('.wd-code-line-mark')).toHaveAttribute('data-line', '3');

  await page.getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name: /^Timeline/ }).click();
  await expect(page).toHaveURL(/\/timeline$/);
  await expect(page.locator('.wd-timeline-title')).toHaveText('Timeline');
});

test('Plan review (SC15): a plan to review from the Inbox, its defaults accepted, approved; an approved one set against its result', async ({
  page,
}) => {
  await page.goto(`${url}#/inbox`);
  const row = page.locator('.wd-inbox-rank-2 .wd-inbox-item', { hasText: 'feat/invoice-pdf' });
  await expect(row.locator('.wd-inbox-owed')).toHaveText(/^Plan to review · .*2 decisions to answer$/);
  await row.locator('.wd-inbox-row').click();
  await expect(page).toHaveURL(/#\/s\/demo-api-feat-invoice-pdf\/plan$/);

  const tab = page.locator('.plan-tab');
  await expect(tab.getByRole('heading', { name: 'Scheduled sends from the composer' })).toBeVisible();
  // The data model: its diagram (SVG built from the plan), and each field with the id a check brings into view.
  const diagram = tab.locator('.plan-diagram svg');
  await expect(
    diagram
      .locator('text')
      .filter({ hasText: /^ScheduledMessage$/ })
      .first(),
  ).toBeVisible();
  await expect(
    diagram
      .locator('text')
      .filter({ hasText: /^Message$/ })
      .first(),
  ).toBeVisible();
  await expect(tab.locator('#plan-el-field_3a_ScheduledMessage_2e_sendAt')).toContainText('sendAt');
  // Two decisions unanswered: Approve waits for them.
  const approve = tab.getByRole('button', { name: 'Approve', exact: true });
  await expect(approve).toBeDisabled();
  await tab.locator('.plan-section-decisions .plan-section-toggle').click();
  await expect(tab.locator('.plan-decision-open').first().locator('.plan-decision-q')).not.toBeEmpty();
  await expect(tab.locator('.plan-decision-needs')).toHaveCount(2);

  await tab.getByRole('button', { name: 'Accept all defaults' }).click();
  await tab.getByRole('group', { name: 'Accept all defaults' }).getByRole('button', { name: 'Yes' }).click();
  await expect(tab.locator('.plan-decision-needs')).toHaveCount(0);
  await expect(approve).toBeEnabled();
  await approve.click();
  await expect(tab.locator('.plan-approved-line')).toHaveText(/^Approved · revision \d+/);
  await expect(approve).toHaveCount(0);
  await expect(tab.getByRole('button', { name: 'Reopen with changes…' })).toBeVisible();

  // An approved plan with changes made: its Result section sets the plan against them.
  await page.evaluate(() => (location.hash = '#/s/demo-api-feat-tax-report/plan'));
  await expect(tab.getByRole('heading', { name: 'Monthly tax report' })).toBeVisible();
  await tab.locator('.plan-section-result .plan-section-toggle').click();
  await expect(tab.locator('.plan-result-summary')).toHaveText(/\d+ of \d+ planned files touched/);
  await expect(tab.locator('.plan-result-file-dm .plan-result-path')).toHaveText('src/Api/Migrations/AppDbContextModelSnapshot.cs');
});

test('Settings starts with Connections: a card for each service, and the filter finds one by name', async ({ page }) => {
  await page.goto(`${url}#/settings`);
  const section = page.getByRole('region', { name: 'Connections' });
  await expect(section.getByRole('heading', { name: 'Connections' })).toBeVisible();
  // Before config.json's settings.
  await expect(page.locator('.wd-settings-section').first()).toHaveAttribute('aria-label', 'Connections');
  const jira = section.locator('[data-connection="jira"]');
  await expect(jira).toContainText('connected');
  await expect(jira).toContainText('you@acme.example at acme.atlassian.net');
  await expect(section.locator('[data-connection="tempo"]')).toContainText('set up');
  // Nothing is down in the demo: no Sign in anywhere.
  await expect(section.getByRole('button', { name: 'Sign in' })).toHaveCount(0);
  await page.getByRole('searchbox', { name: 'Find a setting' }).fill('jira');
  await expect(section.locator('[data-connection]')).toHaveCount(1);
});
