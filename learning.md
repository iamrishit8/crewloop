# Lessons

One line each, as `- [area] lesson`. Crewloop merges repeats, keeps 40 and gives agents the ones that match their task.

- [gate] A spawnSync timeout needs `killSignal: 'SIGKILL'` to be a hard limit; through a shell it returns on time, but grandchild processes may keep running.
