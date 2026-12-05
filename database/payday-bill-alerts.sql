begin;

-- Payroll dates are configured in the database for the relevant household
-- only. Never put a real household identifier or payroll date in this file.
create table if not exists public.finance_alert_payday_plans (
  household_id uuid primary key references public.finance_households(id) on delete cascade,
  biweekly_anchor date not null,
  semi_monthly boolean not null default true
);
alter table public.finance_alert_payday_plans enable row level security;
revoke all on table public.finance_alert_payday_plans from public, anon, authenticated;
grant select on table public.finance_alert_payday_plans to service_role;

create or replace function public.finance_alert_is_payday(p_day date, p_anchor date, p_semi_monthly boolean)
returns boolean
language sql immutable security invoker set search_path = '' as $$
  select (p_day >= p_anchor and mod(p_day-p_anchor,14)=0)
    or (p_semi_monthly and (
      extract(day from p_day) = 15 or
      p_day+1 = (date_trunc('month', p_day::timestamp) + interval '1 month')::date
    ));
$$;
revoke all on function public.finance_alert_is_payday(date,date,boolean) from public, anon, authenticated;
grant execute on function public.finance_alert_is_payday(date,date,boolean) to service_role;

create or replace function public.finance_alert_targets(p_day date, p_slot smallint, p_endpoint text default null, p_recheck boolean default false)
returns table (endpoint text, p256dh text, auth text)
language sql stable security invoker set search_path = '' as $$
  select d.endpoint, d.p256dh, d.auth
  from public.finance_alert_devices d
  left join public.finance_alert_payday_plans p on p.household_id = d.household_id
  cross join lateral (
    select case when p.household_id is null then 1
      else (
        select min(offset_day)-1 from pg_catalog.generate_series(1,14) g(offset_day)
        where public.finance_alert_is_payday(p_day+offset_day,p.biweekly_anchor,p.semi_monthly)
      ) end as last_offset
  ) bill_window
  where (p_endpoint is null or d.endpoint = p_endpoint)
    and (p.household_id is null or public.finance_alert_is_payday(p_day,p.biweekly_anchor,p.semi_monthly))
    and exists (
      select 1 from public.finance_household_members m
      where m.household_id = d.household_id and m.user_id = d.user_id
    )
    and (p_recheck or not exists (
      select 1 from public.finance_alert_deliveries l
      where l.endpoint = d.endpoint and l.local_day = p_day and l.local_hour = p_slot
    ))
    and exists (
      select 1
      from public.finance_items i
      cross join lateral (
        select p_day+offset_day as due_date from pg_catalog.generate_series(0,bill_window.last_offset) g(offset_day)
      ) dates
      where i.household_id = d.household_id and i.type = 'bill' and i.payment > 0
        and i.due between 1 and 31
        and extract(day from dates.due_date) = least(
          i.due, extract(day from date_trunc('month', dates.due_date::timestamp) + interval '1 month - 1 day')
        )
        and not exists (
          select 1 from jsonb_array_elements(coalesce(i.payment_history,'[]'::jsonb)) h
          where h->>'month' = to_char(dates.due_date,'YYYY-MM')
        )
    )
  order by d.endpoint
  limit 250;
$$;
revoke all on function public.finance_alert_targets(date,smallint,text,boolean) from public, anon, authenticated;
grant execute on function public.finance_alert_targets(date,smallint,text,boolean) to service_role;

commit;
