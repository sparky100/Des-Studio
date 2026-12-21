## Summary

<!-- What changed, and why? Keep it to a few bullets. -->

## How was this verified end to end?

<!--
Required for every PR. Tick what you actually ran and add the commands/results.
For bug fixes on user-visible journeys, name the E2E or integration regression
that failed before the fix (Sprint 100 bug-to-E2E rule, AGENTS.md §12.9).
-->

- [ ] Unit/UI tests — command(s) and result:
- [ ] Local Supabase integration (`npm run test:db`) — if persistence, RLS, RPCs, schedules or wrappers changed:
- [ ] Browser E2E (`npm run test:e2e`) — if a user-visible browser journey changed:
- [ ] Edge Function Deno tests + shared stream fixtures — if LLM proxy, results-api or streaming changed:
- [ ] Production build (`npm run build`) — if app code or build config changed:
- [ ] Manual / other verification:

**Regression coverage:** <!-- Link the test file/name that would have failed before this fix, or explain why no automated regression is appropriate. -->

## Notes for reviewers

<!-- Screenshots (optional visual snapshots are opt-in), follow-ups, or scope notes. -->
