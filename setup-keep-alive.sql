-- Run once in Supabase > SQL Editor, in each project:
-- winery-survivors-cellar, and Director's Lounge Punter's Club.
-- It adds a one-row table that anyone may read, so the GitHub check-in can make
-- a real, successful read that Supabase counts as activity. It holds no club data
-- and changes nothing else.
create table if not exists public.keep_alive (id int primary key, note text);
insert into public.keep_alive values (1, 'ping') on conflict (id) do nothing;
alter table public.keep_alive enable row level security;
drop policy if exists "anyone can read keep_alive" on public.keep_alive;
create policy "anyone can read keep_alive" on public.keep_alive
  for select to anon, authenticated using (true);
grant select on public.keep_alive to anon, authenticated;
