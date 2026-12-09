create table if not exists public.khateer_assistants (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (length(trim(name)) between 1 and 80),
  description text not null default '',
  duties text not null default '',
  skills jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now()
);

create table if not exists public.khateer_sessions (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  title text not null check (length(trim(title)) between 1 and 160),
  context text not null default '',
  assistant_id text not null,
  source_language text not null default 'zh-CN',
  target_language text not null default 'ar-SA',
  focus jsonb not null default '[]'::jsonb,
  summary text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.khateer_segments (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.khateer_sessions(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  source_text text not null,
  translation text not null default '',
  explanation text not null default '',
  created_at timestamptz not null default now()
);

create table if not exists public.khateer_messages (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.khateer_sessions(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  role text not null check (role in ('user', 'assistant')),
  content text not null,
  created_at timestamptz not null default now()
);

create index if not exists khateer_assistants_owner_idx on public.khateer_assistants(owner_id, created_at);
create index if not exists khateer_sessions_owner_idx on public.khateer_sessions(owner_id, updated_at desc);
create index if not exists khateer_segments_session_idx on public.khateer_segments(session_id, created_at);
create index if not exists khateer_messages_session_idx on public.khateer_messages(session_id, created_at);

alter table public.khateer_assistants enable row level security;
alter table public.khateer_sessions enable row level security;
alter table public.khateer_segments enable row level security;
alter table public.khateer_messages enable row level security;

drop policy if exists "owner manages assistants" on public.khateer_assistants;
create policy "owner manages assistants" on public.khateer_assistants for all to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
drop policy if exists "owner manages sessions" on public.khateer_sessions;
create policy "owner manages sessions" on public.khateer_sessions for all to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
drop policy if exists "owner manages segments" on public.khateer_segments;
create policy "owner manages segments" on public.khateer_segments for all to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
drop policy if exists "owner manages messages" on public.khateer_messages;
create policy "owner manages messages" on public.khateer_messages for all to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));

grant select, insert, update, delete on public.khateer_assistants to authenticated;
grant select, insert, update, delete on public.khateer_sessions to authenticated;
grant select, insert, update, delete on public.khateer_segments to authenticated;
grant select, insert, update, delete on public.khateer_messages to authenticated;

notify pgrst, 'reload schema';
