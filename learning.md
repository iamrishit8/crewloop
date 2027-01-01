# Lessons

One line each, as `- [area] lesson`. Crewloop merges repeats, keeps 40 and gives agents the ones that match their task.

- [gate] A spawnSync timeout needs `killSignal: 'SIGKILL'` to be a hard limit; through a shell it returns on time, but grandchild processes may keep running.
- [git] Fingerprints meant to survive commits need commit-invariance tests for nested repositories; limit: a further edit to an already-dirty nested file is not detected.
- [runtime/git] User Git config can change `git diff` output; pass explicit flags for any setting the fingerprint or diff depends on, and test with that config set.
- [proof] Never link real folders into a sandbox that runs project commands; copy them, and test with a command that deletes dependencies.
- [git] `git diff` rewrites the index's stat data even with --no-optional-locks; assert index bytes when forcing a refresh.
- [runtime/hook] When adding a new way a run can pause, check every `status === 'active'` guard, since agents may still be running.
- [auto] A child in its own process group needs handlers for every terminating signal plus a recorded PID and start time, and a run that gave up must never be reopened.
- [runtime/state] "This chat's run" must prefer an open run over a newer closed one, since a resumed run keeps its old creation time.
- [git] Git commands that decide what to commit or report must override the user's config, such as diff.relative and status.showUntrackedFiles, and a pathspec commit leaves a hook's re-staged files out of the
