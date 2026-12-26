# Migrations

## Saved weekly patterns (2026-12)

`20261226090000_weekly_patterns.sql` adds `public.weekly_patterns`, a person's
own saved arrivals and staffing grids. Additive and private to the owner
(RLS on, no access for anon). Apply it before deploying the Flow build that
reads it; an older database simply shows only the ready-made patterns and
reports that saved patterns could not be loaded. Replayed against a scratch
Postgres 16 with stubbed `auth`, it enforced: owner-only read, write, update and
delete, no anon access, no spoofed owner, one name per person and kind, and
bounded `periods`. The Supabase advisors have not been run against it.

## Profiles closed to own row (2026-12)

Two steps, in order, because Flow, Lens and Loop share this project:

1. `20261217090000_profile_cards.sql` adds `get_profile_cards(ids)` and
   `find_profile_id_by_email(email)`. Additive and safe to apply at any time.
2. Deploy Flow and Lens builds that read other people through those functions
   (Flow `fetchProfiles`, Lens `getProfileCards` / `searchProfilesByEmail`).
   Loop only ever reads its own row.
3. `20261217090100_profiles_own_row.sql` replaces the read-all policy with
   own row or platform admin. Older app builds still open in a browser lose
   other people's names until they reload; nothing else breaks.

## Published models

Apply `20261021100000_published_models.sql` followed by
`20261028180000_published_release_snapshots.sql` through the normal deployment
process. The first creates owner-scoped settings and public reads; the second
adds atomic publication and immutable public payloads. Do not deploy the public
UI with only the first migration.

The second migration aborts if an existing published row does not pin a version
belonging to its own model. Review and correct those rows before retrying. Valid
legacy public payloads are frozen at migration time after removing external
data-source configuration.

Before release, verify with separate owner, collaborator and anonymous sessions:
only the owner can publish; direct anonymous table access is denied; public RPCs
return no draft/withdrawn payload; saved draft changes leave the current release
unchanged; republishing updates it; deleted versions/timetables cannot change an
already released payload. Static migration tests do not replace these checks.

## Fresh local database

`supabase db reset` now replays the whole chain from zero (required by the
Sprint 100 local integration job, `.github/workflows/db-integration.yml`):

- `20260504000000_baseline_core_tables.sql` defines `public.profiles` before
  `public.is_admin()` (SQL functions are validated when created, so a fresh
  replay previously failed even though the live project already had the table).
- `20260504000001_schema_prerequisites.sql` creates two shared-project
  prerequisites that Flow's own migrations assume exist: the `private` schema
  (feedback notification trigger) and minimal Lens `projects` / `collaborators`
  tables (read by `get_profile_cards`). Both are guarded no-ops on the shared
  live project. Because this timestamp sorts before later live migrations, mark
  it applied there (`supabase migration repair --status applied 20260504000001`)
  rather than pushing it out of order.

## Baseline

`20260504000000_baseline_core_tables.sql` captures the dashboard-created
schema (`profiles`, `des_models`, `simulation_runs`, plus the shared trigger
helpers `set_updated_at`, `is_admin`, `handle_new_user`,
`guard_profile_privileged_columns`) that predates the migration chain. It was
generated from the live database on 2026-08-24 and is fully guarded, so it is
a no-op when replayed against an environment that already has the schema.

Because the live project predates both the baseline and the rename of
`PR-001_run_record_integrity.sql` → `20260630090000_run_record_integrity.sql`,
mark them applied there rather than re-running:

```
supabase migration repair --status applied 20260504000000
supabase migration repair --status applied 20260630090000
```

A fresh environment needs no repair — `supabase db reset` replays the chain
from the baseline.

## Out-of-band state (not captured by migrations)

- The feedback webhook trigger (`20260524053043_feedback_notify_trigger.sql`)
  reads `current_setting('app.settings.supabase_url')` and
  `('app.settings.service_role_key')`, set by hand via `ALTER DATABASE ... SET`.
  Without them the trigger silently no-ops. Prefer moving the key to Supabase
  Vault; until then set both manually in new environments.
- The `notify_new_signup` trigger on `auth.users`
  (`20261018090000_notify_new_signup_v2.sql`) reads the project URL from the
  Vault secret `project_url`. Set it once per project, or the trigger does
  nothing:
  `select vault.create_secret('https://<project-ref>.supabase.co', 'project_url');`
  No shared secret is needed: the edge function checks the user itself.
- `20261226100000_guard_des_models_owner_columns.sql` stops editor
  collaborators changing a model's `owner_id`, `visibility` or `access`
  (the trigger restores the old values). It sorts after
  `20261226090000_weekly_patterns.sql` (PR #661); the two are independent.
