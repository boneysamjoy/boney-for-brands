// Disposable browser journey test. Uses mocked network responses; no real client data.
// PLAYWRIGHT_MODULE=/path/to/playwright CHROMIUM_MODULE=/path/to/@sparticuz/chromium node tests/ui-check.cjs
const fs=require('node:fs/promises'),path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
(async()=>{
  const {default:binary}=await import(process.env.CHROMIUM_MODULE||'@sparticuz/chromium');
  const root=path.resolve(__dirname,'..');
  const server=http.createServer(async(req,res)=>{try{let pathname=new URL(req.url,'http://localhost').pathname;if(pathname==='/consulting-portal')pathname='/consulting-portal.html';const file=path.resolve(root,'.'+pathname);if(!file.startsWith(root+path.sep))throw Error();const bytes=await fs.readFile(file);res.setHeader('Content-Type',file.endsWith('.mjs')?'text/javascript':file.endsWith('.css')?'text/css':'text/html');res.end(bytes)}catch{res.statusCode=404;res.end('Not found')}});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const origin='http://127.0.0.1:'+server.address().port;
  const browser=await chromium.launch({headless:true,executablePath:await binary.executablePath(),args:binary.args});
  const page=await browser.newPage({viewport:{width:1440,height:1050}});let saved=null,publication=null,role='admin';const errors=[];
  page.on('pageerror',e=>errors.push(e.message));page.on('dialog',d=>d.accept());
  await page.route('https://fonts.googleapis.com/**',r=>r.fulfill({body:''}));
  await page.route('**/api/consulting-portal?**',async route=>{
    const req=route.request(),url=new URL(req.url()),action=url.searchParams.get('action');let output={};
    if(action==='session')output={role,email:role==='admin'?'owner@example.com':'client@example.com'};
    if(action==='list')output=role==='admin'?{clients:saved?[saved.client]:[],engagements:saved?[{id:saved.engagement.id,client_id:saved.client.id}]:[]}:{publications:publication?[publication]:[]};
    if(action==='save'){saved=JSON.parse(req.postData());saved.engagement.revision++;saved.month.revision++;output=saved}
    if(action==='publish'){
      publication={month_id:saved.month.id,client_id:saved.client.id,reporting_month:saved.month.reporting_month,published_at:new Date().toISOString(),payload:{overview:{client:saved.client,engagement:saved.engagement},ongoing_tasks:saved.ongoing_tasks,additional_tasks:saved.additional_tasks,notes:saved.notes,calendar_entries:saved.calendar_entries,month_revision:saved.month.revision}};
      publication=structuredClone(publication);saved.publication={published_at:publication.published_at,engagement_revision:saved.engagement.revision,month_revision:saved.month.revision};output={ok:true};
    }
    if(action==='load'){
      output=structuredClone(saved);const date=url.searchParams.get('month');
      if(date&&date!==saved.month.reporting_month){output.month={id:crypto.randomUUID(),reporting_month:date,revision:0};output.additional_tasks=[];output.notes='';output.calendar_entries=[];output.publication=null}
    }
    if(action==='unpublish'){publication=null;saved.publication=null;output={ok:true}}
    await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(output)});
  });
  await page.goto(origin+'/consulting-portal');await page.getByRole('button',{name:'+ Add client',exact:true}).click();
  await page.getByLabel('Brand / Client name',{exact:true}).fill('Neuherbs Test');
  await page.getByLabel('Business / Company name',{exact:true}).fill('Test Company');
  await page.getByLabel('Dedicated days / month',{exact:true}).fill('5');
  await page.getByLabel('Working hours / month',{exact:true}).fill('100');
  await page.getByRole('button',{name:'+ Add task',exact:true}).click();
  await page.getByRole('textbox',{name:'activity',exact:true}).fill('Additional strategic review');
  await page.getByLabel('Monthly notes',{exact:true}).fill('Discuss next month\'s priorities. <img src=x onerror=alert(1)>');
  await page.locator('[data-day]').first().click();
  await page.getByLabel('Activity',{exact:true}).fill('Office visit');
  await page.getByLabel('Start time (IST)',{exact:true}).fill('10:00');
  await page.getByLabel('End time (IST)',{exact:true}).fill('17:00');
  await page.getByRole('button',{name:'Add to calendar',exact:true}).click();
  await page.locator('[data-day]').first().click();await page.getByLabel('Activity',{exact:true}).fill('Campaign discussion');await page.getByRole('button',{name:'Add to calendar',exact:true}).click();
  await page.getByRole('button',{name:'Save draft',exact:true}).click();await page.getByText('Draft saved. The client still sees the last published version.',{exact:true}).waitFor();
  assert.equal(saved.calendar_entries.length,2);assert.equal(saved.additional_tasks.length,1);assert.equal(saved.ongoing_tasks.length,11);
  await page.getByRole('button',{name:'Publish to client',exact:true}).click();await page.getByText('Published. Linked client accounts can now view this version.',{exact:true}).waitFor();
  await page.getByLabel('Monthly notes',{exact:true}).fill('Private changed draft');await page.getByRole('button',{name:'Save draft',exact:true}).click();await page.getByText('Draft saved. The client still sees the last published version.',{exact:true}).waitFor();
  assert.match(publication.payload.notes,/Discuss next/);assert.equal(saved.notes,'Private changed draft');
  await page.screenshot({path:'/tmp/bfb-admin-desktop.png',fullPage:true});
  await page.setViewportSize({width:390,height:844});await page.screenshot({path:'/tmp/bfb-admin-mobile.png',fullPage:true});
  const overflow=await page.evaluate(()=>({width:window.innerWidth,scroll:document.documentElement.scrollWidth,nodes:[...document.querySelectorAll('body *')].filter(el=>{const r=el.getBoundingClientRect();return r.right>window.innerWidth+2 && !el.closest('.table-scroll,.calendar-scroll')}).map(el=>({tag:el.tagName,id:el.id,class:el.className,right:el.getBoundingClientRect().right})).slice(0,15)}));
  if(overflow.scroll>overflow.width)console.log('Overflow diagnostic',overflow);
  assert.equal(overflow.scroll<=overflow.width,true);
  await page.setViewportSize({width:1440,height:1050});
  role='client';await page.reload();await page.getByText('Discuss next month\'s priorities. <img src=x onerror=alert(1)>',{exact:true}).waitFor();
  assert.equal(await page.locator('#notes-area img').count(),0);assert.equal(await page.getByRole('button',{name:'Save draft',exact:true}).isVisible(),false);
  await page.getByRole('button',{name:/Office visit on/}).click();assert.equal(await page.getByLabel('Activity',{exact:true}).isEnabled(),false);await page.getByRole('button',{name:'Close calendar editor',exact:true}).click();
  await page.screenshot({path:'/tmp/bfb-client-desktop.png',fullPage:true});
  assert.deepEqual(errors,[]);await browser.close();await new Promise(resolve=>server.close(resolve));
  console.log('PASS: admin adds client, task, notes and multiple calendar activities; saves and publishes; draft stays private; client read-only; escaped HTML; mobile overflow check; no JavaScript errors.');
})().catch(e=>{console.error(e);process.exit(1)});
