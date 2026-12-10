---
id: Q-008
title: Which licensed stock-photo API should provide image backgrounds - Pexels, Unsplash, both, or none for now?
status: closed
blocks: [T-041]
updated: 2026-12-10T16:39:10.896Z
---

## Question
Requirement 04 allows card backgrounds "from a licensed stock API (Unsplash/Pexels) with attribution stored, or a
solid/gradient background". Gradient and solid backgrounds are built anyway (T-040) and are the default, so nothing
else waits. T-041 adds a photo provider, and that is the owner's choice for three reasons:

- **Licence and API terms** (legal): the photos are re-uploaded to Facebook as part of a branded post on 50 pages.
  Pexels' API terms ask for attribution where possible and allow downloading. Unsplash's API guidelines ask apps to
  hotlink images and to call a download-tracking endpoint when a photo is used; whether a re-uploaded Facebook post
  fits those guidelines is for the owner to confirm.
- **Account and key**: the owner creates the developer account and puts the key in `.env` (`PEXELS_API_KEY` or
  `UNSPLASH_ACCESS_KEY`). Free tiers have hourly request limits (50 pages x 2-3 posts a day fit easily).
- **Brand look**: stock photos make cards look richer but more generic. Gradient cards are more recognisable per page.

## Options
- A: Pexels only (`image.stock.provider: pexels`).
- B: Unsplash only, with its download-tracking call.
- C: Both, selectable per installation in `config/app.yaml`.
- D: None for now. Gradient/solid cards only; T-041 stays parked.

## Recommendation
A if the owner wants photo backgrounds now: Pexels' terms fit download-and-reuse with attribution, and the API is
simpler. D if the owner prefers recognisable gradient cards during the shadow-mode calibration. The choice is the
owner's because it rests on licence terms and an account only the owner can open.

## Answer
A

(decided by autopilot, 2026-12-10: the question's own recommendation — review it in the pull request and change it if it is wrong)
