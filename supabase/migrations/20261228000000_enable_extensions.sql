-- BloxRadar Wave 0: enable required Postgres extensions.
-- Idempotent: safe to run multiple times.
create schema if not exists extensions;
create extension if not exists pg_trgm with schema extensions;
