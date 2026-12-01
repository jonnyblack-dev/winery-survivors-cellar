-- Winery Survivors Cellar: emoji reactions and replies on reviews.
-- Paste this whole file into Supabase > SQL Editor > New query, then click Run.
-- Run it after setup.sql, setup-grants.sql and setup-admin.sql.
-- Your existing bottles and reviews aren't touched. Safe to run more than once.

-- 1. Emoji reactions: each person can leave each emoji once per review.
create table if not exists public.reactions (
  wine_id    uuid not null,
  reviewer   text not null,
  reactor    text not null default public.my_name(),
  emoji      text not null check (emoji in ('🍷','👍','😂','🤔','🔥','😬')),
  created_at timestamptz not null default now(),
  primary key (wine_id, reviewer, reactor, emoji),
  -- If the review is deleted (e.g. its bottle is removed), its reactions go too.
  foreign key (wine_id, reviewer) references public.reviews(wine_id, reviewer) on delete cascade
);

-- 2. Replies: short comments under a review.
create table if not exists public.replies (
  id          uuid primary key default gen_random_uuid(),
  wine_id     uuid not null,
  reviewer    text not null,
  author      text not null default public.my_name(),
  body        text not null check (char_length(btrim(body)) between 1 and 500),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  notified_at timestamptz,
  foreign key (wine_id, reviewer) references public.reviews(wine_id, reviewer) on delete cascade
);
create index if not exists replies_review_idx on public.replies (wine_id, reviewer);

-- 3. Only the crew can see or change anything.
alter table public.reactions enable row level security;
alter table public.replies   enable row level security;

drop policy if exists reactions_read   on public.reactions;
drop policy if exists reactions_add    on public.reactions;
drop policy if exists reactions_remove on public.reactions;
create policy reactions_read on public.reactions for select to authenticated using (public.is_crew());
create policy reactions_add on public.reactions for insert to authenticated
  with check (public.is_crew() and reactor = public.my_name());
create policy reactions_remove on public.reactions for delete to authenticated
  using (reactor = public.my_name() or public.is_admin());

-- You can edit or delete your own replies; an admin can delete anyone's.
drop policy if exists replies_read   on public.replies;
drop policy if exists replies_add    on public.replies;
drop policy if exists replies_edit   on public.replies;
drop policy if exists replies_remove on public.replies;
create policy replies_read on public.replies for select to authenticated using (public.is_crew());
create policy replies_add on public.replies for insert to authenticated
  with check (public.is_crew() and author = public.my_name() and notified_at is null);
create policy replies_edit on public.replies for update to authenticated
  using (author = public.my_name()) with check (author = public.my_name());
create policy replies_remove on public.replies for delete to authenticated
  using (author = public.my_name() or public.is_admin());

-- 4. Let signed-in people use the tables (row level security above still applies).
grant select, insert, delete on public.reactions to authenticated;
grant select, insert, delete on public.replies to authenticated;
-- Editing a reply can only change its text, not who wrote it or when it was emailed.
revoke update on public.replies from authenticated;
grant update (body, updated_at) on public.replies to authenticated;

-- 5. Let the notify-review email function read replies and mark them as emailed.
grant select, update on public.replies to service_role;
grant select on public.reactions to service_role;

-- Next: redeploy the notify-review Edge Function so replies are emailed (see README).
