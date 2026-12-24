# Only reviewers approve: rows on real GitHub

Spec `docs/superpowers/specs/2026-12-24-reviewers-only-approval-design.md`, plan `docs/superpowers/plans/2026-12-24-reviewers-only-approval.md`. They need a repository with two people who have write access: one listed in `reviewers` and one developer who is not. Tested offline only so far.

| Row | What | Passes when | Seen |
|---|---|---|---|
| RO1 | With `approvals.reviewersOnly: true`, the developer adds `zforge:spec-approved` to a change that waits for spec approval | no plan is written, and one comment says the label does not count and names the reviewers; a second run posts no second comment | not run |
| RO2 | The reviewer removes that label and adds it again | the change moves to the plan | not run |
| RO3 | Without the setting (the default), the developer adds `zforge:spec-approved` to another change | the change moves to the plan, and there is no such comment | not run |
