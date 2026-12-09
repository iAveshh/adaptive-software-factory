export interface Todo {
  id: number;
  title: string;
  done: boolean;
}

export class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ValidationError';
  }
}

export class NotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NotFoundError';
  }
}

/** In-memory todo store. Data is lost when the process exits. */
export class TodoStore {
  private todos: Todo[] = [];
  private nextId = 1;

  add(title: string): Todo {
    const trimmed = typeof title === 'string' ? title.trim() : '';
    if (trimmed === '') throw new ValidationError('title must not be empty');
    const todo: Todo = { id: this.nextId++, title: trimmed, done: false };
    this.todos.push(todo);
    return { ...todo };
  }

  list(): Todo[] {
    return this.todos.map((t) => ({ ...t }));
  }

  complete(id: number): Todo {
    const todo = this.todos.find((t) => t.id === id);
    if (!todo) throw new NotFoundError(`todo ${id} not found`);
    todo.done = true;
    return { ...todo };
  }
}
