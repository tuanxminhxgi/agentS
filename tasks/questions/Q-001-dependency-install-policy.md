---
id: Q-001
title: How may the developer install npm dependencies for the project scaffold (T-001)?
status: closed
blocks: [T-001]
updated: 2026-12-10T15:58:16.076Z
---

## Question
T-001 creates `package.json` and must produce a matching `package-lock.json` and `node_modules` (vitest,
typescript, eslint, kysely, pg, pino, zod, yaml, @anthropic-ai/sdk). The developer role's allow-list
(`Bash(npm run:*)`, `Bash(npm test:*)`, `Bash(node:*)`, `Bash(npx:*)`, `Bash(cd:*)`) does not allow
`npm install` or `npm ci`, so the developer cannot create the lockfile. Changing the allow-list or the worker
setup is policy in `.claude/agent-queue.config.json`, which only the owner may edit.

A second, related point: workers link `node_modules` from the main checkout (`worker.linkDirs`). After T-001 is
merged, the main checkout needs an installed `node_modules` once, or every parallel task fails on missing packages.

## Options
- A: Add `"Bash(npm install:*)"` and `"Bash(npm ci:*)"` to `roles.developer.bash` in
  `.claude/agent-queue.config.json` (keep the built-in entries in the list). After T-001 merges, run `npm ci` once
  in the main checkout.
- B: No policy change. When the developer has written `package.json`, T-001 stops in needs-human; the owner runs
  `npm install` in T-001's worktree and commits the lockfile, then `npm ci` once in the main checkout.
- C: Put `npm install --no-audit --no-fund` as the first `verify:` line of T-001 (verify lines are allowed to the
  developer verbatim). No config change, but every verify run then needs the network and may rewrite the lockfile.

## Recommendation
A. Requirements 02-04 will add more packages (msw/nock, readability, jsdom, satori...), so the developer will
need `npm install` again. A keeps that a normal, reviewable step: it only runs in the serial lane, because
`package.json` is under the built-in `lockfile` lock. B needs a person for every dependency change. C makes
verification depend on the network.

## Answer
A
