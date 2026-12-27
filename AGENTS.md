# Agent Instructions

## Start here

The owner primarily logs purchases through ChatGPT and reviews or corrects
them on an Android phone in portrait. Expect voice dictation, fragments and
transcription errors. Infer intent from context and ask only when the answer
materially affects the outcome. Keep questions short and prioritize them.

- Use the Node version in `.node-version`, then `npm ci` and
  `npm run browser:install` for browser work. `npm run dev` serves the app
  under `/did-it-become-what-you-like/`.
- **UI changes** · [Phone patterns and examples](DESIGN_SYSTEM.md#composing-phone-screens)
  and [component guide](.agents/skills/ui-ux-design-system/SKILL.md).
- **See an actual phone state** ·
  `npm run audit:capture -- .e2e-artifacts/phone -g '390.*inbox'` and open
  the resulting PNGs. Replace `inbox` with `spending`, `organize`, `receipt`
  or `settings`. [Capture guide](.agents/skills/ui-audit-workflow/SKILL.md).
- **ChatGPT changes** · See `server/mcp-protocol.ts`, `server/mcp-entry-context.ts`
  and `server/mcp-tools.ts`. Test with `npm test -- server/mcp.test.ts`
  and `npm run test:e2e -- ai-inbox`. Use isolated synthetic data. Never test
  writes against the owner's ledger, Drive or connected MCP account.

### MCP authorization

- Preserve shared history and the shared pending inbox across assistants of
  one owner. Different verified accounts must stay isolated. A direct key
  and an unrestricted OAuth request keep full access.
- Keep literal tool names in the registry. Declare every tool in
  `server/mcp-permissions.ts`, check its discovery hints and add a successful
  workflow fixture. Never infer authorization from a hint. Check direct calls
  with both restricted grants and ensure denial happens before data access.
  Keep write-only acknowledgements free of prior records and detailed errors.
- Use `server/mcp-scopes.ts` for strict validation. Never apply the default
  to malformed input or persisted grants. Keep the matrix in `SPEC.md` and
  lifecycle notes in `DEPLOYMENT.md` current. Run `npm test -- server` using
  synthetic Miniflare data and mocked Drive.

## Git Workflow

- Automatically commit and push completed repository changes unless the repo
  owner says otherwise.
- Keep commits focused and use commit messages that describe the completed
  change.
- Any spec/impl plan/decision type of document deletion (archiving) should be
  committed with `[archive]` in the commit message.
- Never force-push or overwrite unrelated work to satisfy the automatic-push
  preference. Integrate concurrent remote changes safely.

## UI and Implementation Workflow

- An implementation request authorizes routine design decisions. Keep a
  discussion or review scoped to the requested advice unless asked to implement.
- Check relevant behavior in `SPEC.md`, `DESIGN_SYSTEM.md` and the actual
  shared components. Preserve the underlying user task. Update guidance if
  a change invalidates a documented pattern.
- Create or amend `IMPLEMENTATION_PLAN.md` only when the repo owner explicitly
  asks to convert work into a planned milestone, or when carrying forward an
  already active approved milestone. Do not infer a plan from the size of a
  request, a UI audit, or ordinary implementation work.
- A planned milestone has dependency-ordered tasks, contract or acceptance
  gates, parallel ownership, or a resumable handoff need. Put its executable
  plan, orchestration procedure, task statuses, current checkpoint, review/fix
  loop, and resumable coding-agent prompt in the single `IMPLEMENTATION_PLAN.md`
  source of truth. Do not scatter live progress across several planning files.
- An ordinary focused fix is recorded by its commit, regression tests,
  validation evidence, and handoff. It must not create or update the plan unless
  it belongs to an active planned milestone.
- For an active planned milestone, an implementing or orchestrating agent must
  read the plan first, reconcile its checkpoint with the repository and test
  state, update it after every completed or blocked planned task, and resume
  from the next dependency-ready item. It must not treat a stale checklist as
  stronger evidence than the actual repository.
- Every planned milestone ends with a final/archive task. Keep only a concise
  released-baseline summary in the living plan and prune completed task
  matrices, temporary evidence, and other historical detail; Git history remains
  the durable record.
- After a rate limit, lost session, machine restart, or interrupted sub-agent
  involving an active planned milestone, follow its Interruption and Recovery
  Protocol before dispatching or editing. Audit `master`, its upstream, every
  branch and worktree, uncommitted changes, unpushed commits, recorded
  validations, and stale `IN_PROGRESS` ownership. Preserve all work and never
  guess that a task is complete merely because a commit or checklist entry
  exists.
- Context compaction alone does not require a full recovery audit when the same
  agent session continues, Git state is known and clean, no command or push was
  interrupted, and no active planned milestone has uncertain ownership. Confirm
  `git status --short --branch` and continue.
- Every implementation task must include and pass appropriate tests before it is
  marked complete. Prefer pure unit and XState actor tests for business rules
  and workflows, adapter integration tests for boundaries, and component tests
  for rendering, accessibility semantics, variants, and event wiring.
- Reuse centralized test infrastructure in `src/test-support/**` (such as
  `withComponentHarness`, `withAriaGlobals`, `settle()`, `waitForActorState()`,
  deterministic clock/ID factories, and canonical fake ports in
  `src/test-support/fakes/ports.ts`). Do not re-declare parallel fake ports,
  copy-paste inline window/DOM shims, or reimplement custom async event polling
  loops in individual test files.
- Validation task vocabulary:
  - `npm run fmt:check` and `npm run lint` check source and configuration.
  - `npm run typecheck` generates Worker types and checks app, Worker, scripts,
    and E2E code with TypeScript.
  - `npm test` runs the Vitest suite. `npm run test:affected` checks the Vitest
    import graph for changes relative to HEAD.
  - `npm run release:verify` checks an already built `dist/` artifact.
  - `npm run verify` is the CI gate for formatting, lint, type checking,
    tests, the Pages build, artifact verification, and dependency audit.
  - `npm run build` additionally packages the Worker for Workers Builds.
  - Browser E2E and gallery checks run through `npm run test:e2e` and
    `npm run gallery:verify`.
- Use risk-based validation. For an ordinary change, format and lint the
  applicable files, run `npm run test:affected` or select a suite with
  `npm test -- <path>`, and run `git diff --check`. Select a separate build,
  browser, Pages, or CI check when the import graph cannot cover the change.
- Run `npm run verify` locally as a final preflight for cross-cutting changes
  or to diagnose CI failures. CI/CD is the authority for merge and deployment.
- For a visible interaction change, inspect a real phone-sized viewport and
  verify the affected journey. Capture before and after when practical.
  Check signed totals, retained input and focus after return where relevant.
  `npm run verify` omits Playwright, visual inspection and the gallery.
- Record checks and results. Reuse valid evidence for unchanged code. Use
  the available harness to track running commands through completion.
- Keep E2E coverage deliberately small and limited to critical journeys and
  browser-integration seams which unit, actor, and component tests cannot prove.
  Do not duplicate the same state-transition assertions at every test layer.
- A fake Drive E2E journey verifies only that the browser UI, actors, and
  adapter boundary are wired together. Test merge rules, retries, causal replay,
  and conflict combinations at the domain, actor, or adapter integration layer.
- UI interaction and state changes are immediate by default. Do not add
  decorative navigation, overlay, expansion, or layout animations. Motion is
  reserved for restrained functional progress feedback and must retain an
  equivalent static reduced-motion presentation.
- Error visibility on mobile and desktop: Mobile and PWA runtime environments do
  not have an accessible developer console. All errors—including authentication
  failures, synchronization errors, server/network rejections, and
  misconfigurations—must be visibly surfaced to the user in the application UI
  (via inline notices, error banners, or status panels with descriptive,
  actionable copy) rather than relying on console logging or silent failures.
- Git worktrees may be used for concurrent implementation agents when isolation
  materially reduces file collisions or integration risk. Do not create them for
  ordinary documentation, sequential work, or concurrency without genuinely
  independent dependency-ready tasks.
- When worktrees are used, the orchestration plan must assign disjoint
  ownership, name one integration owner, define merge and verification order,
  and preserve every unintegrated change. Never remove a worktree containing
  uncommitted or unmerged work.

### Codebase Decomposition and File Structure

- Follow the component folders under `src/design-system/components/`. Keep
  export barrels focused on exports. Co-locate small private helpers with
  their primary consumer.
- **Feature and actor modularity**: Do not build monolithic multi-thousand-line
  files. When complex features, state machines, or screens grow or encompass
  multiple responsibilities (e.g. data types, pure operations, actor machines,
  dialogs, and screen hosts), decompose them into a dedicated directory
  submodule (such as `src/actors/manual-expense/`, `src/actors/receipt/`,
  `src/features/receipt-detail/`, `src/features/sync-runtime/`).
- **Backward compatibility and facades**: Submodules must provide an `index.ts`
  or maintain the legacy entry file as a re-export barrel so existing consumers,
  routes, and tests continue resolving without breaking imports.
- **Separation of concerns**: Keep pure business calculations, draft mutations,
  and view-model projection helpers isolated in dedicated files (e.g.
  `operations.ts`, `view-models.ts`, `draft.ts`) separate from XState machine
  definitions and React UI render trees for testability and clarity.

### Design-system facade boundary

Files under `src/features/**` and `src/app/**` use only the repository
design-system facade; they do not import component libraries directly. The
detailed facade, token, XState, native-field, customization, motion, and
contract-change rules are authoritative in `DESIGN_SYSTEM.md`. Before changing a
facade contract, inventory its consumers and tests; record the reviewed change
in focused evidence or the active implementation plan.
