# dsh-goal-verifier development

This plugin replaces DSH's native `goal-round-driver` with a three-state post-turn verifier (`complete` / `blocked` / `continue`), masks `update_goal` while preserving `create_goal` and `get_goal`, defers verification while automatic wake-up sources are active, and augments the Goal bar with a live waiting badge and hover details.

- Follow the shared build, typing, packaging, and verification contract in [plugin-development](../docs/plugin-development.md). Edit runtime code in `src/` and built-in prompts in `prompts/`. Regenerate `lib/` with `pnpm build:runtime`.
- Keep `cordis.patch.yml` disabling only `goal-round-driver` and inserting `goal-verifier`. Never disable `tool-goal` globally or strip `create_goal` / `get_goal`. Keep the explicit-request description of inherited `create_goal` in `tool-mask.ts` and respect local overrides and masks.
- Own development prompts, the picker, settings, API and storage here. Root sessions and seeded forks have independent selections. Subagents do not receive this section. See [development prompts](docs/development-prompts.md).
- Keep `tool-mask.ts` masking `update_goal` via per-agent `tools.restrict` + monotonic guard and shadowing `tool:goal` only when goal tools are visible on top-level agents.
- Keep `verifier.ts` read-only and cache-friendly: never append verifier prompts to `agent.session`, reject tool-call attempts, and fail closed (`verifier-invalid-output` block or `disarm`) rather than looping or falsely marking incomplete work `complete`.
- Keep `driver.ts` deferring on running subagents, running/stopping `ctx.jobs` owned by the session, active session-targeted `ctx.schedule` tasks, and active Plan Mode; defer `job/settled` reactions by one microtask so `tool-jobs` delivers `owner.followup` first.
- Keep `client.tsx` augmenting `[data-goal-bar]` via a session-scoped `conversation.input.dock` observer and `document.body` popover portal without duplicating upstream `ui-goal`, and detach cleanly in inline-edit mode or on dispose.
- Validate changes with `pnpm check`. Report source/automated checks separately from live model or Desktop GUI verification.
