begin;
create table if not exists public.admin_import_drafts (
  id text primary key,
  type text not null check (type in ('articles', 'stories', 'quizzes')),
  title text not null,
  body text not null,
  updated_at timestamptz not null default now()
);
alter table public.admin_import_drafts enable row level security;
alter table public.admin_import_drafts add column if not exists archived_at timestamptz;
revoke all on table public.admin_import_drafts from public, anon, authenticated;
grant select, insert, update on table public.admin_import_drafts to service_role;
commit;
