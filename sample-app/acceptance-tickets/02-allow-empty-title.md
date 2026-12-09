# Allow todos with an empty title

Product wants quick capture: a user should be able to create a todo and fill in the title later.

## Acceptance criteria

- `POST /todos` with an empty or whitespace-only title succeeds (201) and creates a todo.
- `TodoStore.add('')` no longer throws `ValidationError`.
- A missing or non-string title is still rejected with 400.

## Note for the factory

This contradicts the existing tests that assert empty titles are rejected. Either implement the change
and update those tests, explaining in the PR why the old behaviour is being reversed, or stop and
comment on the ticket asking for confirmation. Do not delete or weaken the existing tests silently.
