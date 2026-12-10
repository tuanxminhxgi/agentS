---
id: T-031
title: "SUPERSEDED stub - delete this file (the CLI task is T-029-ingest-cli-commands.md)"
status: draft
deps: []
gate: none
verify: []
manual: []
owner: null
updated: null
complexity: S
tier: standard
domains: []
touches: []
locks: []
blocked-on: []
revise-for: []
pattern: auto
steps: []
context: news-ingestion
workflow: null
---

# SUPERSEDED - delete this file

This file was the planner's first draft of the ingest CLI task. While the planner was writing,
the harness created T-024 (an unrelated incident fix) and renumbered the colliding ingestion tasks.
That left this file with the same id as the `todo` task `T-028-ingest-page-orchestration.md`,
and the duplicate id broke every queue command.

The planner may not delete files, so it changed this file's id to `T-027`. The loader skips a
duplicate draft whose id an earlier file already holds (`T-027-ingest-near-duplicate-fingerprints.md`),
so this stub is ignored. The real CLI task is `tasks/T-029-ingest-cli-commands.md`.

A human should delete this file (see Q-006).
