-- Additive only. No existing rows, table definitions, or policies are changed.
begin;
create table if not exists public.finance_alert_devices (
  endpoint text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  household_id uuid not null,
  p256dh text not null,
  auth text not null,
  last_test_at timestamptz,
  check (length(endpoint) <= 2048),
  check (length(p256dh) = 87 and length(auth) = 22)
);
create table if not exists public.finance_alert_deliveries (
  endpoint text not null references public.finance_alert_devices(endpoint) on delete cascade,
  local_day date not null,
  primary key (endpoint, local_day)
);
alter table public.finance_alert_devices enable row level security;
alter table public.finance_alert_deliveries enable row level security;
revoke all on table public.finance_alert_devices, public.finance_alert_deliveries from public, anon, authenticated;
grant select, insert, update, delete on table public.finance_alert_devices, public.finance_alert_deliveries to service_role;

create or replace function public.finance_alert_settings()
returns table (name text, secret text)
language sql stable security invoker set search_path = '' as $$
  select v.name::text, v.decrypted_secret::text from vault.decrypted_secrets v
  where v.name in ('finance_alert_vapid_public','finance_alert_vapid_private','finance_alert_dispatch');
$$;
revoke all on function public.finance_alert_settings() from public, anon, authenticated;
-- Keep Vault access private: wrap the fixed allowlist with owner permissions.
-- service_role receives EXECUTE on this function only, not SELECT on Vault.
alter function public.finance_alert_settings() security definer;
grant execute on function public.finance_alert_settings() to service_role;

create or replace function public.finance_alert_targets(p_day date, p_endpoint text default null, p_recheck boolean default false)
returns table (endpoint text, p256dh text, auth text)
language sql stable security invoker set search_path = '' as $$
  select d.endpoint, d.p256dh, d.auth
  from public.finance_alert_devices d
  where (p_endpoint is null or d.endpoint = p_endpoint)
    and exists (select 1 from public.finance_household_members m
                where m.household_id = d.household_id and m.user_id = d.user_id)
    and (p_recheck or not exists (select 1 from public.finance_alert_deliveries l
                    where l.endpoint = d.endpoint and l.local_day = p_day))
    and exists (
      select 1
      from public.finance_items i
      cross join (values (p_day), (p_day + 2)) as dates(due_date)
      where i.household_id = d.household_id and i.type = 'bill' and i.payment > 0
        and i.due between 1 and 31
        and extract(day from dates.due_date) = least(
          i.due, extract(day from date_trunc('month', dates.due_date) + interval '1 month - 1 day')
        )
        and not exists (
          select 1 from jsonb_array_elements(coalesce(i.payment_history,'[]'::jsonb)) h
          where h->>'month' = to_char(dates.due_date,'YYYY-MM')
        )
    )
  order by d.endpoint
  limit 250;
$$;
revoke all on function public.finance_alert_targets(date,text,boolean) from public, anon, authenticated;
grant execute on function public.finance_alert_targets(date,text,boolean) to service_role;
commit;
