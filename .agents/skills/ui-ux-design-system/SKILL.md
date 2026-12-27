---
name: ui-ux-design-system
description: Find current DIBWYL components, phone layouts and interaction examples before changing UI.
---

# Build a DIBWYL interaction

Start with the task the owner repeats on Android. A common sequence is to
dictate a purchase in ChatGPT, open the phone, check the amount or change
a category and see whether the correction reached ChatGPT.

1. Check the relevant behavior in `SPEC.md` and the composition examples in
   [DESIGN_SYSTEM.md](../../../DESIGN_SYSTEM.md#composing-phone-screens).
   Preserve financial meaning, offline state and recovery. Historical screen
   arrangements can change.
2. Follow the closest feature through `src/design-system/index.ts` to
   `src/design-system/components/` and `tokens.css`. Check actual call sites
   before changing shared props. Keep library-specific code inside the facade.
3. See a rendered example with `npm run dev` at
   [gallery](http://127.0.0.1:5173/did-it-become-what-you-like/src/design-system/gallery.html).
   Jump to Dialogs and open the modal sheet to exercise a staged edit, Cancel
   and Save. The gallery is a component sampler. Run a real application
   journey for routing, persistence, synchronization and full screen layout.
4. Use the [phone capture workflow](../ui-audit-workflow/SKILL.md) before and
   after a visual change. Inspect the screenshots. Run focused tests and
   `npm run gallery:verify` for shared behavior.

Watch for long names squeezing amounts into single characters, hidden actions
when the keyboard opens, and selection lists that reset on refresh. Try a
correction with a decimal comma, a multilingual merchant and an interruption.
A specific test for the observed failure is more useful than another layout rule.
