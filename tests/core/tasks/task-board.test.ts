import { describe, expect, it } from 'vitest';
import {
  asTaskDesign,
  firstPosition,
  isTaskColor,
  orderAfterMove,
  orderTasks,
  parseTaskLink,
  TASK_COLOR_LABEL,
  TASK_COLORS,
  TASK_DESIGNS,
  taskColor,
  taskLink,
} from '../../../src/core/tasks/task-board.js';

const t = (id: number, position?: number) => ({ id, position });
const ids = (xs: Array<{ id: number }>) => xs.map((x) => x.id);

describe('colours', () => {
  it('six, each with a name', () => {
    expect(TASK_COLORS).toEqual(['yellow', 'blue', 'green', 'pink', 'purple', 'white']);
    expect(Object.keys(TASK_COLOR_LABEL)).toEqual([...TASK_COLORS]);
  });

  it('isTaskColor takes only the six', () => {
    for (const c of TASK_COLORS) expect(isTaskColor(c)).toBe(true);
    for (const x of ['red', 'Yellow', '', null, undefined, 3, {}]) expect(isTaskColor(x)).toBe(false);
  });

  it('a task with no colour, or one we do not know, is yellow', () => {
    expect(taskColor({})).toBe('yellow');
    expect(taskColor({ color: 'teal' })).toBe('yellow');
    expect(taskColor({ color: 7 })).toBe('yellow');
    expect(taskColor({ color: 'pink' })).toBe('pink');
  });
});

describe('designs', () => {
  it('sticky notes, cards, list', () => {
    expect(TASK_DESIGNS.map((d) => d.id)).toEqual(['sticky', 'cards', 'list']);
  });

  it('anything else is cards', () => {
    expect(asTaskDesign('sticky')).toBe('sticky');
    expect(asTaskDesign('list')).toBe('list');
    for (const x of [undefined, null, '', 'cork', 'Cards', 3]) expect(asTaskDesign(x)).toBe('cards');
  });
});

describe('orderTasks', () => {
  it('by position, else by id; the lower id first on a tie', () => {
    expect(ids(orderTasks([t(3), t(1), t(2)]))).toEqual([1, 2, 3]);
    expect(ids(orderTasks([t(1, 5), t(2, 0), t(3, 1)]))).toEqual([2, 3, 1]);
    expect(ids(orderTasks([t(9, 2), t(2, 2), t(5, 2)]))).toEqual([2, 5, 9]);
  });

  it('a task without a position sits at its id, among the placed ones', () => {
    expect(ids(orderTasks([t(1, 7), t(4), t(2, 3)]))).toEqual([2, 4, 1]);
  });

  it('negative positions come first; a position that is not a number counts as the id', () => {
    expect(ids(orderTasks([t(1), t(2, -1), t(3, -5)]))).toEqual([3, 2, 1]);
    expect(ids(orderTasks([t(2, Number.NaN), t(1, 5)]))).toEqual([2, 1]);
  });

  it('does not change what it is given', () => {
    const given = [t(2), t(1)];
    orderTasks(given);
    expect(ids(given)).toEqual([2, 1]);
  });
});

describe('firstPosition', () => {
  it('one below the lowest sort key; 0 for none', () => {
    expect(firstPosition([])).toBe(0);
    expect(firstPosition([t(4)])).toBe(3);
    expect(firstPosition([t(4, 2), t(1)])).toBe(0);
    expect(firstPosition([t(1, -3), t(2, 0)])).toBe(-4);
  });
});

describe('orderAfterMove', () => {
  it('puts one in front of another, or at the end', () => {
    expect(orderAfterMove([1, 2, 3, 4], 4, 2)).toEqual([1, 4, 2, 3]);
    expect(orderAfterMove([1, 2, 3], 1, null)).toEqual([2, 3, 1]);
    expect(orderAfterMove([1, 2, 3], 3, 1)).toEqual([3, 1, 2]);
  });

  it('a before-id that is not in the list: at the end', () => {
    expect(orderAfterMove([1, 2, 3], 1, 99)).toEqual([2, 3, 1]);
  });

  it('dropped on itself: unchanged', () => {
    expect(orderAfterMove([1, 2, 3], 2, 2)).toEqual([1, 2, 3]);
  });

  it('an id not in the list: null', () => {
    expect(orderAfterMove([1, 2, 3], 9, 1)).toBeNull();
    expect(orderAfterMove([], 1, null)).toBeNull();
  });
});

describe('the link text', () => {
  it('target:branch, and back', () => {
    expect(taskLink('api', 'feat/x')).toBe('api:feat/x');
    expect(parseTaskLink('api:feat/x')).toEqual({ target: 'api', branch: 'feat/x' });
  });

  it('splits at the last colon', () => {
    expect(parseTaskLink('C:/repo:main')).toEqual({ target: 'C:/repo', branch: 'main' });
  });

  it('null when either half is empty, or there is no link', () => {
    for (const x of [undefined, '', 'api', ':main', 'api:']) expect(parseTaskLink(x)).toBeNull();
  });
});
