import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeHandler, validateDraft, configuration } from '../lib/portal-server.mjs';
const env={SUPABASE_URL:'https://example.supabase.co',SUPABASE_PUBLISHABLE_KEY:'sb_publishable_test'};
const clientId='11111111-1111-4111-8111-111111111111';
function response(status,data){return {ok:status>=200&&status<300,status,text:async()=>JSON.stringify(data)}}
async function invoke({method='GET',action='session',body,headers={},fetcher=async()=>{throw Error('Unexpected upstream call')},config=env}={}) {
  const res={statusCode:200,headers:{},setHeader(k,v){this.headers[k]=v},status(code){this.statusCode=code;return this},json(data){this.body=data;return this}};
  await makeHandler({env:config,fetcher})({method,url:'/api/consulting-portal?action='+action,body,headers:{host:'portal.example',...(method==='POST'?{origin:'https://portal.example','content-type':'application/json'}:{}),...headers}},res);return res;
}
function loggedIn(admin=false, extra=()=>response(200,[])) {
  return async(url,options)=>{
    if(url.endsWith('/auth/v1/user')) return response(200,{id:clientId,email:'owner@example.com'});
    if(url.endsWith('/rpc/portal_is_admin')) return response(200,admin);
    return extra(url,options);
  };
}
test('anonymous visitors cannot read portal records',async()=>{
  const r=await invoke();assert.equal(r.statusCode,401);assert.match(r.headers['Cache-Control'],/no-store/);
});
test('login rejects cross-origin requests before contacting Supabase',async()=>{
  const r=await invoke({method:'POST',action:'login',headers:{origin:'https://other.example'}});assert.equal(r.statusCode,403);
});
test('login rejects missing origins and non-JSON bodies',async()=>{
  assert.equal((await invoke({method:'POST',action:'login',headers:{origin:''}})).statusCode,403);
  assert.equal((await invoke({method:'POST',action:'login',headers:{'content-type':'text/plain'}})).statusCode,415);
});
test('login sets HttpOnly Secure cookies and never returns tokens to JavaScript',async()=>{
  const r=await invoke({method:'POST',action:'login',body:{email:'owner@example.com',password:'test password'},headers:{'x-forwarded-proto':'https'},fetcher:async()=>response(200,{access_token:'access-value',refresh_token:'refresh-value'})});
  assert.equal(r.statusCode,200);assert.deepEqual(r.body,{ok:true});assert.equal(r.headers['Set-Cookie'].length,2);
  for(const cookie of r.headers['Set-Cookie']){assert.match(cookie,/HttpOnly/);assert.match(cookie,/Secure/);assert.match(cookie,/SameSite=Strict/)}
});
test('invalid login credentials return 401',async()=>{
  const r=await invoke({method:'POST',action:'login',body:{email:'owner@example.com',password:'wrong'},fetcher:async()=>response(400,{error:'invalid_grant'})});assert.equal(r.statusCode,401);
});
test('expired access token is refreshed using the private refresh cookie',async()=>{
  const calls=[];
  const r=await invoke({headers:{cookie:'bfb_portal_access=old;bfb_portal_refresh=refresh'},fetcher:async(url,options)=>{
    calls.push({url,options});if(url.endsWith('/auth/v1/user'))return response(401,{});
    if(url.includes('grant_type=refresh_token'))return response(200,{access_token:'new',refresh_token:'rotated',user:{email:'owner@example.com'}});
    assert.equal(options.headers.Authorization,'Bearer new');return response(200,true);
  }});
  assert.equal(r.body.role,'admin');assert.match(r.headers['Set-Cookie'][1],/rotated/);assert.equal(calls.length,3);
});
test('invalid refresh credentials clear the session',async()=>{
  const r=await invoke({headers:{cookie:'bfb_portal_refresh=expired'},fetcher:async()=>response(400,{})});assert.equal(r.statusCode,401);assert.match(r.headers['Set-Cookie'][0],/Max-Age=0/);
});
test('a client cannot execute any administrator write',async()=>{
  for(const action of ['save','publish','unpublish','grant-access','revoke-access','create-company','add-brand','grant-company-access','revoke-company-access']){
    const r=await invoke({method:'POST',action,body:{},headers:{cookie:'bfb_portal_access=client'},fetcher:loggedIn(false)});assert.equal(r.statusCode,403,action);
  }
});
test('write actions cannot be triggered by GET',async()=>{
  for(const action of ['login','logout','save','publish','unpublish','grant-access','revoke-access','create-company','add-brand','grant-company-access','revoke-company-access'])assert.equal((await invoke({action})).statusCode,405);
});
test('client reads carry the user JWT, never a service credential',async()=>{
  let verified=false;const r=await invoke({action:'list',headers:{cookie:'bfb_portal_access=client-jwt'},fetcher:loggedIn(false,(url,options)=>{
    assert.match(url,/portal_publications|portal_accessible_brands/);assert.equal(options.headers.apikey,'sb_publishable_test');assert.equal(options.headers.Authorization,'Bearer client-jwt');verified=true;return response(200,[]);
  })});assert.equal(r.statusCode,200);assert.equal(verified,true);
});
test('database revision conflicts are surfaced as 409',async()=>{
  const r=await invoke({method:'POST',action:'publish',body:{month_id:clientId},headers:{cookie:'bfb_portal_access=admin'},fetcher:loggedIn(true,()=>response(400,{code:'40001',message:'conflict'}))});assert.equal(r.statusCode,409);
});
test('secret and service-role keys are rejected',()=>{
  assert.throws(()=>configuration({...env,SUPABASE_PUBLISHABLE_KEY:'sb_secret_forbidden'}));
  const jwt='a.'+Buffer.from(JSON.stringify({role:'service_role'})).toString('base64url')+'.s';
  assert.throws(()=>configuration({...env,SUPABASE_PUBLISHABLE_KEY:jwt}));
});
test('draft validation handles blank commitments and rejects invalid inputs',()=>{
  const draft={client:{id:clientId,brand_name:'Client'},engagement:{id:clientId,dedicated_days_per_month:null,working_hours_per_month:null},month:{id:clientId,reporting_month:'2026-12-01'},ongoing_tasks:[],additional_tasks:[],calendar_entries:[]};
  assert.equal(validateDraft(draft),draft);assert.throws(()=>validateDraft({...draft,month:{...draft.month,reporting_month:'2026-13-01'}}));
  assert.throws(()=>validateDraft({...draft,engagement:{...draft.engagement,working_hours_per_month:-1}}));
  assert.throws(()=>validateDraft({...draft,ongoing_tasks:Array(301).fill({})}));
});
test('upstream rate limits are preserved without leaking provider errors',async()=>{
  const r=await invoke({method:'POST',action:'login',body:{email:'owner@example.com',password:'x'},fetcher:async()=>response(429,{secret:'do not return'})});assert.equal(r.statusCode,429);assert.equal(JSON.stringify(r.body).includes('secret'),false);
});
test('monthly advisory validation rejects malformed entries and impossible response dates',()=>{
  const draft={client:{id:clientId,brand_name:'Client'},engagement:{id:clientId},month:{id:clientId,reporting_month:'2026-12-01'},ongoing_tasks:[],additional_tasks:[],calendar_entries:[]};
  const advisory={focus:[{title:'Priority',why:'Focus'}],recommendations:[],attention:[]};
  assert.equal(validateDraft({...draft,advisory}).advisory,advisory);
  for(const invalid of [null,{focus:'bad',recommendations:[],attention:[]},{...advisory,focus:Array(11).fill({title:'Too many'})},{...advisory,focus:[{title:' '}]},{...advisory,attention:[{title:'Request',due_date:'2026-02-30'}]},{...advisory,attention:[{title:'Request',status:'Unknown'}]}])assert.throws(()=>validateDraft({...draft,advisory:invalid}));
});
test('company creation rejects duplicate and empty brand names',async()=>{
  for(const brand_names of [['Neuherbs',' neuherbs '],[],['']]){
    const r=await invoke({method:'POST',action:'create-company',body:{company_name:'Global Healthfit',brand_names},headers:{cookie:'bfb_portal_access=admin'},fetcher:loggedIn(true)});assert.equal(r.statusCode,400);
  }
});
test('company access uses a company-scoped RPC under the administrator JWT',async()=>{
  let called=false;const r=await invoke({method:'POST',action:'grant-company-access',body:{company_id:clientId,email:'client@example.com'},headers:{cookie:'bfb_portal_access=admin'},fetcher:loggedIn(true,(url,opts)=>{
    assert.match(url,/portal_grant_company_access$/);assert.equal(opts.headers.Authorization,'Bearer admin');assert.equal(JSON.parse(opts.body).target_company,clientId);called=true;return response(200,null);
  })});assert.equal(r.statusCode,200);assert.equal(called,true);
});
