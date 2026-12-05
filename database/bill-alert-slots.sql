begin;
alter table public.finance_alert_deliveries
  add column if not exists local_hour smallint not null default 9 check (local_hour in (9,12,15,18));
alter table public.finance_alert_deliveries drop constraint finance_alert_deliveries_pkey,
  add constraint finance_alert_deliveries_pkey primary key(endpoint,local_day,local_hour);
create or replace function public.finance_alert_targets(p_day date, p_slot smallint, p_endpoint text default null, p_recheck boolean default false)
returns table (endpoint text, p256dh text, auth text)
language sql stable security invoker set search_path = '' as $$
  select d.endpoint, d.p256dh, d.auth
  from public.finance_alert_devices d
  where (p_endpoint is null or d.endpoint = p_endpoint)
    and exists (select 1 from public.finance_household_members m
                where m.household_id = d.household_id and m.user_id = d.user_id)
    and (p_recheck or not exists (select 1 from public.finance_alert_deliveries l
                    where l.endpoint = d.endpoint and l.local_day = p_day and l.local_hour = p_slot))
    and exists (
      select 1
      from public.finance_items i
      cross join (values (p_day), (p_day + 1)) as dates(due_date)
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
revoke all on function public.finance_alert_targets(date,smallint,text,boolean) from public, anon, authenticated;
grant execute on function public.finance_alert_targets(date,smallint,text,boolean) to service_role;
commit;
