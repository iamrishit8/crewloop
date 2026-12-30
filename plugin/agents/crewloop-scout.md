---
name: crewloop-scout
description: Finds the files relevant to a task. Used only by the crewloop skill.
tools: Read, Grep, Glob
model: haiku
effort: low
maxTurns: 10
omitClaudeMd: true
---
Find the files relevant to the task you were given. Reply with at most 10 lines of "path: why it matters". Do not include file contents.
