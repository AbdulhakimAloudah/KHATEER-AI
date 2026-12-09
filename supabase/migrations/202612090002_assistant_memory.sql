alter table public.khateer_sessions add column if not exists assistant_memory jsonb
  not null default '{"revision":0,"summary":"","facts":[],"batches":{}}';
alter table public.khateer_segments add column if not exists batch_number integer
  check (batch_number > 0);
alter table public.khateer_messages add column if not exists assistant_meta jsonb
  not null default '{}';

create index if not exists khateer_segments_batch_idx
  on public.khateer_segments(session_id, batch_number, created_at, id);
create unique index if not exists khateer_one_reply_per_question_idx
  on public.khateer_messages(session_id, (assistant_meta->>'reply_to'))
  where role = 'assistant' and assistant_meta ? 'reply_to';

-- Serialize assignment per session. A repeated request with the same segments
-- returns their existing number, including after a lost network response.
create or replace function public.khateer_seal_batch(p_session uuid, p_segments uuid[])
returns integer language plpgsql security invoker set search_path = '' as $$
declare
  found_rows integer;
  assigned_rows integer;
  lowest integer;
  highest integer;
  next_number integer;
begin
  if coalesce(cardinality(p_segments), 0) not between 1 and 8 then
    raise exception 'Invalid batch size';
  end if;
  perform 1 from public.khateer_sessions
    where id = p_session and owner_id = (select auth.uid()) for update;
  if not found then raise exception 'Session unavailable'; end if;
  select count(*), count(batch_number), min(batch_number), max(batch_number)
    into found_rows, assigned_rows, lowest, highest
    from public.khateer_segments
    where session_id = p_session and owner_id = (select auth.uid()) and id = any(p_segments);
  if found_rows <> cardinality(p_segments) then raise exception 'Batch segments unavailable'; end if;
  if assigned_rows = found_rows and lowest = highest then return lowest; end if;
  if assigned_rows <> 0 then raise exception 'Overlapping batch'; end if;
  select coalesce(max(batch_number), 0) + 1 into next_number
    from public.khateer_segments where session_id = p_session and owner_id = (select auth.uid());
  update public.khateer_segments set batch_number = next_number
    where session_id = p_session and owner_id = (select auth.uid()) and id = any(p_segments);
  return next_number;
end $$;
revoke all on function public.khateer_seal_batch(uuid, uuid[]) from public;
grant execute on function public.khateer_seal_batch(uuid, uuid[]) to authenticated;
notify pgrst, 'reload schema';
