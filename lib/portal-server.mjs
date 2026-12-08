import { randomUUID } from 'node:crypto';

const COOKIE_ACCESS = 'bfb_portal_access';
const COOKIE_REFRESH = 'bfb_portal_refresh';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export class PortalError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
export function configuration(env = process.env) {
  const url = env.SUPABASE_URL || 'https://murkhefdctuntiriyaak.supabase.co';
  const key = env.SUPABASE_PUBLISHABLE_KEY;
  if (!key || !url.startsWith('https://') || key.startsWith('sb_secret_')) {
    throw new PortalError(503, 'Portal setup is not complete. Please contact Boney.');
  }
  // Legacy service-role JWTs must never be used by the user-scoped API.
  if (!key.startsWith('sb_publishable_')) {
    try { if (JSON.parse(Buffer.from(key.split('.')[1], 'base64url')).role !== 'anon') throw Error(); }
    catch { throw new PortalError(503, 'The portal requires a Supabase publishable or anon key.'); }
  }
  return { url: url.replace(/\/$/, ''), key };
}
export function checkOrigin(req) {
  if (!['POST'].includes(req.method)) return;
  const origin = req.headers.origin;
  if (!origin) throw new PortalError(403, 'A same-site request is required.');
  let parsed;
  try { parsed = new URL(origin); } catch { throw new PortalError(403, 'Invalid request origin.'); }
  if (parsed.host !== req.headers.host || !['http:', 'https:'].includes(parsed.protocol)) {
    throw new PortalError(403, 'Cross-site requests are not allowed.');
  }
  if (!String(req.headers['content-type'] || '').startsWith('application/json')) {
    throw new PortalError(415, 'JSON requests are required.');
  }
}
function cookies(req) {
  const result = {};
  for (const chunk of String(req.headers.cookie || '').split(';')) {
    const at = chunk.indexOf('=');
    if (at > 0) { try { result[chunk.slice(0, at).trim()] = decodeURIComponent(chunk.slice(at + 1)); } catch {} }
  }
  return result;
}
function setCookies(req, res, session) {
  const secure = process.env.VERCEL || req.headers['x-forwarded-proto'] === 'https';
  const suffix = `; HttpOnly; SameSite=Strict; Path=/api/consulting-portal${secure ? '; Secure' : ''}`;
  const maxAge = session ? 60 * 60 * 24 * 7 : 0;
  res.setHeader('Set-Cookie', [
    `${COOKIE_ACCESS}=${encodeURIComponent(session?.access_token || '')}; Max-Age=${maxAge}${suffix}`,
    `${COOKIE_REFRESH}=${encodeURIComponent(session?.refresh_token || '')}; Max-Age=${maxAge}${suffix}`,
  ]);
}
export function validId(value) { if (!UUID.test(value || '')) throw new PortalError(400, 'Invalid record ID.'); return value; }
export function validMonth(value) {
  if (!/^\d{4}-(0[1-9]|1[0-2])-01$/.test(value || '')) throw new PortalError(400, 'Select a valid reporting month.');
  return value;
}
export function validateDraft(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new PortalError(400, 'Invalid dashboard data.');
  if (!data.client || !data.engagement || !data.month) throw new PortalError(400, 'Dashboard details are missing.');
  validId(data.client.id); validId(data.engagement.id); validId(data.month.id); validMonth(data.month.reporting_month);
  if (!String(data.client.brand_name || '').trim()) throw new PortalError(400, 'Enter a brand or client name.');
  for (const k of ['ongoing_tasks', 'additional_tasks', 'calendar_entries']) {
    if (!Array.isArray(data[k]) || data[k].length > 300) throw new PortalError(400, 'Too many or invalid activities.');
  }
  if (data.advisory !== undefined) {
    const a=data.advisory;
    if(!a||typeof a!=='object'||Array.isArray(a))throw new PortalError(400,'Invalid monthly consultation sections.');
    for(const [key,limit,fields] of [['focus',10,['title','why']],['recommendations',30,['title','observation','recommendation','benefit']],['attention',50,['title','details','owner','due_date','status']]]){
      if(!Array.isArray(a[key])||a[key].length>limit)throw new PortalError(400,'Too many or invalid '+key+' entries.');
      for(const entry of a[key]){
        if(!entry||typeof entry!=='object'||Array.isArray(entry)||typeof entry.title!=='string'||!entry.title.trim())throw new PortalError(400,'Give each consultation entry a title.');
        for(const field of fields){const value=entry[field];if(value!==undefined&&(typeof value!=='string'||value.length>(field==='title'?200:field==='owner'?500:5000)))throw new PortalError(400,'Invalid or overlong consultation text.');}
        if(key==='attention'){
          if(entry.status&&!['Awaiting input','In discussion','Resolved'].includes(entry.status))throw new PortalError(400,'Select a valid request status.');
          if(entry.due_date&&(!/^\d{4}-\d{2}-\d{2}$/.test(entry.due_date)||!Number.isFinite(Date.parse(entry.due_date))||new Date(entry.due_date).toISOString().slice(0,10)!==entry.due_date))throw new PortalError(400,'Enter a valid response date.');
        }
      }
    }
  }
  for (const [k, limit] of [['dedicated_days_per_month', 31], ['working_hours_per_month', 744]]) {
    const v = data.engagement[k];
    if (v !== null && v !== '' && v !== undefined && (!Number.isFinite(Number(v)) || Number(v) < 0 || Number(v) > limit)) {
      throw new PortalError(400, 'Enter valid monthly days and working hours.');
    }
  }
  return data;
}
export function makeHandler({ fetcher = fetch, env = process.env } = {}) {
  return async function handler(req, res) {
    res.setHeader('Cache-Control', 'private, no-store, max-age=0');
    res.setHeader('Vercel-CDN-Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    let config;
    try {
      if (!['GET','POST'].includes(req.method)) { res.setHeader('Allow','GET, POST'); throw new PortalError(405,'Method not allowed.'); }
      checkOrigin(req);
      config = configuration(env);
      const url = new URL(req.url, `https://${req.headers.host}`);
      const action = url.searchParams.get('action') || 'session';
      const writes = new Set(['login','logout','save','publish','unpublish','grant-access','revoke-access','create-company','add-brand','grant-company-access','revoke-company-access']);
      if (writes.has(action) && req.method !== 'POST') throw new PortalError(405,'Use POST for this action.');
      let body = req.body || {};
      if (typeof body === 'string') { try { body = JSON.parse(body); } catch { throw new PortalError(400,'Invalid JSON.'); } }
      if (JSON.stringify(body).length > 300_000) throw new PortalError(413,'This dashboard is too large.');
      const request = async (path, { method='GET', token, data, prefer }={}) => {
        let response;
        try {
          response = await fetcher(config.url + path, { method, signal:AbortSignal.timeout(20_000),
            headers:{apikey:config.key,...(token?{Authorization:`Bearer ${token}`} : {}),
              ...(data!==undefined?{'Content-Type':'application/json'}:{}),...(prefer?{Prefer:prefer}:{})},
            ...(data!==undefined?{body:JSON.stringify(data)}:{}) });
        } catch { throw new PortalError(503,'The portal could not reach the database. Please try again.'); }
        const raw = await response.text();
        let payload; try { payload = raw ? JSON.parse(raw) : null; } catch { throw new PortalError(502,'Unexpected database response.'); }
        if (!response.ok) {
          if (response.status===429) throw new PortalError(429,'Too many requests. Please wait and try again.');
          if (payload?.code==='40001') throw new PortalError(409,'This dashboard was changed elsewhere. Reload it before saving.');
          if (payload?.code==='P0001' || payload?.code==='23514') throw new PortalError(400,payload.message || 'Please check the entered dates and details.');
          throw new PortalError(path.startsWith('/auth/') && [400,401].includes(response.status)?401:response.status===401?401:response.status===403?403:502,
            path.startsWith('/auth/') ? 'Unable to sign in. Check your email and password.' : 'The database could not complete this action.');
        }
        return payload;
      };
      if (action==='login') {
        if (typeof body.email!=='string' || typeof body.password!=='string' || body.email.length>254 || body.password.length>1024) throw new PortalError(400,'Enter your email and password.');
        const session=await request('/auth/v1/token?grant_type=password',{method:'POST',data:{email:body.email.trim(),password:body.password}});
        setCookies(req,res,session); return res.status(200).json({ok:true});
      }
      const stored=cookies(req); let token=stored[COOKIE_ACCESS]; let user;
      if (token) { try { user=await request('/auth/v1/user',{token}); } catch(e) { if(e.status!==401) throw e; } }
      if (!user && stored[COOKIE_REFRESH]) {
        try {
          const session=await request('/auth/v1/token?grant_type=refresh_token',{method:'POST',data:{refresh_token:stored[COOKIE_REFRESH]}});
          token=session.access_token; user=session.user; setCookies(req,res,session);
        } catch(e) { if(e.status!==401 && e.status!==400) throw e; }
      }
      if (action==='logout') {
        setCookies(req,res,null);
        if(token) { try { await request('/auth/v1/logout?scope=local',{method:'POST',token}); } catch {} }
        return res.status(200).json({ok:true});
      }
      if (!user) { setCookies(req,res,null); throw new PortalError(401,'Please sign in to your portal.'); }
      const rpc=(name,data={})=>request('/rest/v1/rpc/'+name,{method:'POST',token,data});
      const isAdmin=await rpc('portal_is_admin');
      if(action==='session') return res.status(200).json({email:user.email,role:isAdmin?'admin':'client'});
      const adminActions=new Set(['save','publish','unpublish','grant-access','revoke-access','create-company','add-brand','grant-company-access','revoke-company-access']);
      if(adminActions.has(action)&&!isAdmin) throw new PortalError(403,'Administrator access is required.');
      if(action==='list') {
        if(isAdmin) {
          const [clients,engagements,companies]=await Promise.all([
            request('/rest/v1/portal_clients?select=*&archived=eq.false&order=brand_name',{token}),
            request('/rest/v1/portal_engagements?select=id,client_id,start_date,end_date&order=created_at.desc',{token}),
            request('/rest/v1/portal_companies?select=id,name&order=name',{token})
          ]);
          return res.status(200).json({clients,engagements,companies});
        }
        const publications=await request('/rest/v1/portal_publications?select=month_id,client_id,reporting_month,published_at,payload&order=reporting_month.desc',{token});
        const brands=await rpc('portal_accessible_brands');
        return res.status(200).json({publications,brands});
      }
      if(action==='load') {
        if(isAdmin) return res.status(200).json(await rpc('portal_load_dashboard',{target_engagement:validId(url.searchParams.get('engagement')),target_date:validMonth(url.searchParams.get('month'))}));
        const rows=await request('/rest/v1/portal_publications?month_id=eq.'+validId(url.searchParams.get('id'))+'&select=*',{token});
        if(!rows.length) throw new PortalError(404,'No published dashboard is available for this month.');
        return res.status(200).json(rows[0]);
      }
      if(action==='save') return res.status(200).json(await rpc('portal_save_dashboard',{dashboard:validateDraft(body)}));
      if(action==='create-company') {
        if(typeof body.company_name!=='string'||!body.company_name.trim()||body.company_name.length>200
          ||!Array.isArray(body.brand_names)||body.brand_names.length<1||body.brand_names.length>25
          ||body.brand_names.some(name=>typeof name!=='string'||!name.trim()||name.length>200)) throw new PortalError(400,'Enter the company name and 1–25 brand names.');
        const names=body.brand_names.map(name=>name.trim());
        if(new Set(names.map(name=>name.toLowerCase())).size!==names.length)throw new PortalError(400,'Brand names must be different.');
        return res.status(200).json({company_id:await rpc('portal_create_company',{company_name:body.company_name.trim(),brand_names:names})});
      }
      if(action==='add-brand') {
        if(typeof body.brand_name!=='string'||!body.brand_name.trim()||body.brand_name.length>200)throw new PortalError(400,'Enter the brand name.');
        return res.status(200).json({client_id:await rpc('portal_add_brand',{target_company:validId(body.company_id),brand_name:body.brand_name.trim()})});
      }
      if(action==='grant-company-access'||action==='revoke-company-access') {
        if(typeof body.email!=='string'||!body.email.includes('@')||body.email.length>254)throw new PortalError(400,'Enter the existing account email.');
        await rpc(action==='grant-company-access'?'portal_grant_company_access':'portal_revoke_company_access',{target_company:validId(body.company_id),target_email:body.email.trim()});
        return res.status(200).json({ok:true});
      }
      if(action==='publish') { await rpc('portal_publish_month',{target_month:validId(body.month_id)}); return res.status(200).json({ok:true}); }
      if(action==='unpublish') {
        await request('/rest/v1/portal_publications?month_id=eq.'+validId(body.month_id),{method:'DELETE',token});
        return res.status(200).json({ok:true});
      }
      if(action==='grant-access') {
        if(typeof body.email!=='string'||!body.email.includes('@')||body.email.length>254) throw new PortalError(400,'Enter the existing client account email.');
        await rpc('portal_grant_client_access',{target_client:validId(body.client_id),target_email:body.email.trim()});
        return res.status(200).json({ok:true});
      }
      if(action==='revoke-access') {
        await rpc('portal_revoke_client_access',{target_client:validId(body.client_id),target_email:String(body.email||'').trim()});
        return res.status(200).json({ok:true});
      }
      throw new PortalError(404,'Unknown portal action.');
    } catch(error) {
      if(!error.status) console.error('Portal request failed', {requestId:randomUUID(),type:error.name});
      return res.status(error.status||500).json({error:error.status?error.message:'Something went wrong. Please try again.'});
    }
  };
}
