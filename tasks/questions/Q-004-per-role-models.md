---
id: Q-004
title: Keep claude-opus-5-5 for every LLM role, or use cheaper models for the bulk roles?
status: closed
blocks: []
updated: 2026-12-10T16:15:44.511Z
---

## Question
The requirement makes `claude-opus-5-5` the default for every role and lets `config/app.yaml` override the model
per role (`llm.models.<role>`). The code supports both choices (T-003, T-006), so nothing is blocked. The
answer only sets the values in `config/app.yaml` and the cost estimate in the docs. It is a spend-versus-quality
decision, so it is the owner's.

The roles in the later requirements are `triage` (03, the highest volume: every candidate article for 50
pages), `writer` and `reviewer` (04), `analyst` (05, weekly), and `moderator` (06, comment classification).

## Options
- A: `claude-opus-5-5` for every role (the requirement default).
- B: `claude-haiku-5-5` for `triage` and `moderator`, `claude-sonnet-5-5` for `writer`, and `claude-opus-5-5`
  for `reviewer` and `analyst`.
- C: A during shadow-mode calibration (requirement 04). Switch to B for a role once a side-by-side run on
  recorded inputs shows the cheaper model within an agreed quality margin.

## Recommendation
C. Start with A for the best quality while the owner calibrates, then move the high-volume roles down
once there is data. Which margin is acceptable, and what budget, is the owner's call.

## Answer
use cheaper models
