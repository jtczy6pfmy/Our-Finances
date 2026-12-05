import {createClient} from 'npm:@supabase/supabase-js@2.95.3';
import webpush from 'npm:web-push@3.6.7';
import {timingSafeEqual} from 'node:crypto';

const origin = 'https://jtczy6pfmy.github.io';
const cors = {'Access-Control-Allow-Origin':origin,
  'Access-Control-Allow-Headers':'authorization, apikey, x-client-info, content-type',
  'Access-Control-Allow-Methods':'POST, OPTIONS', 'Cache-Control':'no-store'};
const ok = (extra: object = {}) => reply(200,{ok:true,...extra});
function reply(status: number, data: object) {
  return Response.json(data,{status,headers:cors});
}
function fail(status: number) { return reply(status,{ok:false}); }
function check(error: unknown) { if (error) throw new Error('Database operation failed'); }
function safeEndpoint(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 2048) return false;
  try {
    const u = new URL(value);
    return u.protocol === 'https:' && u.hostname.endsWith('.push.apple.com') &&
      !u.username && !u.password && !u.port && !u.hash && u.href === value;
  } catch { return false; }
}
function sameSecret(a: string, b: string) {
  const enc = new TextEncoder();
  const first = enc.encode(a), second = enc.encode(b);
  return first.length === second.length && timingSafeEqual(first,second);
}
function eastern(date: Date) {
  const parts = new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',
    year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',hourCycle:'h23'})
    .formatToParts(date);
  const get = (type: string) => parts.find(p=>p.type===type)?.value;
  return {day:[get('year'),get('month'),get('day')].join('-'),hour:get('hour')};
}

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response(null,{status:204,headers:cors});
  if (req.method !== 'POST') return fail(405);
  if (req.headers.get('Origin') && req.headers.get('Origin') !== origin) return fail(403);
  if (!req.headers.get('Authorization')?.startsWith('Bearer ')) return fail(401);
  try {
    const raw = await req.text();
    if (raw.length > 5000) return fail(413);
    let input;
    try { input = JSON.parse(raw); } catch { return fail(400); }
    if (!input || typeof input !== 'object') return fail(400);
    const token = req.headers.get('Authorization')!.slice(7);
    const admin = createClient(Deno.env.get('SUPABASE_URL')!,Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
      {auth:{persistSession:false,autoRefreshToken:false}});
    let member;
    let userId;
    if (input.action !== 'dispatch') {
      const {data:{user},error} = await admin.auth.getUser(token);
      if (error || !user) return fail(401);
      userId = user.id;
      const m = await admin.from('finance_household_members').select('household_id')
        .eq('user_id',userId).limit(1).maybeSingle();
      check(m.error);
      if (!m.data) return fail(403);
      member = m.data;
    }
    const cfg = await admin.rpc('finance_alert_settings');
    check(cfg.error);
    const secrets = Object.fromEntries((cfg.data ?? []).map((s: {name:string; secret:string})=>[s.name,s.secret]));
    const secret = secrets.finance_alert_dispatch;
    if (input.action === 'dispatch' && (!secret || !sameSecret(token,secret))) return fail(401);
    const pub = secrets.finance_alert_vapid_public, priv = secrets.finance_alert_vapid_private;
    if (!pub || !priv) return fail(503);
    if (input.action === 'key') return ok({key:pub});
    if (input.action === 'register') {
      const sub = input.subscription;
      if (!member || !safeEndpoint(sub?.endpoint) ||
        !/^[A-Za-z0-9_-]{87}$/.test(sub?.keys?.p256dh ?? '') ||
        !/^[A-Za-z0-9_-]{22}$/.test(sub?.keys?.auth ?? '')) return fail(400);
      // Only the owner of an existing subscription can refresh it. A duplicate
      // token cannot take over another user's registered endpoint.
      const row = {endpoint:sub.endpoint,user_id:userId,household_id:member.household_id,
        p256dh:sub.keys.p256dh,auth:sub.keys.auth};
      const add = await admin.from('finance_alert_devices').insert(row);
      if (add.error?.code === '23505') {
        const update = await admin.from('finance_alert_devices')
          .update({household_id:row.household_id,p256dh:row.p256dh,auth:row.auth})
          .eq('endpoint',row.endpoint).eq('user_id',userId!).select('endpoint').maybeSingle();
        check(update.error);
        if (!update.data) return fail(409);
      } else check(add.error);
      return ok();
    }
    if (input.action === 'unregister' && member && safeEndpoint(input.endpoint)) {
      const result = await admin.from('finance_alert_devices').delete()
        .eq('endpoint',input.endpoint).eq('user_id',userId!).eq('household_id',member.household_id);
      check(result.error);
      return ok();
    }
    const send = async (row: {endpoint:string; p256dh:string; auth:string}, test: boolean, slot?: string) => {
      if (!safeEndpoint(row.endpoint)) return 'expired';
      try {
        await webpush.sendNotification({endpoint:row.endpoint,keys:{p256dh:row.p256dh,auth:row.auth}},
          JSON.stringify({test,slot}),{vapidDetails:{subject:'https://jtczy6pfmy.github.io/Our-Finances/',publicKey:pub,privateKey:priv},
          TTL:test?120:10800, timeout:5000});
        return 'sent';
      } catch (e) {
        const status = (e as {statusCode?:number})?.statusCode;
        return status===404 || status===410 ? 'expired' : 'failed';
      }
    };
    if (input.action === 'test' && member && safeEndpoint(input.endpoint)) {
      const now = new Date();
      const before = new Date(now.getTime()-60000).toISOString();
      const result = await admin.from('finance_alert_devices').update({last_test_at:now.toISOString()})
        .eq('endpoint',input.endpoint).eq('user_id',userId!).eq('household_id',member.household_id)
        .or('last_test_at.is.null,last_test_at.lt.'+before).select('endpoint,p256dh,auth').maybeSingle();
      check(result.error);
      if (!result.data) return fail(429);
      const state = await send(result.data,true);
      if (state === 'expired') {
        await admin.from('finance_alert_devices').delete().eq('endpoint',input.endpoint).eq('user_id',userId!);
        return fail(410);
      }
      return state === 'sent' ? ok() : fail(503);
    }
    if (input.action !== 'dispatch') return fail(400);
    const now = eastern(new Date());
    const hour=Number(now.hour);
    if (![9,12,15,18].includes(hour)) return ok({outsideWindow:true});
    const {data:targets,error} = await admin.rpc('finance_alert_targets',{p_day:now.day,p_slot:hour});
    check(error);
    for (const row of targets ?? []) {
      const claim = await admin.from('finance_alert_deliveries').insert({endpoint:row.endpoint,local_day:now.day,local_hour:hour});
      if (claim.error?.code === '23505' || claim.error?.code === '23503') continue;
      check(claim.error);
      const latest = await admin.rpc('finance_alert_targets',{p_day:now.day,p_slot:hour,p_endpoint:row.endpoint,p_recheck:true});
      if (latest.error || !latest.data?.length) {
        await admin.from('finance_alert_deliveries').delete().eq('endpoint',row.endpoint).eq('local_day',now.day).eq('local_hour',hour);
        check(latest.error);
        continue;
      }
      const state = await send(latest.data[0],false,now.day+'-'+now.hour);
      if (state === 'expired') await admin.from('finance_alert_devices').delete().eq('endpoint',row.endpoint);
      if (state === 'failed') await admin.from('finance_alert_deliveries').delete().eq('endpoint',row.endpoint).eq('local_day',now.day).eq('local_hour',hour);
    }
    await admin.from('finance_alert_deliveries').delete().lt('local_day',new Date(Date.now()-45*86400000).toISOString().slice(0,10));
    return ok();
  } catch { return fail(500); }
});
