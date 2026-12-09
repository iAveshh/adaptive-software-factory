import { describe, expect, it } from 'vitest';
import { NotFoundError, TodoStore, ValidationError } from '../src/todos.js';

describe('TodoStore', () => {
  it('adds a todo that is not done and lists it', () => {
    const s = new TodoStore();
    const t = s.add('buy milk');
    expect(t).toEqual({ id: 1, title: 'buy milk', done: false });
    expect(s.list()).toEqual([t]);
  });

  it('trims titles', () => {
    expect(new TodoStore().add('  walk dog \n').title).toBe('walk dog');
  });

  it('rejects an empty title', () => {
    const s = new TodoStore();
    expect(() => s.add('')).toThrow(ValidationError);
    expect(s.list()).toEqual([]);
  });

  it('rejects a whitespace-only title', () => {
    expect(() => new TodoStore().add('   \t ')).toThrow(ValidationError);
  });

  it('increments ids', () => {
    const s = new TodoStore();
    expect(s.add('a').id).toBe(1);
    expect(s.add('b').id).toBe(2);
    expect(s.add('c').id).toBe(3);
  });

  it('completes a todo', () => {
    const s = new TodoStore();
    const t = s.add('a');
    expect(s.complete(t.id)).toEqual({ id: 1, title: 'a', done: true });
    expect(s.list()[0]?.done).toBe(true);
  });

  it('throws NotFoundError for an unknown id', () => {
    const s = new TodoStore();
    expect(() => s.complete(42)).toThrow(NotFoundError);
  });

  it('list returns copies so callers cannot mutate the store', () => {
    const s = new TodoStore();
    s.add('a');
    s.list()[0]!.done = true;
    expect(s.list()[0]?.done).toBe(false);
  });
});
