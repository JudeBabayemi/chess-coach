-- Online backup for Chess Coach. Paste into Supabase > SQL Editor and run once. Safe to run again.
create table if not exists public.backups (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name text not null check (name ~ '^(progress|games-[a-z0-9-]{1,20})$'),
  body text not null check (length(body) < 20000000),
  rev bigint not null default 1,
  updated_at timestamptz not null default now(),
  primary key (user_id, name)
);
-- Earlier versions of your plan and practice, about one a day, newest ten.
create table if not exists public.backup_history (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  body text not null,
  saved_at timestamptz not null
);
create index if not exists backup_history_user on public.backup_history (user_id, saved_at desc);

create or replace function public.backup_changed() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if old.name = 'progress' and not exists (
    select 1 from public.backup_history h where h.user_id = old.user_id and h.saved_at > now() - interval '20 hours'
  ) then
    insert into public.backup_history (user_id, body, saved_at) values (old.user_id, old.body, now());
    delete from public.backup_history h where h.user_id = old.user_id and h.id not in (
      select k.id from public.backup_history k where k.user_id = old.user_id order by k.saved_at desc limit 10);
  end if;
  new.user_id := old.user_id; new.name := old.name; new.rev := old.rev + 1; new.updated_at := now();
  return new;
end $$;
revoke all on function public.backup_changed() from public;
drop trigger if exists backup_changed on public.backups;
create trigger backup_changed before update on public.backups for each row execute function public.backup_changed();

-- Only someone signed in can read or write, and only their own rows. Nobody can delete from the app.
alter table public.backups enable row level security;
alter table public.backup_history enable row level security;
revoke all on public.backups, public.backup_history from anon, authenticated;
grant select, insert, update on public.backups to authenticated;
grant select on public.backup_history to authenticated;
drop policy if exists "read own" on public.backups;
drop policy if exists "add own" on public.backups;
drop policy if exists "change own" on public.backups;
drop policy if exists "read own" on public.backup_history;
create policy "read own" on public.backups for select to authenticated using ((select auth.uid()) = user_id);
create policy "add own" on public.backups for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "change own" on public.backups for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "read own" on public.backup_history for select to authenticated using ((select auth.uid()) = user_id);
