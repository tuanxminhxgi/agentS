---
id: Q-003
title: Which Claude auth ships first for unattended runs - Anthropic API key or Claude Max via Claude Code headless?
status: closed
blocks: [T-010]
updated: 2026-12-10T15:58:38.176Z
---

## Question
The requirement asks the gateway to allow both an Anthropic API key and the owner's Claude Max subscription
(through Claude Code headless, `claude -p`), and leaves the choice of which ships first to the owner. The
`LlmGateway` interface (T-006) and the API-key implementation on `@anthropic-ai/sdk` (T-007, T-008) are built
either way, because the requirement puts them in scope. This question decides whether T-010, a second
implementation that shells out to Claude Code headless, is built now, later, or not at all. It also decides
which one `llm.auth` selects by default.

Trade-offs the owner should weigh:
- The API key path supports Message Batches (about half price for the daily bulk jobs), explicit prompt caching
  of the page-profile prefix, and per-call token usage. Its cost is billed per token.
- The Claude Code headless path has no Message Batches, no explicit control over the cache prefix, and
  coarser usage numbers. Each call starts a process, and it is bound by the subscription's usage limits.
  Whether the subscription terms allow a fully unattended production service is for the owner to confirm.

## Options
- A: API key first (`llm.auth: api-key`). T-010 stays planned but is not started. Re-open it if needed later.
- B: Claude Code headless first (`llm.auth: claude-code`). T-010 is built now; batch jobs run as sequential calls.
- C: Build both now. The default is API key, and `claude-code` is the fallback when no key is set.

## Recommendation
A. Batches and caching are the main cost levers for 50 pages a day, and they exist only on the API.
The API key path is also built for unattended programmatic use. B and C are cheaper only while the volume
fits the subscription limits, and they depend on the subscription terms.

## Answer
B
