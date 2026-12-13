-- Quantum Core: server wallet for Supabase
-- Run this whole file once in Supabase: SQL Editor > New query > paste > Run.
-- Players can READ their own wallet but can never write to tables directly.
-- Every coin change goes through the functions below, which check the rules on the server.

/* ---------------- Tables ---------------- */
create table if not exists public.wallets (
  user_id      uuid primary key references auth.users(id) on delete cascade,
  name         text not null default 'Node',
  coins        int  not null default 0 check (coins >= 0),
  earned       int  not null default 0,
  owned        jsonb not null default '{"plasma":[],"halo":["spin"],"burst":["sparks"],"core":["cyan"],"title":[]}',
  eq           jsonb not null default '{"halo":"spin","burst":"sparks","core":"cyan","title":""}',
  day          date not null default current_date,
  earned_today int  not null default 0,
  updated_at   timestamptz not null default now()
);

create table if not exists public.shop_items (
  cat   text not null,
  id    text not null,
  price int  not null,
  primary key (cat, id)
);

create table if not exists public.matches (
  id         text primary key,
  size       int  not null check (size between 3 and 5),
  created_at timestamptz not null default now(),
  settled    boolean not null default false,
  result     text            -- winner name, 'VOID' (refunded) or 'NONE' (no payout)
);

create table if not exists public.match_players (
  match_id text not null references public.matches(id) on delete cascade,
  user_id  uuid not null references auth.users(id) on delete cascade,
  name     text not null,
  paid     int  not null,
  report   text,              -- who this player says won ('VOID' = match cancelled)
  primary key (match_id, user_id),
  unique (match_id, name)
);

/* Shop prices: keep in sync with ITEMS in coins.js */
insert into public.shop_items (cat, id, price) values
  ('plasma','green',0),('plasma','cyan',50),('plasma','purple',120),('plasma','orange',200),('plasma','red',300),('plasma','gold',600),
  ('halo','spin',0),('halo','double',150),('halo','flame',250),
  ('burst','sparks',0),('burst','confetti',100),('burst','stars',180),('burst','lightning',300),
  ('core','cyan',0),('core','violet',150),('core','amber',150),('core','magenta',200),('core','rainbow',500),
  ('title','rookie',40),('title','rationalist',80),('title','mindreader',150),('title','overlord',400)
on conflict (cat, id) do update set price = excluded.price;

/* ---------------- Security ---------------- */
alter table public.wallets       enable row level security;
alter table public.shop_items    enable row level security;
alter table public.matches       enable row level security;
alter table public.match_players enable row level security;

drop policy if exists "read own wallet" on public.wallets;
create policy "read own wallet" on public.wallets for select using (auth.uid() = user_id);
drop policy if exists "read prices" on public.shop_items;
create policy "read prices" on public.shop_items for select using (true);
-- No insert/update/delete policies anywhere: only the functions below can change data.

/* ---------------- Functions ---------------- */

-- Your wallet (created on first call). Optionally updates your display name.
create or replace function public.my_wallet(p_name text default null)
returns public.wallets language plpgsql security definer set search_path = public as $$
declare uid uuid := auth.uid(); w wallets; n text := left(trim(coalesce(p_name, '')), 20);
begin
  if uid is null then raise exception 'Not signed in'; end if;
  insert into wallets (user_id, name) values (uid, coalesce(nullif(n, ''), 'Node'))
    on conflict (user_id) do nothing;
  if n <> '' then update wallets set name = n where user_id = uid; end if;
  select * into w from wallets where user_id = uid;
  return w;
end $$;

-- Coins from local / friends matches: max 50 per call and 100 per day (UTC) per player.
create or replace function public.earn(p_amount int)
returns public.wallets language plpgsql security definer set search_path = public as $$
declare uid uuid := auth.uid(); w wallets; today_n int; give int;
begin
  perform my_wallet(null);
  select * into w from wallets where user_id = uid for update;
  today_n := case when w.day = current_date then w.earned_today else 0 end;
  give := greatest(0, least(coalesce(p_amount, 0), 50, 100 - today_n));
  update wallets set coins = coins + give, earned = earned + give,
         day = current_date, earned_today = today_n + give, updated_at = now()
   where user_id = uid returning * into w;
  return w;
end $$;

-- Buy a shop item. The price comes from shop_items, never from the browser.
create or replace function public.buy_item(p_cat text, p_id text)
returns public.wallets language plpgsql security definer set search_path = public as $$
declare uid uuid := auth.uid(); w wallets; pr int;
begin
  perform my_wallet(null);
  select price into pr from shop_items where cat = p_cat and id = p_id;
  if pr is null then raise exception 'Unknown item'; end if;
  select * into w from wallets where user_id = uid for update;
  if coalesce(w.owned -> p_cat, '[]'::jsonb) ? p_id then return w; end if;
  if w.coins < pr then raise exception 'Not enough coins. You need % more.', pr - w.coins; end if;
  update wallets set
      coins = coins - pr,
      owned = jsonb_set(owned, array[p_cat], coalesce(owned -> p_cat, '[]'::jsonb) || to_jsonb(p_id)),
      eq    = case when p_cat = 'plasma' then eq else jsonb_set(eq, array[p_cat], to_jsonb(p_id)) end,
      updated_at = now()
   where user_id = uid returning * into w;
  return w;
end $$;

-- Equip an owned (or free) cosmetic. '' removes a title.
create or replace function public.equip_item(p_cat text, p_id text)
returns public.wallets language plpgsql security definer set search_path = public as $$
declare uid uuid := auth.uid(); w wallets;
begin
  if p_cat not in ('halo', 'burst', 'core', 'title') then raise exception 'Bad category'; end if;
  perform my_wallet(null);
  select * into w from wallets where user_id = uid for update;
  if p_id <> '' and not (coalesce(w.owned -> p_cat, '[]'::jsonb) ? p_id)
     and coalesce((select price from shop_items where cat = p_cat and id = p_id), -1) <> 0 then
    raise exception 'You do not own that item';
  end if;
  update wallets set eq = jsonb_set(eq, array[p_cat], to_jsonb(p_id)), updated_at = now()
   where user_id = uid returning * into w;
  return w;
end $$;

-- Play Online: pay the 25 entry fee for a match.
create or replace function public.join_ranked(p_match text, p_size int, p_name text)
returns public.wallets language plpgsql security definer set search_path = public as $$
declare uid uuid := auth.uid(); w wallets; m matches; cnt int; n text := left(trim(coalesce(p_name, '')), 20);
begin
  if p_size not between 3 and 5 then raise exception 'Bad match size'; end if;
  if n = '' then raise exception 'Name required'; end if;
  perform my_wallet(n);
  insert into matches (id, size) values (p_match, p_size) on conflict (id) do nothing;
  select * into m from matches where id = p_match for update;
  if m.size <> p_size then raise exception 'Match size mismatch'; end if;
  if exists (select 1 from match_players where match_id = p_match and user_id = uid) then
    select * into w from wallets where user_id = uid; return w;          -- already paid
  end if;
  if m.settled then raise exception 'Match already finished'; end if;
  if m.created_at < now() - interval '10 minutes' then raise exception 'Match is too old to join'; end if;
  select count(*) into cnt from match_players where match_id = p_match;
  if cnt >= m.size then raise exception 'Match is full'; end if;
  select * into w from wallets where user_id = uid for update;
  if w.coins < 25 then raise exception 'Not enough coins'; end if;
  update wallets set coins = coins - 25, updated_at = now() where user_id = uid returning * into w;
  insert into match_players (match_id, user_id, name, paid) values (p_match, uid, n, 25);
  return w;
end $$;

-- Play Online: say who won (null = match cancelled). Only your first report counts.
-- The match settles once more than half of its players agree:
--   a winner who paid in gets 25 x (players who paid - 1): 50 / 75 / 100 in a full 3 / 4 / 5 match;
--   'VOID' refunds everyone; any other name (nobody who paid) settles with no payout.
-- Safe to call again: it just returns your wallet plus the match status.
create or replace function public.report_result(p_match text, p_winner text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare uid uuid := auth.uid(); m matches; top text; top_n int; joined int; w wallets;
begin
  if uid is null then raise exception 'Not signed in'; end if;
  select * into m from matches where id = p_match for update;
  if not found then raise exception 'Unknown match'; end if;
  update match_players set report = coalesce(nullif(left(trim(p_winner), 20), ''), 'VOID')
   where match_id = p_match and user_id = uid and report is null;
  if not m.settled then
    select report, count(*) into top, top_n from match_players
     where match_id = p_match and report is not null
     group by report order by count(*) desc limit 1;
    if coalesce(top_n, 0) * 2 > m.size then
      select count(*) into joined from match_players where match_id = p_match;
      if top = 'VOID' then
        update wallets wl set coins = wl.coins + mp.paid, updated_at = now()
          from match_players mp where mp.match_id = p_match and mp.user_id = wl.user_id;
        update matches set settled = true, result = 'VOID' where id = p_match;
      elsif exists (select 1 from match_players where match_id = p_match and name = top) then
        update wallets set coins = coins + 25 * (joined - 1), updated_at = now()
         where user_id = (select user_id from match_players where match_id = p_match and name = top);
        update matches set settled = true, result = top where id = p_match;
      else
        update matches set settled = true, result = 'NONE' where id = p_match;
      end if;
      select * into m from matches where id = p_match;
    end if;
  end if;
  select * into w from wallets where user_id = uid;
  return to_jsonb(w) || jsonb_build_object('settled', m.settled, 'result', m.result);
end $$;

/* Only signed-in players (including anonymous sign-ins) may call the functions */
revoke execute on function public.my_wallet(text), public.earn(int), public.buy_item(text, text),
  public.equip_item(text, text), public.join_ranked(text, int, text), public.report_result(text, text)
  from public, anon;
grant execute on function public.my_wallet(text), public.earn(int), public.buy_item(text, text),
  public.equip_item(text, text), public.join_ranked(text, int, text), public.report_result(text, text)
  to authenticated;
