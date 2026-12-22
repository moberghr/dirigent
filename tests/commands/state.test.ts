import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/core/platform/db-export.js', () => ({ exportLegacyState: () => ['history.json'], stateSummary: vi.fn() }));

import { stateCommand } from '../../src/commands/state.js';

afterEach(() => vi.restoreAllMocks());

describe('dirigent state --export', () => {
  it('names ~/.work for the downgrade even when this computer uses ~/.dirigent: an older work reads no other', async () => {
    fs.mkdirSync(path.join(os.homedir(), '.dirigent'), { recursive: true });
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await (stateCommand.handler as (a: unknown) => unknown)({ export: path.join(os.tmpdir(), 'out') });
    const said = log.mock.calls.map((c) => String(c[0])).join('\n');
    expect(said).toContain('copy them into ~/.work.');
    expect(said).not.toContain('.dirigent');
  });
});
