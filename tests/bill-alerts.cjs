const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {runInNewContext} = require('node:vm');
const path = require('node:path');
const file = name => readFileSync(path.join(__dirname,'..',name),'utf8');

test('only alert install changes Home Screen app behavior', () => {
  const setup = JSON.parse(file('alerts.webmanifest'));
  assert.equal(setup.display,'standalone');
  assert.equal(setup.start_url,'./?alerts=1');
  assert.match(file('index.html'),/name="apple-mobile-web-app-capable" content="no"/);
});

test('lock-screen payload is generic and opens Monthly Bills', async () => {
  const handlers = {};
  const sent = [];
  const visits = [];
  const self = {addEventListener:(name,cb)=>handlers[name]=cb,
    registration:{scope:'https://example.com/Our-Finances/',showNotification:(...args)=>sent.push(args)},
    clients:{openWindow:url=>visits.push(url)}};
  runInNewContext(file('alerts-sw.js'),{self,URL});
  handlers.push({data:{json:()=>({test:false,bill:'private data'})},waitUntil:()=>{}});
  assert.equal(sent.length,1);
  assert.match(sent[0][1].body,/unpaid bills/);
  assert.doesNotMatch(JSON.stringify(sent),/private data/);
  let closed = false;
  handlers.notificationclick({notification:{close:()=>closed=true},waitUntil:()=>{}});
  assert.equal(closed,true);
  assert.equal(visits[0],'https://example.com/Our-Finances/?alerts=1#bills');
});

test('due-date rules, paid suppression and permissions in Postgres', async () => {
  const {PGlite} = require('@electric-sql/pglite');
  const pg = new PGlite();
  try {
    await pg.exec(`
      create role anon;
      create role authenticated;
      create role service_role bypassrls;
      create schema auth;
      create schema vault;
      create table auth.users(id uuid primary key);
      create table vault.decrypted_secrets(name text, decrypted_secret text);
      insert into vault.decrypted_secrets values ('unrelated_secret','secret'),('finance_alert_dispatch','test');
      create table public.finance_households (id uuid primary key);
      insert into public.finance_households values ('00000000-0000-0000-0001-000000000001');
      create table public.finance_household_members(household_id uuid,user_id uuid);
      create table public.finance_items (id int primary key, household_id uuid,type text,payment numeric,due int,payment_history jsonb);
      grant select on public.finance_household_members,public.finance_items to service_role;
      insert into auth.users values ('00000000-0000-0000-0000-000000000001'),('00000000-0000-0000-0000-000000000002');
      insert into public.finance_household_members values ('00000000-0000-0000-0001-000000000001','00000000-0000-0000-0000-000000000001');
    `);
    await pg.exec(file('database/bill-alerts.sql'));
    await pg.exec(file('database/bill-alert-slots.sql'));
    await pg.exec(file('database/payday-bill-alerts.sql'));
    await pg.exec(`
      insert into public.finance_alert_devices(endpoint,user_id,household_id,p256dh,auth)
      select endpoint,id,'00000000-0000-0000-0001-000000000001'::uuid,repeat('A',87),repeat('A',22)
      from auth.users cross join (values ('ipad'), ('iphone')) as v(endpoint)
      where id='00000000-0000-0000-0000-000000000001'
      union all select 'revoked',id,'00000000-0000-0000-0001-000000000001'::uuid,repeat('A',87),repeat('A',22)
      from auth.users where id='00000000-0000-0000-0000-000000000002';
      insert into public.finance_items values (1,'00000000-0000-0000-0001-000000000001','bill',10,31,'[]');
      set role service_role;
    `);
    const q = async (date,hour=9) => (await pg.query('select endpoint from public.finance_alert_targets($1::date,$2::smallint)',[date,hour])).rows.map(x=>x.endpoint);
    assert.deepEqual(await q('2027-02-26'),[]);
    assert.deepEqual(await q('2027-02-27'),['ipad','iphone']);
    assert.deepEqual(await q('2027-02-28'),['ipad','iphone']);
    assert.deepEqual(await q('2028-02-28'),['ipad','iphone']);
    assert.deepEqual(await q('2028-02-29'),['ipad','iphone']);
    await pg.exec("insert into public.finance_alert_deliveries (endpoint,local_day,local_hour) values ('ipad','2027-02-28',9);");
    assert.deepEqual(await q('2027-02-28'),['iphone']);
    assert.deepEqual(await q('2027-02-28',12),['ipad','iphone']);
    assert.deepEqual((await pg.query("select endpoint from public.finance_alert_targets('2027-02-28',9::smallint,'ipad',true)")).rows,[{endpoint:'ipad'}]);
    await pg.exec(`reset role; update finance_items set due=1,payment_history='[{"month":"2027-02"}]'; set role service_role`);
    assert.deepEqual(await q('2027-02-28'),['iphone']);
    await pg.exec(`reset role; update finance_items set payment_history='[{"month":"2027-03"}]'; set role service_role`);
    assert.deepEqual(await q('2027-02-28',12),[]);
    assert.deepEqual((await pg.query('select name from public.finance_alert_settings()')).rows,[{name:'finance_alert_dispatch'}]);
    await pg.exec(`
      reset role;
      insert into finance_alert_payday_plans values ('00000000-0000-0000-0001-000000000001','2028-01-07',true);
      update finance_items set due=30,payment_history='[]';
      set role service_role;
    `);
    assert.deepEqual(await q('2028-01-21'),['ipad','iphone']);
    assert.deepEqual(await q('2028-01-21',18),['ipad','iphone']);
    assert.deepEqual(await q('2028-01-29'),[]); // old lead day no longer applies
    assert.deepEqual(await q('2028-01-30'),[]); // not a payday
    await pg.exec("reset role; update finance_items set due=31; set role service_role;");
    assert.deepEqual(await q('2028-01-21'),[]); // next payday itself is excluded
    assert.deepEqual(await q('2028-01-31'),['ipad','iphone']); // last day
    await pg.exec(`reset role; update finance_items set payment_history='[{"month":"2028-01"}]'; set role service_role;`);
    assert.deepEqual(await q('2028-01-31',15),[]); // Paid skips a later reminder
    await pg.exec('reset role; set role authenticated;');
    await assert.rejects(pg.query('select * from public.finance_alert_payday_plans'),/permission denied/);
    await assert.rejects(pg.query('select * from public.finance_alert_devices'),/permission denied/);
    await assert.rejects(pg.query("select * from public.finance_alert_targets('2027-02-28')"),/permission denied/);
    await assert.rejects(pg.query('select * from public.finance_alert_settings()'),/permission denied/);
  } finally { await pg.close(); }
});
