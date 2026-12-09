# Add optional due dates to todos

Users want to record when a todo is due.

## Acceptance criteria

- `POST /todos` accepts an optional `dueDate` in the JSON body: an ISO calendar date, `YYYY-MM-DD`.
- A `dueDate` that is not a real calendar date (for example `2026-02-30` or `tomorrow`) or not a string is rejected with 400 and `{error}`; the todo is not created.
- Omitting `dueDate` keeps today's behaviour; such todos have no `dueDate` field.
- `GET /todos` and the `POST /todos` response include `dueDate` when set.
- `TodoStore.add(title, dueDate?)` validates and throws `ValidationError` for a bad date.
- Existing tests keep passing; new tests cover valid, invalid and absent dates at both the store and HTTP level.

## Touches

`src/todos.ts`, `src/server.ts`, `test/todos.test.ts`, `test/server.test.ts`.
