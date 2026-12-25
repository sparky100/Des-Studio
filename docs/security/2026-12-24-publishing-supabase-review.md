# Publishing and Supabase security review (2026-12-24)

Scope: model publishing (`published_models`, `publish_model`, `get_published_model`, `list_published_models`, share links), RLS on `des_models`, `simulation_runs`, `profiles`, `feedback`, `platform_config`, and the edge functions (`llm-proxy`, `results-api`, `import-model`, `notify-feedback`, `notify-new-signup`). Read from `main` at 8ae116e. Nothing was applied to any database. No live-database advisor run was possible from this session, so the advisor items below come from reading the SQL.

## Fixed in this PR

| # | Severity | Finding | Where |
|---|---|---|---|
| 1 | High | **SSRF via redirect in URL import.** `fetch_url` checked only the first hostname, then fetched with `redirect: "follow"`. Any signed-in user (signup is open) could point at a public URL that 302s to `http://169.254.169.254/...` or another internal address. Redirects are now followed by hand, up to 5 hops, and every hop is re-validated. | `supabase/functions/llm-proxy/index.ts` `handleFetchUrl` |
| 2 | Medium | **Blocklist gaps.** `isBlockedHostname` missed IPv4-mapped IPv6 (`[::ffff:7f00:1]`), `::`, `0.0.0.0/8`, CGNAT `100.64.0.0/10` and `*.internal` (`metadata.google.internal`). Added, with tests. DNS rebinding is still not addressed (see proposals). | same, `isBlockedHostname` |
| 3 | Low | **Cover image address unchecked.** `cover_image_url` was any text, so a published page could make every visitor's browser call an arbitrary or plain-http address. The save path now requires https and 500 characters at most. | `src/db/published.js` `savePublishedSettings` |

## Open findings (not changed; need a decision or a migration)

| # | Severity | Finding | Where | Proposal |
|---|---|---|---|---|
| 4 | **High** | **An editor collaborator can take over a model.** The `des_models` update policy lets an editor update the row, and its `WITH CHECK` accepts `owner_id = auth.uid()`. An editor can therefore set `owner_id` to themselves, rewrite the `access` map (grant or remove anyone), or flip `visibility`. After that they pass every owner-only check, including `publish_model` and delete. No trigger guards these columns. | `supabase/migrations/20260827130000_editor_write_access.sql` (policy "Allow update") | Proposal A below. Needs an RLS test as an editor. |
| 5 | Medium | **Service-role key stored in a database setting.** The feedback trigger reads `app.settings.service_role_key` (set with `ALTER DATABASE ... SET`), so the key sits in plain text in database config, readable by anyone who can read `pg_db_role_setting`. | `20260524053043_feedback_notify_trigger.sql:11,32` | Move to Vault like `notify_new_signup_v2` already does; the function should check a Vault-held shared value, not the service key. |
| 6 | Medium | **`notify-feedback` has no caller check.** It relies on the platform's JWT check, which the public anon key passes. Anyone can POST a fake record and make the support mailbox receive crafted mail (HTML is escaped, so this is spam and spoofing, not injection). | `supabase/functions/notify-feedback/index.ts:118` | Require `Authorization: Bearer <service role key>` (constant-time compare). Held back because the live webhook configuration is unknown and a mismatch would silently stop notifications. |
| 7 | Medium | **Fail-open validation in `publish_model`.** `jsonb_typeof(p_baseline->'summary') <> 'object'` is NULL when `summary` is absent, so the check passes. The scenario check on `values` has the same shape (a scenario with no `values` passes). Use `IS DISTINCT FROM`. | `20261221090000_published_workbench_snapshot.sql:113,137` | Proposal B. |
| 8 | Medium | **`llm-proxy` is open to any signed-in user.** Signup is open, the rate limit is per warm isolate in memory (a soft limit), message count and size are unbounded, and the audio upload has no size cap. This allows cost abuse of the shared provider key. `fetch_url` also makes it a free page-fetch relay. | `supabase/functions/llm-proxy/index.ts` (`requestCounts`, `normalizeMessages`, multipart branch) | Persistent per-user counter in Postgres, input size caps, an audio size cap. |
| 9 | Medium | **Provider API key can live in `platform_config` as plain JSON** (`value.apiKey`, also whisper/deepgram). Only admins can read it through RLS, but it is a secret in a table. The function also logs `apiKeyLen`. | `llm-proxy/index.ts` `loadConfig` | Use function secrets only; show "key set" in the admin UI. |
| 10 | Low | **Anonymous feedback insert is unbounded and unthrottled.** `app_version`, `page_context` and `user_agent` have no length checks, and `anon` can insert freely. | `20260524053042_create_feedback_table.sql` | Add length CHECKs; consider a captcha or edge-function front door. |
| 11 | Low | **Mutable `search_path`.** `guard_published_models_writes()` and `set_published_models_updated_at()` set none, which the Supabase advisor reports (`function_search_path_mutable`). | `20261028200000_publishing_hardening.sql`, `20261021100000_published_models.sql` | Proposal B. |
| 12 | Low | **`licence` and `release_notes` are unconstrained in the database.** The UI offers a fixed list, but a direct API write can store any text, which the public page then shows. Whole-payload size is capped at 1 MB. | `20261021100000_published_models.sql` | Validate `licence` against the allowed slugs and `cover_image_url` as https in `publish_model` (Proposal B), so the rule holds without the UI. |
| 13 | Low | **`list_published_models` does not escape `%` and `_` server-side.** The client escapes (`escapeLikePattern`), a direct anon call does not. This only widens a match; it is not injection. No limit on search text length. | `20261028200000_publishing_hardening.sql` (`list_published_models`) | Escape inside the function and cap `p_search` at 100 characters. |
| 14 | Low | **Enumeration oracles by design.** `find_profile_id_by_email` confirms whether an address has an account, and `get_profile_cards(NULL)` returns every user's display name to any signed-in user. Both are signed-in only. | `20261217090000_profile_cards.sql` | Accept, or rate-limit; note it in the privacy docs. |
| 15 | Info | **`20261217090100_profiles_own_row.sql` is the step that closes the all-profiles read.** Until it is applied, any signed-in user can read every profile's email, role and plan. The ordering note in the migration is right; confirm both are applied on the live project. | migration header | Check live state. |
| 16 | Info | **Share links.** Tokens are `crypto.randomUUID()` (122 bits, fine), reads go through `get_shared_dashboard`, and the table policy is creator-only. `increment_share_view` is anon-callable, so a view count can be inflated by anyone holding a token. `results-api` still serves `?shareToken=` with the service key, which is consistent with the dashboard path. | n/a | None needed. |

Checked and found sound: `get_published_model` serves only the stored `public_payload`; the payload is built from a whitelist; `published_models` has no select policy for `anon`/`authenticated`; the guard trigger stops owners writing `public_payload`/`status='published'`; `publish_model` checks the caller owns the model and that the pinned version belongs to it; `data_sources` are blanked; `results-api` checks `run_by` on every JWT path; `import-model` verifies the user before using the service client; public markdown links are limited to `https?://`; profile privilege columns are guarded by a trigger.

## Proposals (SQL, not applied, not in `supabase/migrations`)

Each needs `get_advisors` before and after, an RLS test as a different user, and Simon's go-ahead before it is applied. Where shown, the SQL is a starting point and has not been run.

### A. Stop editors changing ownership, sharing and visibility (finding 4)

```sql
CREATE OR REPLACE FUNCTION public.guard_des_models_owner_columns()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  -- API callers only; the service role and SECURITY DEFINER functions are unaffected.
  IF current_user NOT IN ('authenticated', 'anon') THEN
    RETURN NEW;
  END IF;
  IF OLD.owner_id IS DISTINCT FROM (SELECT auth.uid())
     AND NOT COALESCE(public.is_admin((SELECT auth.uid())), false) THEN
    NEW.owner_id   := OLD.owner_id;
    NEW.access     := OLD.access;
    NEW.visibility := OLD.visibility;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.guard_des_models_owner_columns() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER trg_des_models_owner_columns
  BEFORE UPDATE ON public.des_models
  FOR EACH ROW EXECUTE FUNCTION public.guard_des_models_owner_columns();
```

Test: as an editor, `update des_models set owner_id = <me>, access = '{}' where id = ...` must leave both unchanged. Check first that the app never lets an editor change `visibility` on purpose.

### B. Tighten `publish_model` and the two guard functions (findings 7, 11, 12)

- `IF jsonb_typeof(p_baseline) IS DISTINCT FROM 'object' OR jsonb_typeof(p_baseline->'summary') IS DISTINCT FROM 'object' THEN`
- Scenario check: `jsonb_typeof(v_item->'values') IS DISTINCT FROM 'object'`.
- Add `IF pub.licence NOT IN ('all-rights-reserved','cc-by-4.0','cc-by-sa-4.0','mit','cc0-1.0') THEN RAISE EXCEPTION ...` and `IF pub.cover_image_url IS NOT NULL AND pub.cover_image_url !~ '^https://[^[:space:]]{1,490}$' THEN RAISE EXCEPTION ...`.
- `ALTER FUNCTION public.guard_published_models_writes() SET search_path = public, pg_temp;` and the same for `set_published_models_updated_at()`.

### C. Remaining SSRF residual (finding 1)

DNS rebinding is still open. Closing it needs a resolve-then-connect-by-IP step (for example `Deno.resolveDns` and a check of every answer before fetching) or running URL import behind an egress allow-list. A response body cap that streams (rather than `await upstream.text()` then truncating) would also stop a 5 MB limit being applied after the whole body is in memory.

### D. Secrets (findings 5, 9)

Move the feedback trigger's key and the provider keys into Supabase Vault or function secrets, rotate the service role key once the old setting is removed, and have the admin screen show "set / not set" only.
