-- Run only after the Edge Function and configured Vault secrets are verified.
-- The four Eastern hours alternate with daylight saving time.
-- Suppress nonmatching UTC hours by checking Eastern time before queuing a call.
select cron.schedule(
  'our-finances-bill-alerts',
  '*/5 13,14,16,17,19,20,22,23 * * *',
  $cron$
    select net.http_post(
      url := 'https://ovyeweizeqcxsstkuhav.supabase.co/functions/v1/bill-alerts',
      headers := jsonb_build_object('Content-Type','application/json','Authorization','Bearer ' || s.decrypted_secret),
      body := '{"action":"dispatch"}'::jsonb,
      timeout_milliseconds := 15000
    )
    from vault.decrypted_secrets s
    where s.name = 'finance_alert_dispatch'
      and extract(hour from now() at time zone 'America/New_York') in (9,12,15,18);
  $cron$
);
