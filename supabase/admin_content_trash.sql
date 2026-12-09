begin;
alter table public.articles add column if not exists archived_at timestamptz;
alter table public.quizzes add column if not exists archived_at timestamptz;
alter table public.stories add column if not exists archived_at timestamptz;
alter table public.admin_import_drafts add column if not exists archived_at timestamptz;
commit;
