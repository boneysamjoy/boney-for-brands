// User journeys with mocked API responses. Database/RLS is tested separately.
const fs=require('node:fs/promises'),path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
(async()=>{
  const binary=process.env.CHROMIUM_PATH?{executablePath:async()=>process.env.CHROMIUM_PATH,args:['--no-sandbox']}:(await import(process.env.CHROMIUM_MODULE||'@sparticuz/chromium')).default;
  const root=path.resolve(__dirname,'..');
  const server=http.createServer(async(req,res)=>{try{let pathname=new URL(req.url,'http://localhost').pathname;if(pathname==='/consulting-portal')pathname='/consulting-portal.html';const file=path.resolve(root,'.'+pathname);if(!file.startsWith(root+path.sep))throw Error();const bytes=await fs.readFile(file);res.setHeader('Content-Type',file.endsWith('.mjs')?'text/javascript':file.endsWith('.css')?'text/css':file.endsWith('.png')?'image/png':'text/html');res.end(bytes)}catch{res.statusCode=404;res.end('Not found')}});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const origin='http://127.0.0.1:'+server.address().port;
  const browser=await chromium.launch({headless:true,executablePath:await binary.executablePath(),args:binary.args});
  const page=await browser.newPage({viewport:{width:1440,height:1050}});
  let role='admin',companies=[],clients=[],engagements=[],records=new Map(),publications=[],allowed=null;const errors=[];
  page.on('pageerror',e=>errors.push(e.message));page.on('dialog',d=>d.accept());
  await page.route('https://fonts.googleapis.com/**',r=>r.fulfill({body:''}));
  function createBrand(company,name){const client={id:randomUUID(),company_id:company.id,brand_name:name,business_name:company.name,representative_name:'',representative_designation:'',contact_email:''};clients.push(client);engagements.push({id:randomUUID(),client_id:client.id,revision:0,consultant_name:'Boney Samuel Joy',consulting_role:'Brand Strategy & Communication Consultant'});return client.id}
  await page.route('**/api/consulting-portal?**',async route=>{
    const req=route.request(),url=new URL(req.url()),action=url.searchParams.get('action'),body=req.postData()?JSON.parse(req.postData()):null;let output={};
    if(action==='session')output={role,email:role==='admin'?'owner@example.com':'client@example.com'};
    if(action==='create-company'){const company={id:randomUUID(),name:body.company_name};companies.push(company);body.brand_names.forEach(name=>createBrand(company,name));output={company_id:company.id}}
    if(action==='add-brand')output={client_id:createBrand(companies.find(c=>c.id===body.company_id),body.brand_name)};
    if(action==='list')output=role==='admin'?{clients,engagements,companies}:{brands:clients.filter(b=>!allowed||allowed.includes(b.id)).map(b=>({id:b.id,brand_name:b.brand_name,company_id:b.company_id,company_name:b.business_name})),publications:publications.filter(p=>!allowed||allowed.includes(p.client_id))};
    if(action==='save'){const saved=structuredClone(body);saved.engagement.revision++;saved.month.revision++;records.set(saved.engagement.id+saved.month.reporting_month,saved);clients=clients.map(c=>c.id===saved.client.id?saved.client:c);engagements=engagements.map(e=>e.id===saved.engagement.id?saved.engagement:e);output=saved}
    if(action==='publish'){
      const saved=[...records.values()].find(r=>r.month.id===body.month_id);const p={month_id:saved.month.id,client_id:saved.client.id,reporting_month:saved.month.reporting_month,published_at:new Date().toISOString(),payload:{overview:{client:saved.client,engagement:saved.engagement},advisory:saved.advisory,ongoing_tasks:saved.ongoing_tasks,additional_tasks:saved.additional_tasks,notes:saved.notes,calendar_entries:saved.calendar_entries,month_revision:saved.month.revision}};
      publications=publications.filter(p=>p.month_id!==saved.month.id);publications.push(structuredClone(p));saved.publication={published_at:p.published_at,engagement_revision:saved.engagement.revision,month_revision:saved.month.revision};output={ok:true};
    }
    if(action==='load'){
      const eid=url.searchParams.get('engagement'),month=url.searchParams.get('month'),existing=records.get(eid+month);const engagement=engagements.find(e=>e.id===eid);
      output=existing||{client:clients.find(c=>c.id===engagement.client_id),engagement,month:{id:randomUUID(),reporting_month:month,revision:0},ongoing_tasks:[],additional_tasks:[],notes:'',calendar_entries:[],publication:null};
    }
    await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(output)});
  });
  await page.goto(origin+'/consulting-portal');await page.getByRole('heading',{name:'Choose your dashboard.',exact:true}).waitFor();
  await page.locator('.site-logo img').waitFor();
  assert.equal(await page.locator('.site-logo img').evaluate(img=>img.complete&&img.naturalWidth>0),true);
  assert.equal(await page.locator('.desktop-navigation a').count(),5);
  assert.equal(await page.locator('.desktop-navigation a[aria-current="page"]').getAttribute('href'),'/consulting-portal');
  assert.equal(await page.locator('#dashboard').isVisible(),false);
  await page.getByRole('button',{name:'+ Add company',exact:true}).click();
  await page.getByLabel('Company / Business name',{exact:true}).fill('Global Healthfit');await page.getByLabel('How many brands?',{exact:true}).fill('2');
  await page.getByLabel('Brand 1',{exact:true}).fill('Neuherbs');await page.getByLabel('Brand 2',{exact:true}).fill('MyShake');await page.getByRole('button',{name:'Create dashboards',exact:true}).click();
  await page.getByRole('button',{name:/Neuherbs.*Manage brand dashboard/}).waitFor();assert.equal(companies.length,1);assert.equal(clients.length,2);
  await page.screenshot({path:'/tmp/bfb-brand-chooser.png',fullPage:true});
  await page.getByRole('button',{name:/Neuherbs.*Manage brand dashboard/}).click();await page.getByRole('heading',{name:'Neuherbs',exact:true}).waitFor();
  await page.getByLabel('Dedicated days / month',{exact:true}).fill('6');await page.getByLabel('Working hours / month',{exact:true}).fill('48');
  await page.getByRole('button',{name:'+ Add task',exact:true}).click();await page.getByRole('textbox',{name:'activity',exact:true}).fill('Neuherbs strategy review');
  const order=await page.locator('#dashboard-fields > section').evaluateAll(els=>els.map(e=>e.id));
  assert.deepEqual(order,['engagement-section','ongoing-section','focus-section','recommendations-section','attention-section','additional-section','notes-section','calendar-section']);
  await page.getByRole('button',{name:'+ Add priority',exact:true}).click();await page.getByLabel('Priority',{exact:true}).fill('Build category trust');await page.getByLabel('Why it matters',{exact:true}).fill('Published strategy <img src=x onerror=alert(1)>');
  await page.getByRole('button',{name:'+ Add recommendation',exact:true}).click();await page.getByLabel('Recommendation title',{exact:true}).fill('Clarify the product message');await page.getByLabel('Observation',{exact:true}).fill('Too many competing messages');await page.getByLabel('Recommended action',{exact:true}).fill('Lead with one priority');await page.getByLabel('Expected benefit',{exact:true}).fill('Clearer consumer choice');
  await page.getByRole('button',{name:'+ Add request',exact:true}).click();await page.getByLabel('Decision / input needed',{exact:true}).fill('Confirm launch priority');await page.getByLabel('Client owner',{exact:true}).fill('Namit');await page.getByLabel('Response needed by',{exact:true}).fill('2026-12-20');
  await page.getByLabel('Monthly notes',{exact:true}).fill('Neuherbs published notes. <img src=x onerror=alert(1)>');
  await page.locator('[data-day]').first().click();await page.getByLabel('Activity',{exact:true}).fill('Office visit');await page.getByLabel('Start time (IST)',{exact:true}).fill('10:00');await page.getByLabel('End time (IST)',{exact:true}).fill('17:00');await page.getByRole('button',{name:'Add to calendar',exact:true}).click();
  await page.locator('[data-day]').first().click();await page.getByLabel('Activity',{exact:true}).fill('Campaign discussion');await page.getByRole('button',{name:'Add to calendar',exact:true}).click();
  await page.getByRole('button',{name:'Publish to client',exact:true}).click();await page.getByText('Published. Linked client accounts can now view this version.',{exact:true}).waitFor();
  await page.getByLabel('Why it matters',{exact:true}).fill('Private strategy change');
  await page.getByLabel('Monthly notes',{exact:true}).fill('Neuherbs private changed draft');await page.getByRole('button',{name:'Save draft',exact:true}).click();await page.getByText('Draft saved. The client still sees the last published version.',{exact:true}).waitFor();
  await page.screenshot({path:'/tmp/bfb-layered-admin.png',fullPage:true});
  await page.locator('#brand-switcher').getByRole('button',{name:'MyShake',exact:true}).click();await page.getByRole('heading',{name:'MyShake',exact:true}).waitFor();
  assert.equal(await page.getByLabel('Monthly notes',{exact:true}).inputValue(),'');assert.equal(await page.locator('.calendar-event').count(),0);assert.equal(await page.locator('#focus-entries .advisory-card').count(),0);assert.equal(await page.locator('#task-rows tr').count(),0);
  // Client sees both permitted brand buttons even if one has no published month yet.
  role='client';await page.reload();await page.getByRole('heading',{name:'Choose your dashboard.',exact:true}).waitFor();
  assert.equal(await page.locator('#dashboard').isVisible(),false);await page.getByRole('button',{name:/MyShake.*View your dashboard/}).click();await page.getByText('Your dashboard is on its way.',{exact:true}).waitFor();
  await page.locator('#brand-switcher').getByRole('button',{name:'Neuherbs',exact:true}).click();await page.getByText('Neuherbs published notes. <img src=x onerror=alert(1)>',{exact:true}).waitFor();
  await page.getByText('Published strategy <img src=x onerror=alert(1)>',{exact:true}).waitFor();assert.equal(await page.getByText('Private strategy change',{exact:true}).count(),0);assert.equal(await page.locator('#focus-entries img').count(),0);assert.equal(await page.locator('.advisory-entries input,.advisory-entries textarea,.advisory-entries select').count(),0);assert.equal(await page.getByRole('button',{name:'+ Add priority',exact:true}).isVisible(),false);
  assert.equal(await page.locator('#notes-area img').count(),0);assert.equal(await page.getByRole('button',{name:'Save draft',exact:true}).isVisible(),false);assert.equal(await page.locator('.calendar-event').count(),2);
  await page.getByRole('button',{name:/Office visit on/}).click();assert.equal(await page.getByLabel('Activity',{exact:true}).isEnabled(),false);await page.getByRole('button',{name:'Close calendar editor',exact:true}).click();
  assert.deepEqual(await page.locator('.summary-card strong').allTextContents(),['11','01','01','02']);
  const nonGray=await page.evaluate(()=>[...document.querySelectorAll('body *')].flatMap(el=>{
    const style=getComputedStyle(el);return ['color','backgroundColor','borderTopColor'].filter(key=>{const m=style[key].match(/^rgba?\((\d+), (\d+), (\d+)/);return m&&(m[1]!==m[2]||m[2]!==m[3]);}).map(key=>({tag:el.tagName,class:el.className,key,value:style[key]}));}));
  assert.deepEqual(nonGray,[]);
  await page.screenshot({path:'/tmp/bfb-layered-client.png',fullPage:true});
  await page.evaluate(()=>window.scrollTo({top:0,behavior:'instant'}));await page.screenshot({path:'/tmp/bfb-monochrome-top.png',fullPage:false});
  await page.locator('#ongoing-section').screenshot({path:'/tmp/bfb-monochrome-ongoing.png'});
  await page.setViewportSize({width:390,height:844});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  await page.locator('.mobile-navigation summary').click();
  assert.equal(await page.getByRole('navigation',{name:'Mobile website',exact:true}).isVisible(),true);
  assert.equal(await page.getByRole('navigation',{name:'Mobile website',exact:true}).getByRole('link',{name:'Portfolio',exact:true}).getAttribute('href'),'https://www.boneyforbrands.com/portfolio');
  await page.locator('.mobile-navigation summary').press('Enter');
  assert.equal(await page.getByRole('navigation',{name:'Mobile website',exact:true}).isVisible(),false);
  assert.equal(await page.locator('.ongoing-items .activity').first().evaluate(el=>getComputedStyle(el).fontSize),'16px');
  await page.screenshot({path:'/tmp/bfb-layered-mobile.png',fullPage:true});
  await page.getByRole('button',{name:'← All dashboards',exact:true}).click();assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);await page.screenshot({path:'/tmp/bfb-chooser-mobile.png',fullPage:true});
  // A brand-specific user never receives a button for an unassigned sibling brand.
  allowed=[clients.find(c=>c.brand_name==='Neuherbs').id];await page.reload();await page.getByRole('heading',{name:'Choose your dashboard.',exact:true}).waitFor();assert.equal(await page.getByRole('button',{name:/MyShake.*View your dashboard/}).count(),0);
  assert.deepEqual(errors,[]);await browser.close();await new Promise(resolve=>server.close(resolve));
  console.log('PASS: company-first setup, two brand chooser, persistent brand buttons, brand-specific work isolation, admin save/publish, private draft isolation, unpublished sibling state, client read-only, HTML escaping, mobile layouts, selected-brand permission labels, no JS errors.');
})().catch(e=>{console.error(e);process.exit(1)});
