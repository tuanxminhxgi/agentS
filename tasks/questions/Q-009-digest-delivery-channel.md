---
id: Q-009
title: Should the daily digest also be sent somewhere (email, Telegram, Slack), and where?
status: closed
blocks: []
updated: 2026-12-10T16:56:03.633Z
---

## Question
Requirement 06 lists this as an open question, and its scope puts push notifications out ("later; the digest is a
file for now"). So no task waits for the answer: T-054 writes `reports/digest/<date>.md` and nothing else. The
answer decides whether a follow-up requirement is written, and for which channel.

It is the owner's call because it picks an outside service, its account, and where data about the pages goes. The
digest has public comment excerpts and the names of paused pages, and any channel needs a new secret (bot token,
SMTP password or webhook URL) in `.env`.

## Options
- A: File only for now. Revisit after a few weeks of reading digests. Nothing to build.
- B: Telegram bot message. The owner creates a bot, gets the chat id, and gets a short summary (paused pages, trips,
  cost) plus the file. It reaches the phone and needs only an HTTPS call, so no new dependency. Needs
  `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`.
- C: Email over SMTP. Needs an SMTP account and probably a new npm dependency (nodemailer).
- D: Slack incoming webhook. Simple, but only useful if the owner already uses Slack.

## Recommendation
A for now, then B if the owner wants alerts on the phone. The requirement already scopes delivery out, and
breakers pause pages without waiting for anyone to read anything. If a channel is wanted, Telegram costs the least
to set up from Vietnam and works from a phone. Its first version should send only the summary and alerts, not the
comment excerpts.

## Answer
A

(decided by autopilot, 2026-12-10: the question's own recommendation — review it in the pull request and change it if it is wrong)
