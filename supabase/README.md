# Supabase

- Migrations live in `migrations/` and are named `YYYYMMDDHHMMSS_<description>.sql`.
- Every migration must be idempotent (`create ... if not exists`, `create or replace`, guarded `do $$` blocks).
- Apply migrations with `supabase db push` (remote) after review.
- Never edit a migration once it has been applied; add a new timestamped file instead.
