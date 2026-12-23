# Update zforge in your project

This page moves your project to a newer zforge version with one pull request.

It works for projects set up with 2.0.0 or later. You need the `workflow` permission: `gh auth refresh -s workflow`.

## Update

1. In a clone of your project, run:

   ```bash
   zforge update
   ```

   You see what is new and what needs your attention. If the new version is not the one you have installed, zforge asks before it downloads it. It checks the download before it runs it. Then it opens a pull request. Your checkout is not changed.
2. Read the pull request, above all "Needs your attention" and "Left as they are".
3. Let running zforge runs finish. Approve or cancel deploys that wait.
4. Merge the pull request.
5. Bring open changes up to date:

   ```bash
   zforge update --open-changes
   ```

6. Run `zforge check`. It lists anything that is still missing. If it says your own `zforge` command is older, it gives the install command.

`zforge update` is not the same as the comment `/zforge update`. The comment only merges the default branch into one change.

## What `--open-changes` does

A change is a `zforge/*` pull request. The command finds those whose workflow or zforge files are behind the default branch. It asks once, then has GitHub merge the default branch into each with your login.

Each update starts a run, which costs agent time:

- A change that was already verified runs its tests and verification again, and AI review when it is on.
- A change that runs on a member's computer needs that member's `zforge run`.
- Review and deploy approvals must be given again. Spec and plan approvals stay.

It leaves out a change that is already deployed: merge that one. It names a change with a conflict, or one that edited `.github/workflows` or `.zforge` itself. It refuses while the update pull request is still open.

## Options

| Option | What it does |
|---|---|
| `--dry-run` | shows the pull request text and changes nothing |
| `--version <v>` | goes to that version instead of the newest |
| `--allow-older` | allows an older version; 2.0.0 is the oldest |
| `--replace <file>` | overwrites a zforge file that you edited by hand |
| `--yes` | downloads without asking |

A zforge file that you edited is left alone and named. If it is `zforge.yml`, `prelude.sh` or `zforge.mjs`, the update stops until you use `--replace`.

`CHANGELOG.md` in the zenith-forge repository lists what each version changed.

## Without the installed command

In a checkout of zenith-forge, run `git pull`, `npm ci` and `npm run bundle`. Then in your project:

```bash
node <zforge folder>/dist/zforge-member.mjs update
```

To write the files into your own branch instead, run `node <zforge folder>/dist/zforge.mjs install --target .`. Commit, open a pull request and merge it. Edited files are skipped unless you add `--force`.

The install refuses when its list of reviewed dependencies is older than 180 days. If `zforge.yaml` has dependency entries you edited, review them and set their `reviewedAt` date.

## Coming from 1.x

A project set up with a 1.x version cannot be updated, and `zforge` does not move it. Remove the old package and the old project files first, then set up again. The [README](../../README.md) lists what to remove and what you can keep.

## See also

- [Troubleshooting](../troubleshooting.md)
- [Command reference](../cli.md)
- [Set up zforge by hand](set-up-by-hand.md)
- [Status](../status.md)
