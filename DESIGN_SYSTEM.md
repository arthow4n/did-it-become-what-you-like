# Design System

## Composing phone screens

DIBWYL uses the dark **After Midnight** theme. Start with the task and the
purchase. A returning owner should be able to check the latest amount, correct
a category and see what reached ChatGPT without reading setup instructions.

| Task | Working reference | What matters on a phone |
| --- | --- | --- |
| Review purchases from chat | [AI inbox](src/features/mcp-ui/ai-activity-banner.tsx) · [integration test](e2e/ai-inbox.spec.ts) | The amount and item identify an entry. Tap the category to change it in place. Keep sync and review separate. |
| Find and correct a purchase | [Expenses](src/features/local-ui/expenses-screen.tsx) · [filters](src/features/local-ui/expense-filters.tsx) | Keep the first transaction visible in a normal day. Expose active filters and separate currencies. Return to the same period, search and row after editing. |
| Enter the next purchase | [Manual fields](src/features/local-ui/manual-expense-fields.tsx) · [entry test](e2e/expense-entry.spec.ts) | Amount first. Preserve incomplete input. Give each save action a stable location and make the result visible. |
| Edit a receipt line | [Review dialogs](src/features/receipt-ui/line-dialogs.tsx) · [saved line](src/features/receipt-detail/line-editor-dialog.tsx) | Keep edits local to the sheet until Save. Preserve the underlying receipt and scroll position on return. |
| Organize or configure | [Organization row](src/features/local-ui/organization-row.tsx) · [Settings](src/features/local-ui/settings-screen.tsx) | Make the useful part of the row tappable. Place secondary or destructive actions separately. |

[Run the phone journey](.agents/skills/ui-audit-workflow/SKILL.md) with
synthetic data. Use the [gallery](#checking-the-result) to inspect the shared
component separately.

## Foundation Decisions

- **View layer:** React with TypeScript 7 is confirmed. React Compiler is
  enabled for project-owned app, feature, and design-system components/hooks in
  both Vite builds, targeting React 19. Build summaries report compiled
  functions and safely skipped functions with their reasons. Keep existing
  manual memoization where it supplies precise control; compiler adoption does
  not replace narrow actor subscriptions or move expensive work off the UI
  thread.
- **Application state:** XState v5 remains the workflow authority; React binds
  to actors through `@xstate/react`.
- **Accessible behavior:** the repository-owned facade is the only application
  UI boundary. Maintained Mantine components provide applicable low-level
  behavior through public APIs; the facade translates their events and preserves
  product-oriented contracts.
- **Styling:** semantic After Midnight CSS custom properties remain the visual
  source of truth. Mantine provider values and component defaults map to those
  roles; library-specific customization stays inside `src/design-system/**`.
  Ordinary CSS, cascade layers, and scoped component styles remain valid for
  product layout. Do not add Tailwind, a runtime CSS-in-JS system, or a second
  styled component library for the MVP.
- **Icons:** use directly imported
  [`lucide-react`](https://lucide.dev/guide/react) icons. Text labels remain the
  default; icons never carry essential meaning alone.
- **Date, time, and file controls:** prefer Mantine's documented `DateInput`,
  `TimeInput`, and `Dropzone`/`FileInput` behind the facade when they preserve
  the product's string values, keyboard behavior, accessibility, and file/camera
  capture. Keep a native control as the explicit fallback when a Mantine wrapper
  cannot preserve useful platform behavior.
- **Dependencies:** declare and pin browser dependencies through the npm lockfile.
  The selected stable Mantine packages, React 19, Lucide, XState, TypeScript 7,
  Vite, happy-dom, and
  Chromium work together across the repository facade. No `@mantine/form`
  dependency is used.

Mantine provides maintained low-level behavior, not the product's semantic
appearance or workflow state. Application screens must import repository-owned
design-system components rather than styling Mantine or another library
independently. A screen may use ordinary semantic layout elements, but it must
not create a parallel button, field, overlay, notice, or status pattern.

## Ownership Boundary

The layers are:

```text
semantic tokens
    -> UI primitives
        -> reusable patterns
            -> domain composites
                -> screen compositions
```

- Tokens own visual decisions.
- UI primitives own accessible behavior and all interaction/visual states.
- Reusable patterns own common layout, feedback, and form composition.
- Domain composites translate snapshot-derived view models into expense-domain
  presentation.
- Screens arrange components and bind actor selectors/events.
- Design-system components never read IndexedDB, call external provider APIs or
  SDKs, perform navigation, or decide business rules.
- XState actors own durable workflow state and permitted actions. Components
  receive controlled values, status, and callbacks or typed event dispatchers.
- Mantine may own ephemeral interaction state such as focus and popover
  mechanics. It must not become a second source of business truth.
- Focusing a `SelectField` with Tab does not open its dropdown. Click, arrow
  keys, or typing in a searchable select opens it explicitly. Opening and
  closing have zero transition duration.
- Closed `SelectField` menus unmount their option trees. Open menus use bounded
  native scrolling, retaining the complete searchable catalogue and keyboard
  navigation without custom scrollbar observers or hidden option rendering. Keep
  an empty listbox mounted for Mantine's ARIA and keyboard registration. Menu
  opening and clean application navigation use interruptible React renders;
  field values, selection events, exit guards, and save completion stay
  immediate. Do not add timers, delayed field updates, or decorative motion to
  achieve this.
- Collapsed `Disclosure` panels unmount their children. Expansion uses an
  interruptible render; controlled and default-expanded states retain the same
  facade behavior. Durable input state belongs outside a collapsible list.
- Keep unchanged field siblings and editor feedback outside keystroke renders.
  Controlled values update immediately; do not defer typing or synchronize it
  through blur handlers to compensate for expensive surrounding renders.
## Design-system facade boundary

The design system maintains the public `src/design-system/index.ts` facade.
Feature and app files never import Mantine or another component library
directly. Public design-system props, refs, callback signatures, and types
remain library-neutral; library events are translated inside the facade. After
Midnight semantic tokens remain the source of truth and are mapped into
`MantineProvider` and facade defaults.

`DesignSystemProvider` is the single runtime entry for Mantine. It forces the
approved dark scheme and maps the semantic color, type, spacing, radius, focus,
control-height, z-index, and motion contracts into Mantine's theme and CSS
variables. The application and gallery import the facade-owned style entry so
Mantine's layered CSS is loaded before `tokens.css`; screens do not import
Mantine styles directly.

Mantine `styles`, `classNames`, provider APIs, copied source, private imports,
and raw palette indexes are confined to `src/design-system/**` and the
facade-owned provider. XState remains authoritative for durable form/workflow
state, date/time/file/camera controls remain behind the facade (prefer Mantine
wrappers with a native fallback), and domain composites remain repository-owned
compositions. Ordinary interaction and layout changes remain immediate (`0ms`);
only approved functional progress motion may move, with a reduced-motion
equivalent.

### Facade implementation classes

- **Direct Mantine wrapper:** one maintained Mantine primitive owns the
  applicable low-level behavior, while facade props and semantic tokens are
  translated internally.
- **Small facade composition:** a few Mantine primitives and semantic browser
  elements are combined to preserve a product contract that has no one-to-one
  library component.
- **Domain composite:** repository-owned presentation maps domain/view-model
  data to facade primitives. Mantine never receives domain state directly from
  application screens.
- **Approved native control:** the browser owns date, time, file, camera, or
  color input behavior; the facade supplies the shared field contract and
  presentation.

## Theme Tokens

The MVP has one dark theme and no theme switch. All colors use semantic custom
properties so a future light token set can be added without changing component
APIs. Components must not hard-code palette values.

### Color roles

| Token            | Initial dark value | Responsibility                                         |
| ---------------- | -----------------: | ------------------------------------------------------ |
| `canvas`         |          `#101315` | App background                                         |
| `surface-1`      |          `#171B1F` | Primary cards and navigation                           |
| `surface-2`      |          `#1E2429` | Raised controls and grouped sections                   |
| `surface-3`      |          `#272E35` | Popovers, selected rows, overlays                      |
| `border-subtle`  |          `#3B4650` | Non-essential separators                               |
| `border-strong`  |          `#596875` | Interactive boundaries; at least 3:1 on `surface-1`    |
| `text-primary`   |          `#E8EDF1` | Primary copy; softened rather than pure white          |
| `text-secondary` |          `#B7C0C8` | Supporting copy                                        |
| `text-muted`     |          `#89949E` | Metadata; still AA for ordinary text on `surface-1`    |
| `accent`         |          `#78DCCA` | Restrained primary action and selection                |
| `on-accent`      |          `#0A211E` | Text/icons on filled accent controls                   |
| `positive`       |          `#86D9AA` | Money back, always with `+` and/or text                |
| `negative`       |          `#FF9E9E` | Expense outflow, always with a minus sign or label     |
| `danger`         |          `#FF9E9E` | Destructive actions and errors; separate semantic role |
| `on-danger`      |          `#241113` | Text/icons on filled danger controls                   |
| `warning`        |          `#F0C674` | Review needed and mismatch states                      |
| `info`           |          `#8FC8F8` | Neutral information and synchronization                |
| `focus-ring`     |          `#9AE8DA` | Keyboard focus indicator                               |

Status containers use dark tinted surfaces derived from these roles, while
foreground text keeps AA contrast. The initial primary, secondary, muted,
accent, positive, negative/danger, warning, and info foregrounds all exceed
4.5:1 on `surface-1`, and `on-danger` exceeds 4.5:1 on `danger`; token changes
must be rechecked rather than assuming the role name guarantees contrast.

### Type, spacing, and shape

- Use the platform UI stack: `system-ui`, `-apple-system`, `BlinkMacSystemFont`,
  `"Segoe UI"`, sans-serif. Do not download a font for MVP.
- Type steps are 12, 14, 16, 20, and 28 CSS pixels. Body and form controls start
  at 16px on mobile. Line heights remain between 1.25 and 1.55 by role.
- Money uses `font-variant-numeric: tabular-nums`; it does not use a separate
  monospace family.
- Spacing uses a 4px base with named steps: 4, 8, 12, 16, 20, 24, 32, 40, 48,
  and 64px. Components choose named steps, never arbitrary local gaps.
- Control heights are normally 48px, never below the agreed 44px target.
- Corner radii are 8px for controls, 12px for cards, 16px for sheets/dialogs,
  and a pill radius only for chips, badges, and compact segmented choices.
- Shadows are subtle and reserved for overlays or materially raised surfaces.
  Ordinary hierarchy comes from surface and border roles, not glow.
- A visible focus ring is 2px with a 2px offset and must remain unobscured.
- Ordinary state changes, navigation, overlays, expansion, and responsive
  recomposition are immediate: the default transition duration is `0ms` for
  every user, not only in reduced-motion mode. Motion is permitted only when it
  communicates ongoing work or another state which would otherwise be unclear,
  such as an indeterminate progress indicator; it must be restrained and never
  delay interaction. Reduced-motion mode removes even non-essential functional
  movement while preserving equivalent static state feedback.

### Responsive layout

Initial content-driven ranges, subject to visual verification, are:

| Range   |            Width | Composition                                        |
| ------- | ---------------: | -------------------------------------------------- |
| Compact |      below 720px | Bottom navigation, one column, sheets/full screens |
| Medium  |       720–1023px | Rail where it fits, bounded one/two-column content |
| Wide    | 1024px and above | Rail plus list/summary or list/detail columns      |

- Maximum app content width: 1200px.
- Maximum ordinary form width: 640px.
- Maximum settings/readable content width: 760px.
- Maximum receipt/conflict review width: 960px.
- Respect safe-area insets for fixed mobile actions and bottom navigation.
- Breakpoints may be tuned in the component gallery after visual inspection, but
  screens must not branch on device names or duplicate workflows.

### Layout and touch

- Aim for at least 44px touch targets and a clear separation between adjacent
  actions. Use the spacing and layer tokens in `src/design-system/tokens.css`.
  Let compact controls take their natural width. Give related fields such as
  amount and currency one row when both remain usable. Stack or wrap when
  long content, a narrower viewport or larger type requires it.
- In flex rows, let descriptive text shrink and wrap with `min-width: 0`.
  Keep ordinary amounts together. Give an exceptional amount its own space or
  allow a last-resort wrap so the full sign, currency and digits stay readable.
  Test a long merchant beside a large amount. Avoid a column of single digits.
  Top-align unequal grid items to keep short controls from stretching.
- For Expenses, the concrete period opens the date field. Day, Month and Year
  keep the anchor date, All drops the date restriction, and Today returns to
  the local calendar day. The bookkeeping cutoff affects new entry defaults.
  Stage amount ranges in the filter sheet until Apply. Removing a filter
  should visibly update both the list and the matching totals.
- Put infrequent choices behind descriptive actions. Show quick choices near
  the current value, and keep the whole list searchable where useful.
  See [shared category choices](src/features/category-choices.tsx) and
  [CategoryPicker](src/design-system/components/domain/category-picker.tsx).
- Mark required fields. Skip repeated “(optional)” labels. Explain a blank
  value when it affects the result, as with a menu bill total.
- End page forms with StickyActionBar. On phones it meets the navigation bar
  or the bottom of the viewport, including at the end of a long form. Keep
  secondary controls inside the scrollable content above it. In a long
  AdaptiveDialog, use FormActions with
  `ds-dialog__pair ds-dialog__footer` for two short actions. Check that the last
  field scrolls clear of the footer. Leave room for errors. Toasts must leave
  actionable controls usable.
- Cancel staged edits without applying them. A single-choice sheet can commit
  on selection. Give each sheet an accessible title, a way to close and a
  predictable focus destination. Back dismisses the top sheet first. Guard
  dirty workflows and hide draft warnings on pristine forms.

## Component scope

`src/design-system/index.ts` is the current public component inventory; the
development-only gallery is its visual verification surface. This document
defines component boundaries rather than manually mirroring implementation
exports.

Expose a primitive when its interaction, accessibility contract, or semantic
token mapping is shared. Keep product/domain composites repository-owned and
assemble them from facade primitives. Split a component when it has a stable
responsibility, independent variants/tests, or multiple consumers; tiny private
layout helpers may remain colocated.

Every interactive facade component supports applicable default, hover, pressed,
focus-visible, selected, disabled, pending, invalid, and read-only states. A
pending control keeps its label or an equally descriptive accessible name.

## Interaction and Content Rules

- One screen has one clear primary action. Secondary and dangerous actions do
  not visually compete with it.
- Use sentence case and direct verbs: **Save expense**, **Review conflicts**,
  **Delete everywhere**. Avoid tutorial copy and unexplained jargon.
- Amounts always show currency and natural sign. Color supplements the `+`/`-`
  and text; it never replaces them.
- Disabled controls explain why nearby. Do not use disabled state to conceal a
  recoverable error or required setup path.
- Errors appear next to the responsible field/action and in an error summary
  when submission fails. Focus moves only when that helps recovery.
- Toasts confirm non-critical completed actions and never contain the only copy
  of important information. Persistent problems use a banner or inline notice.
- Destructive actions state scope, offer the agreed safety export where
  applicable, and use danger styling only at the decision point.
- Empty states explain the current scope and offer the single most useful next
  action. They do not become tutorial pages.
- Loading uses a stable layout. Prefer a labeled progress/status state over a
  spinner with no explanation for any operation that may take noticeable time.
- Lists use stable IDs as keys. Reordering always has keyboard controls in
  addition to drag interaction.
- Saved receipt detail uses a clear `View receipt` entry point from a receipt
  group and keeps line activation within the receipt-detail workflow. The detail
  hierarchy must show metadata and reconciliation before destructive actions,
  and must distinguish purchase lines from adjustments without relying on color.
  Receipt groups keep that entry point explicit rather than making an entire
  expanded group an ambiguous click target; management line cards do not render
  the review-only selection checkbox.
- Receipt metadata and line editors use the shared Field, FormActions,
  DraftStatus, and AdaptiveDialog contracts. Dirty staged values are owned by
  the XState actor; in-app exits offer Keep editing and Discard changes, and
  successful destructive actions restore focus to the expense-list entry point.
- Receipt management remains usable at compact, medium, and wide widths. On
  compact screens detail becomes a focused sequence with safe-area-aware
  actions; on wider screens it may use the approved MasterDetail composition.

## Checking the result

- Run `npm run dev` and open the
  [development gallery](http://127.0.0.1:5173/did-it-become-what-you-like/src/design-system/gallery.html).
  The quick links lead to field, filter, saving, money and dialog examples.
  Under Dialogs, open the modal sheet, type a change, Cancel, reopen and Save.
  Test keyboard focus on return. Other fixtures include static states.
- `npm run gallery:verify` builds the separate gallery and runs the pinned
  browser with axe. It checks for horizontal overflow at three widths and
  inspects an open menu and an edit sheet. View `.agent-browser/artifacts/design-system-*.png`.
  Automated checks have limited coverage of contrast, focus order and touch.
- Use `npm run audit:capture -- .e2e-artifacts/phone -g '390.*spending'`
  for actual application screens. Check visible rows, signed totals, keyboard
  clearance, overlays and return paths. Exercise state changes in the relevant
  `npm run test:e2e -- <suite>` journey. Check callers of a changed facade.
  When testing a keyboard resize, use `expectFieldInReach` from
  `e2e/playwright.ts` to catch a focused input covered by a sticky button.
  Report physical-device testing separately from browser emulation.

## Deferred Work

- A light token set and theme switch.
- Charts and trend visualizations.
- A separate desktop table product.
- Brand illustration, custom iconography, and downloaded web fonts.
- Additional density modes or user-selectable visual preferences.

These are not implementation tasks in the MVP orchestration plan.
