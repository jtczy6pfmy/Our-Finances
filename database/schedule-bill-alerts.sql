-- Run only after the Edge Function and configured Vault secrets are verified.
-- 9 a.m. Eastern is 13:00 UTC in summer, 14:00 UTC in winter.
-- Suppress the other UTC hour by checking Eastern time before queuing a call.
select cron.schedule(
  'our-finances-bill-alerts',
  '*/5 13,14 * * *',
  $cron$
    select net.http_post(
      url := 'https://ovyeweizeqcxsstkuhav.supabase.co/functions/v1/bill-alerts',
      headers := jsonb_build_object('Content-Type','application/json','Authorization','Bearer ' || s.decrypted_secret),
      body := '{"action":"dispatch"}'::jsonb,
      timeout_milliseconds := 15000
    )
    from vault.decrypted_secrets s
    where s.name = 'finance_alert_dispatch'
      and extract(hour from now() at time zone 'America/New_York') = 9;
  $cron$
);
