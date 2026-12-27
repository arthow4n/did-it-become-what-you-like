---
name: ui-audit-workflow
description: Reproduce and inspect DIBWYL journeys in an isolated phone browser. Use for UI audits, visual changes and interaction regressions.
---

# Review a real task on the phone

Pick a goal and a failure you could observe. For example, return from ChatGPT,
change the last coffee's category, sync, and confirm the corrected category
reaches the chat snapshot. Start with the focused check below.

Use the Node version in `.node-version`, `npm ci`, then `npm run browser:install`.
Playwright starts or reuses the development server on 127.0.0.1 port 5173.
Use disposable contexts and synthetic data. Keep real accounts, backups,
credentials and purchases out of tests and artifacts.

```sh
npm run audit:capture -- .e2e-artifacts/before -g '390.*inbox'
npm run test:e2e -- ai-inbox
# Repeat the capture after editing, using a separate output directory.
npm run audit:capture -- .e2e-artifacts/after -g '390.*inbox'
```

- Open the actual PNGs, for example `390-inbox-category.png`. Inspect the
  viewport before any scrolling. Can you identify the purchase and reach the
  right action without losing the list position? Look at the signed amount,
  contrast, labels, keyboard clearance and competing actions.
- Replace `inbox` with `spending`, `receipt`, `organize` or `settings`. Drop the
  width for 360, 390 and 430px touch coverage. Drop `-g` and its argument for
  all journeys. Set `AUDIT_EXTRA_VIEWPORTS=1` to include 320 and 1280px.
- The capture suite catches page errors, page overflow and selected controls
  obscured by overlays. Full-page screenshots and `toBeVisible()` alone miss
  controls behind the bottom bar. An automatic click can scroll a button into
  view. Check reachability before clicking.
- For a new state, adapt `e2e/audit/ui-audit-capture.spec.ts`. Import
  `test` from `e2e/playwright.ts` and use `isolatedContext` for fresh storage
  and network blocking. Keep viewport sizes in the test. The fake Drive,
  ChatGPT and Gemini responses exercise local integration only.
- Exercise the action, cancellation, Back, recovery and resulting records
  as appropriate. Put durable assertions in the focused journey or unit suite.
  Report the observed behavior, checks and any limits of emulation. Keep
  comparison images and temporary notes in ignored directories.

For shared components, also use `npm run gallery:verify` and the
[design system](../../../DESIGN_SYSTEM.md). The gallery and app exercise
different states. Choose the most relevant application screen too.
