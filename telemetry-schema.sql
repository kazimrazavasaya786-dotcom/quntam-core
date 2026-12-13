-- Anonymous round statistics for tuning the AI. Run once in Supabase: SQL Editor > New query > paste > Run.
-- The browser can only INSERT (never read) and every value is range-checked, so the table cannot be read or edited by players.
create table if not exists public.round_logs (
  id          bigint generated always as identity primary key,
  created_at  timestamptz not null default now(),
  match_id    text not null check (char_length(match_id) between 8 and 64),
  round       int  not null check (round between 1 and 99),
  mult        numeric not null check (mult between 0.1 and 3),
  n_players   int  not null check (n_players between 2 and 5),
  n_picks     int  not null check (n_picks between 1 and 5),
  n_dq        int  not null check (n_dq between 0 and 5),
  human_picks int[] not null check (cardinality(human_picks) between 1 and 5),
  bot_picks   int[] not null check (cardinality(bot_picks) <= 5),
  avg         numeric not null check (avg between 0 and 100),
  target      numeric not null check (target between 0 and 300),
  winner      text not null check (winner in ('human','ai','none')),
  ai_level    text not null check (ai_level in ('easy','medium','hard')),
  rules       text[] not null default '{}' check (cardinality(rules) <= 12),
  mode        text not null check (mode in ('local','host'))
);
alter table public.round_logs enable row level security;
drop policy if exists "anyone can add a round" on public.round_logs;
create policy "anyone can add a round" on public.round_logs for insert to anon with check (true);
-- No select / update / delete policy: you read the data yourself in Table Editor > round_logs (or export it as CSV).
