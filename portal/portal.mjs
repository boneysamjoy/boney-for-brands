const $ = id => document.getElementById(id);
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const categories = ['Brand Strategy & Advisory','Marketing & Communication Strategy','Creative Direction & Supervision'];
const defaults = [
  [0,'Ongoing brand and positioning guidance'],[0,'Strategic consultation on brand and business initiatives'],
  [0,'Brand consistency across communication and customer touchpoints'],
  [1,'Monthly marketing priorities and campaign planning'],[1,'Social media and content strategy direction'],
  [1,'Product communication and launch planning'],[1,'Influencer, PR and performance marketing guidance'],
  [2,'Creative briefs and campaign direction'],[2,'Review and feedback on brand communication assets'],
  [2,'Creative supervision of internal and external teams'],[2,'Maintenance of brand identity and communication standards']
];
const statuses = ['Planned','In progress','Under review','Completed','On hold','Cancelled'];
const advisorySections = {
  focus:{limit:10,add:'priority',empty:'No priorities recorded for this month.',fields:[['title','Priority','text'],['why','Why it matters','textarea']]},
  recommendations:{limit:30,add:'recommendation',empty:'No strategic recommendations recorded for this month.',fields:[['title','Recommendation title','text'],['observation','Observation','textarea'],['recommendation','Recommended action','textarea'],['benefit','Expected benefit','textarea']]},
  attention:{limit:50,add:'request',empty:'No decisions or inputs requested for this month.',fields:[['title','Decision / input needed','text'],['details','Context / what is needed','textarea'],['owner','Client owner','text'],['due_date','Response needed by','date'],['status','Request status','select']]}
};
const attentionStatuses=['Awaiting input','In discussion','Resolved'];
const blankAdvisory=()=>({focus:[],recommendations:[],attention:[]});
const fields = [
  ['client','representative_name','Client representative'],['client','representative_designation','Designation'],
  ['client','business_name','Business / Company name'],['client','brand_name','Brand / Client name'],
  ['client','contact_email','Client contact email','email'],['engagement','consultant_name','Consultant'],
  ['engagement','consulting_role','Consulting role'],['engagement','start_date','Engagement start','date'],
  ['engagement','end_date','Engagement end','date'],['engagement','dedicated_days_per_month','Dedicated days / month','number'],
  ['engagement','working_hours_per_month','Working hours / month','number'],
  ['engagement','working_arrangement','Working arrangement'],['engagement','working_days_and_timings','Working days & timings (IST)']
];
let user = null, clients = [], companies = [], engagements = [], publications = [], data = null;
let selectedBrandId = null, chooserVisible = true;
let dirty = false, preview = false, busy = false, selectedEvent = -1;
let queue = Promise.resolve();
const isAdmin = () => user?.role === 'admin';
const canEdit = () => isAdmin() && !preview;
const selectedMonth = () => $('reporting-month').value + '-01';
const currentMonth = () => new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit'}).format(new Date()).slice(0,7);
// Serialize requests so refresh-token rotation cannot race parallel requests in this tab.
function api(action, body, params = {}) {
  const perform = async () => {
    const query = new URLSearchParams({action,...params});
    let response;
    try { response = await fetch('/api/consulting-portal?' + query, {method:body === undefined?'GET':'POST',credentials:'same-origin',cache:'no-store',
      headers:body===undefined?{}:{'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})}); }
    catch { throw new Error('Connection lost. Your unsaved changes are still on this page. Please try again.'); }
    let result; try { result = await response.json(); } catch { throw new Error('The portal returned an unexpected response. Please try again.'); }
    if (!response.ok) { const error = new Error(result.error || 'This action could not be completed.'); error.status=response.status; throw error; }
    return result;
  };
  const result = queue.then(perform,perform); queue=result.catch(()=>{}); return result;
}
function message(text='',error=false) { $('message').textContent=text; $('message').classList.toggle('error',error); $('message').setAttribute('role',error?'alert':'status'); }
function setBusy(value) {
  busy=value; $('dashboard-fields').disabled=value;
  for(const id of ['save','publish','client-picker','reporting-month','published-month','new-client','new-brand','create-company','all-dashboards','logout','access','preview','unpublish']) $(id).disabled=value;
  document.querySelectorAll('[data-open-brand]').forEach(button=>button.disabled=value);
}
function changed() { renderSummary();dirty=true; $('publication-status').textContent='Unsaved changes'; }
function mayLeave() { return !dirty || confirm('You have unsaved changes. Discard them and continue?'); }
function formatMonth(value) { return new Date(value.slice(0,7)+'-01T12:00:00Z').toLocaleDateString('en-GB',{month:'long',year:'numeric',timeZone:'Asia/Kolkata'}); }
function formatDate(value) { return value ? new Date(value+'T12:00:00Z').toLocaleDateString('en-GB',{day:'2-digit',month:'short',year:'numeric',timeZone:'Asia/Kolkata'}) : '—'; }
function freshClient() {
  return {client:{id:crypto.randomUUID(),brand_name:'',business_name:'',representative_name:'',representative_designation:'',contact_email:''},
    engagement:{id:crypto.randomUUID(),revision:0,consultant_name:'Boney Samuel Joy',consulting_role:'Brand Strategy & Communication Consultant',start_date:null,end_date:null,dedicated_days_per_month:null,working_hours_per_month:null,working_arrangement:'',working_days_and_timings:'',timezone:'Asia/Kolkata'},
    month:{id:crypto.randomUUID(),reporting_month:selectedMonth(),revision:0},ongoing_tasks:defaults.map(([c,activity])=>({category:categories[c],activity})),additional_tasks:[],advisory:blankAdvisory(),notes:'',calendar_entries:[],publication:null};
}
function clientBundle(p) { return {client:p.payload.overview.client,engagement:p.payload.overview.engagement,
  month:{id:p.month_id,reporting_month:p.reporting_month,revision:p.payload.month_revision},ongoing_tasks:p.payload.ongoing_tasks || [],additional_tasks:p.payload.additional_tasks || [],advisory:p.payload.advisory||blankAdvisory(),notes:p.payload.notes || '',calendar_entries:p.payload.calendar_entries || [],publication:{published_at:p.published_at}}; }
function renderSummary() {
  if(!data)return;
  const metrics=[['Ongoing activities',data.ongoing_tasks.length,'Engagement scope','#ongoing-section'],['Additional tasks',data.additional_tasks.length,'This month’s work plan','#additional-section'],['Client requests',(data.advisory?.attention||[]).filter(r=>r.status!=='Resolved').length,'Awaiting input or discussion','#attention-section'],['Calendar activities',data.calendar_entries.length,'Scheduled this month','#calendar-section']];
  const symbols=['<rect x="4" y="4" width="12" height="12" rx="3"/><path d="M7 10h6M10 7v6"/>','<path d="M5 6h10M5 10h10M5 14h7"/>','<path d="M5 15 15 5M6 5h9v9"/>','<rect x="4" y="5" width="12" height="11" rx="2"/><path d="M4 9h12M7 3v4M13 3v4"/>'];
  $('workspace-summary').innerHTML=metrics.map(([label,value,caption,href],index)=>`<a class="summary-card" href="${href}"><div class="summary-card-top"><span>${label}</span><span class="summary-symbol" aria-hidden="true">${`<svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round">${symbols[index]}</svg>`}</span></div><strong>${String(value).padStart(2,'0')}</strong><span class="summary-caption">${caption}</span></a>`).join('');
}
function renderOverview() {
  $('overview').innerHTML=fields.map(([group,key,label,type='text'],i)=>{
    const value=data[group][key]??'';
    const limits=key==='dedicated_days_per_month'?' min="0" max="31" step="0.25"':key==='working_hours_per_month'?' min="0" max="744" step="0.25"':'';
    const content=canEdit()?`<input data-group="${group}" data-key="${key}" type="${type}" value="${esc(value)}" ${key==='business_name'?'readonly':''} ${key==='brand_name'?'required':''}${limits} ${type==='text'?'maxlength="1000"':''}>`:
      `<div class="field-value">${esc(type==='date'?formatDate(value):value===''?'—':value)}</div>`;
    return `<div class="${i>=9?'terms-start':''}"><label>${esc(label)}${content}</label></div>`;
  }).join('');
}
function renderOngoing() {
  const groups=[...new Set([...categories,...data.ongoing_tasks.map(t=>t.category)])];
  $('ongoing-list').innerHTML=groups.map(category=>{
    const items=data.ongoing_tasks.map((t,i)=>({...t,index:i})).filter(t=>t.category===category);
    if(!items.length) return '';
    return `<div class="ongoing-group"><h3>${esc(category)}</h3><ul class="ongoing-items">${items.map(t=>`<li>${canEdit()?`<input class="activity" data-ongoing="${t.index}" data-key="activity" value="${esc(t.activity)}" aria-label="Ongoing activity" required maxlength="2000"><input class="category" data-ongoing="${t.index}" data-key="category" value="${esc(t.category)}" aria-label="Activity category" required maxlength="150"><button class="remove" type="button" data-remove-ongoing="${t.index}" aria-label="Remove ongoing activity">×</button>`:`<span class="activity">${esc(t.activity)}</span>`}</li>`).join('')}</ul></div>`;
  }).join('') || '<p class="empty-line">No ongoing activities recorded.</p>';
}
function options(list,value) { return list.map(v=>`<option ${v===value?'selected':''}>${esc(v)}</option>`).join(''); }
function renderAdvisory() {
  data.advisory ??= blankAdvisory();
  for(const [key,section] of Object.entries(advisorySections)) {
    const items=data.advisory[key]??=[];
    document.querySelector(`[data-add-advisory="${key}"]`).disabled=items.length>=section.limit;
    $(key+'-entries').innerHTML=items.length?items.map((item,index)=>{
      const state=key==='attention'?`<span class="attention-state ${item.status==='Resolved'?'resolved':''}">${esc(item.status||'Awaiting input')}</span>`:'';
      const head=`<div class="advisory-card-head"><div><span class="advisory-index">${esc(section.add.toUpperCase())} ${String(index+1).padStart(2,'0')}</span>${canEdit()?'':`<h3>${esc(item.title)}</h3>`}</div>${canEdit()?`<button class="remove admin-control" type="button" data-remove-advisory="${key}" data-index="${index}" aria-label="Remove ${section.add} ${index+1}">Remove</button>`:state}</div>`;
      const content=section.fields.filter(([field])=>canEdit()||field!=='title').map(([field,label,type])=>{
        const value=item[field]||'';const attributes=`data-advisory="${key}" data-index="${index}" data-key="${field}" aria-label="${esc(label)}"`;
        if(!canEdit())return `<div class="${type==='textarea'?'wide':''}"><span class="advisory-label">${esc(label)}</span><p class="advisory-value">${esc(type==='date'?formatDate(value):value||'—')}</p></div>`;
        const control=type==='textarea'?`<textarea ${attributes} rows="3" maxlength="5000">${esc(value)}</textarea>`:type==='select'?`<select ${attributes}>${options(attentionStatuses,value||'Awaiting input')}</select>`:`<input ${attributes} type="${type}" value="${esc(value)}" ${field==='title'?'required':''} maxlength="${field==='title'?200:500}">`;
        return `<label class="${type==='textarea'||field==='title'?'wide':''}">${esc(label)}${control}</label>`;
      }).join('');
      return `<article class="advisory-card">${head}<div class="advisory-grid">${content}</div></article>`;
    }).join(''):`<p class="advisory-empty">${esc(section.empty)}</p>`;
  }
}
function renderTasks() {
  const keys=['activity','objective','consultant_involvement','optional_output','planned_date','status','remarks'];
  $('tasks-table').hidden=!data.additional_tasks.length; $('tasks-empty').hidden=!!data.additional_tasks.length;
  $('task-rows').innerHTML=data.additional_tasks.map((task,i)=>'<tr>'+keys.map(key=>{
    const value=task[key]||''; let control;
    if(!canEdit()) control=esc(key==='planned_date'?formatDate(value):value||'—');
    else if(key==='status') control=`<select data-task="${i}" data-key="${key}" aria-label="Task status">${options(statuses,value)}</select>`;
    else if(key==='planned_date') control=`<input data-task="${i}" data-key="${key}" type="date" min="${esc(data.month.reporting_month)}" max="${monthEnd()}" value="${esc(value)}" aria-label="Planned date">`;
    else control=`<textarea data-task="${i}" data-key="${key}" aria-label="${esc(key.replaceAll('_',' '))}" ${key==='activity'?'required':''} maxlength="5000">${esc(value)}</textarea>`;
    return '<td>'+control+'</td>';
  }).join('')+(canEdit()?`<td><button class="remove" type="button" data-remove-task="${i}" aria-label="Remove additional task">×</button></td>`:'')+'</tr>').join('');
}
function renderNotes() { $('notes-area').innerHTML=canEdit()?`<label class="sr-only" for="notes">Monthly notes</label><textarea id="notes" maxlength="30000" placeholder="Add observations, discussion points, decisions and follow-ups for this month.">${esc(data.notes)}</textarea>`:`<p class="notes-body">${esc(data.notes||'No notes recorded for this month.')}</p>`; }
function monthEnd() { const [y,m]=data.month.reporting_month.split('-').map(Number); return data.month.reporting_month.slice(0,7)+'-'+new Date(y,m,0).getDate(); }
function renderCalendar() {
  const [y,m]=data.month.reporting_month.split('-').map(Number),count=new Date(y,m,0).getDate(),offset=(new Date(y,m-1,1).getDay()+6)%7;
  $('calendar-title').textContent=formatMonth(data.month.reporting_month);
  let html=['Mon','Tue','Wed','Thu','Fri','Sat','Sun'].map(d=>`<div class="weekday">${d}</div>`).join('');
  for(let i=0;i<offset;i++) html+='<div class="day empty" aria-hidden="true"></div>';
  for(let day=1;day<=count;day++) {
    const date=data.month.reporting_month.slice(0,7)+'-'+String(day).padStart(2,'0');
    const events=data.calendar_entries.map((e,index)=>({...e,index})).filter(e=>e.activity_date===date).sort((a,b)=>(a.start_time||'').localeCompare(b.start_time||''));
    html+=`<div class="day">${canEdit()?`<button class="date-button" type="button" data-day="${date}" aria-label="Add activity on ${formatDate(date)}">${day} +</button>`:`<span class="date-button">${day}</span>`}${events.map(e=>`<button type="button" class="calendar-event" data-event="${e.index}" aria-label="${esc(e.title)} on ${formatDate(date)}">${esc(e.title)}${e.start_time?`<span class="event-time">${esc(e.start_time.slice(0,5))}${e.end_time?'–'+esc(e.end_time.slice(0,5)):''} IST</span>`:''}</button>`).join('')}</div>`;
  }
  for(let i=0;i<(7-(offset+count)%7)%7;i++) html+='<div class="day empty" aria-hidden="true"></div>';
  $('calendar').innerHTML=html;
}
function render() {
  document.body.classList.toggle('readonly',!canEdit()); document.body.classList.toggle('preview',preview);
  $('dashboard').hidden=!data || chooserVisible; $('empty-state').hidden=!!data || chooserVisible;
  $('dashboard-chooser').hidden=!chooserVisible;
  $('workspace-navigation').hidden=chooserVisible;
  $('workspace-title').hidden=chooserVisible;
  $('section-navigation').hidden=chooserVisible||!data;
  renderBrandNavigation();
  $('preview').hidden=!isAdmin()||!data; $('preview').textContent=preview?'Back to editing':'Preview client view';
  if(!data) {
    const brand=clients.find(c=>c.id===selectedBrandId);
    $('brand-heading').textContent=brand?.brand_name||'Brand dashboard';
    $('empty-text').textContent='There is no published dashboard for this brand yet. It will appear here when Boney publishes it.';
    $('empty-state').querySelector('h2').textContent='Your dashboard is on its way.';
    return;
  }
  $('brand-heading').textContent=data.client.brand_name || 'New client';
  $('publication-date').textContent=data.publication?.published_at?'Last published '+new Date(data.publication.published_at).toLocaleString('en-IN',{timeZone:'Asia/Kolkata'})+' IST':'';
  const matches=data.publication && Number(data.publication.engagement_revision)===Number(data.engagement.revision)&&Number(data.publication.month_revision)===Number(data.month.revision);
  $('publication-status').textContent=!isAdmin()?'Published':dirty?'Unsaved changes':!data.publication?'Private draft':matches?'Published':'Draft changes · Previously published';
  $('unpublish').hidden=!data.publication;
  renderSummary();renderOverview();renderOngoing();renderAdvisory();renderTasks();renderNotes();renderCalendar();
}
function populatePickers(preferredClient) {
  $('client-picker').innerHTML=clients.map(c=>`<option value="${esc(c.id)}">${esc(c.brand_name)}</option>`).join('');
  const chosen=preferredClient||selectedBrandId;
  if(chosen && clients.some(c=>c.id===chosen)) $('client-picker').value=chosen;
  if(!isAdmin())populatePublishedMonths();
  renderChooser();
}
function populatePublishedMonths() {
  const choices=publications.filter(p=>p.client_id===$('client-picker').value);
  $('published-month').innerHTML=choices.map(p=>`<option value="${esc(p.month_id)}">${esc(formatMonth(p.reporting_month))}${engagements.length>1?' · '+esc(p.payload.overview.engagement.consulting_role):''}</option>`).join('');
}
async function refreshList(preferredClient) {
  const list=await api('list');clients=isAdmin()?(list.clients||[]):(list.brands||[]).map(b=>({...b,business_name:b.company_name}));
  companies=list.companies||[...new Map(clients.map(b=>[b.company_id,{id:b.company_id,name:b.company_name}])).values()];
  engagements=list.engagements||[];publications=list.publications||[];populatePickers(preferredClient);
}
async function loadSelected() {
  if(isAdmin()) {
    const engagement=engagements.find(e=>e.client_id===$('client-picker').value);
    if(!engagement) { data=null; dirty=false; render();return; }
    data=await api('load',undefined,{engagement:engagement.id,month:selectedMonth()});
    if(data.engagement.revision===0&&!data.ongoing_tasks.length)data.ongoing_tasks=defaults.map(([c,activity])=>({category:categories[c],activity}));
  } else {
    const p=publications.find(p=>p.month_id===$('published-month').value);
    data=p?clientBundle(p):null;
  }
  dirty=false;render();
}
async function enterWorkspace() {
  user=await api('session');preview=false;data=null;dirty=false;selectedBrandId=null;chooserVisible=true;
  $('account-email').textContent=user.email; $('account').hidden=false;
  $('login-screen').hidden=true;$('workspace').hidden=false;
  $('admin-month-wrap').hidden=!isAdmin();$('client-month-wrap').hidden=isAdmin();
  $('reporting-month').value=currentMonth();
  $('empty-text').textContent=isAdmin()?'Add your first client to get started.':'Your published dashboard will appear here once Boney shares it.';
  setBusy(true);
  try { await refreshList();render();message(); } finally { setBusy(false); }
}

function brandInitials(name) { return String(name).split(/\s+/).map(word=>word[0]).slice(0,2).join('').toUpperCase(); }
function renderChooser() {
  $('company-groups').innerHTML=companies.map(company=>{
    const brands=clients.filter(b=>b.company_id===company.id);
    if(!brands.length&&!isAdmin())return '';
    return `<section class="company-group"><div class="company-group-title"><h2>${esc(company.name)}</h2><span>${brands.length} brand${brands.length===1?'':'s'}</span></div><div class="brand-card-grid">${brands.map((brand,index)=>`<button type="button" class="brand-card brand-tone-${index%3}" data-open-brand="${esc(brand.id)}"><span class="brand-monogram" aria-hidden="true">${esc(brandInitials(brand.brand_name))}</span><span class="brand-card-name">${esc(brand.brand_name)}</span><span class="brand-card-caption">${isAdmin()?'Manage brand dashboard':'View your dashboard'}</span><span class="brand-card-arrow" aria-hidden="true">→</span></button>`).join('')}</div></section>`;
  }).join('')||`<div class="chooser-empty"><h2>${isAdmin()?'Your first company starts here.':'No dashboards shared yet.'}</h2><p>${isAdmin()?'Add a company and its brands to create their workspaces.':'Your brand dashboards will appear here when access has been granted.'}</p></div>`;
}
function renderBrandNavigation() {
  const current=clients.find(c=>c.id===selectedBrandId);if(!current)return;
  const company=companies.find(c=>c.id===current.company_id);
  $('company-heading').textContent=company?.name||current.business_name;
  $('brand-switcher').innerHTML=clients.filter(c=>c.company_id===current.company_id).map(c=>`<button type="button" data-open-brand="${esc(c.id)}" aria-pressed="${c.id===selectedBrandId}"><span class="brand-tab-dot" aria-hidden="true"></span>${esc(c.brand_name)}</button>`).join('');
}
async function chooseBrand(id) {
  if(busy||!mayLeave())return;
  const previous=selectedBrandId;setBusy(true);
  try {
    selectedBrandId=id;$('client-picker').value=id;preview=false;chooserVisible=false;
    if(!isAdmin())populatePublishedMonths();
    await loadSelected();message();
  } catch(e){selectedBrandId=previous;message(e.message,true)}finally{setBusy(false)}
}
document.addEventListener('click',e=>{const button=e.target.closest('[data-open-brand]');if(button)chooseBrand(button.dataset.openBrand)});
$('all-dashboards').onclick=()=>{if(!mayLeave())return;chooserVisible=true;data=null;dirty=false;preview=false;renderChooser();render();message()};
function brandInputs() {
  const old=[...$('brand-name-inputs').querySelectorAll('input')].map(el=>el.value);
  const number=Math.max(1,Math.min(25,Number($('company-form').elements.brand_count.value)||1));
  $('brand-name-inputs').innerHTML=Array.from({length:number},(_,i)=>`<label>Brand ${i+1}<input name="brand_${i}" required maxlength="200" value="${esc(old[i]||'')}" placeholder="${i===0?'e.g. Neuherbs':i===1?'e.g. MyShake':'Brand name'}"></label>`).join('');
}
function openCompanySetup(){if(!mayLeave())return;$('company-form').reset();$('brand-name-inputs').replaceChildren();brandInputs();$('company-message').textContent='';$('company-dialog').showModal()}
$('create-company').onclick=openCompanySetup;
$('company-form').elements.brand_count.oninput=brandInputs;
$('company-form').onsubmit=async e=>{
  e.preventDefault();if(busy)return;const form=e.target,button=form.querySelector('[type=submit]');button.disabled=true;
  const names=[...$('brand-name-inputs').querySelectorAll('input')].map(el=>el.value.trim());
  try {
    await api('create-company',{company_name:form.elements.company_name.value.trim(),brand_names:names});
    dirty=false;data=null;chooserVisible=true;preview=false;await refreshList();render();$('company-dialog').close();message('Company created. Choose a brand dashboard to enter its engagement details.');
  } catch(e){$('company-message').textContent=e.message}finally{button.disabled=false}
};
$('new-brand').onclick=()=>{
  if(!mayLeave())return;$('brand-form').reset();$('brand-message').textContent='';$('brand-company-label').textContent=$('company-heading').textContent;$('brand-dialog').showModal();
};
$('brand-form').onsubmit=async e=>{
  e.preventDefault();if(busy)return;const brand=clients.find(c=>c.id===selectedBrandId);if(!brand)return;
  const button=e.target.querySelector('[type=submit]');button.disabled=true;
  try {
    const result=await api('add-brand',{company_id:brand.company_id,brand_name:e.target.elements.brand_name.value.trim()});
    await refreshList(selectedBrandId);$('brand-dialog').close();await chooseBrand(result.client_id);message('New brand created. Enter its engagement details and save the monthly draft.');
  } catch(e){$('brand-message').textContent=e.message}finally{button.disabled=false}
};
async function saveDraft() {
  if(!$('dashboard-form').reportValidity()) throw new Error('Please complete the highlighted fields.');
  const saved=await api('save',structuredClone(data));data=saved;dirty=false;await refreshList(saved.client.id);render();
}
function openEvent(index=-1,date) {
  selectedEvent=index;const event=index>=0?data.calendar_entries[index]:{activity_date:date||data.month.reporting_month,entry_type:'Consultation'};
  const form=$('event-form');form.reset();
  for(const key of ['title','activity_date','entry_type','start_time','end_time','location_or_mode','details']) { const field=form.elements.namedItem(key);field.value=event[key]||'';field.disabled=!canEdit(); }
  form.elements.activity_date.min=data.month.reporting_month;form.elements.activity_date.max=monthEnd();
  $('event-title').textContent=canEdit()?(index>=0?'Edit calendar activity':'Add calendar activity'):'Calendar activity';
  form.querySelector('[type=submit]').hidden=!canEdit();form.querySelector('[type=submit]').textContent=index>=0?'Update activity':'Add to calendar';
  $('delete-event').hidden=!canEdit()||index<0;$('event-dialog').showModal();
}
async function withBusy(work) { if(busy)return;setBusy(true);try{await work()}catch(e){message(e.message,true)}finally{setBusy(false)} }
$('login-form').addEventListener('submit',async e=>{
  e.preventDefault();const button=e.submitter;button.disabled=true;message('Signing in…');
  try {await api('login',{email:$('email').value,password:$('password').value});$('password').value='';await enterWorkspace();}
  catch(error){message(error.message,true)}finally{button.disabled=false}
});
$('logout').onclick=()=>{if(!mayLeave())return;withBusy(async()=>{await api('logout',{});dirty=false;data=null;user=null;$('workspace').hidden=true;$('account').hidden=true;$('login-screen').hidden=false;message('Signed out.');})};
$('new-client').onclick=openCompanySetup;
$('preview').onclick=()=>{preview=!preview;render();message(preview?'Preview of your current working copy. Only published information is visible to the client.':'Back to editing.');};
$('client-picker').onchange=()=>{if(!mayLeave()){if(data)$('client-picker').value=data.client.id;return}if(!isAdmin())populatePublishedMonths();withBusy(async()=>{await loadSelected();message()})};
$('reporting-month').onchange=()=>{if(!$('reporting-month').value||!mayLeave()){if(data)$('reporting-month').value=data.month.reporting_month.slice(0,7);return}withBusy(async()=>{await loadSelected();message()})};
$('published-month').onchange=()=>withBusy(async()=>{await loadSelected();message()});
$('dashboard-form').addEventListener('submit',e=>e.preventDefault());
$('dashboard-form').addEventListener('input',e=>{
  if(!canEdit()||busy)return;const el=e.target,k=el.dataset.key;
  if(el.dataset.group){data[el.dataset.group][k]=el.type==='number'?(el.value===''?null:Number(el.value)):el.value;if(k==='brand_name')$('brand-heading').textContent=el.value||'New client';changed()}
  else if(el.dataset.ongoing!==undefined){data.ongoing_tasks[Number(el.dataset.ongoing)][k]=el.value;changed()}
  else if(el.dataset.task!==undefined){data.additional_tasks[Number(el.dataset.task)][k]=el.value;changed()}
  else if(el.dataset.advisory){data.advisory[el.dataset.advisory][Number(el.dataset.index)][k]=el.value;changed()}
  else if(el.id==='notes'){data.notes=el.value;changed()}
});
$('dashboard-form').addEventListener('change',e=>{if(e.target.dataset.ongoing!==undefined&&e.target.dataset.key==='category')renderOngoing()});
$('add-ongoing').onclick=()=>{data.ongoing_tasks.push({category:categories[0],activity:''});changed();renderOngoing();$('ongoing-list').querySelectorAll('[data-key="activity"]')[data.ongoing_tasks.length-1]?.focus()};
$('add-task').onclick=()=>{data.additional_tasks.push({activity:'',objective:'',consultant_involvement:'',optional_output:'',planned_date:'',status:'Planned',remarks:''});changed();renderTasks();$('task-rows').lastElementChild?.querySelector('textarea')?.focus()};
$('dashboard-form').addEventListener('click',e=>{
  if(canEdit()&&!busy){
    const add=e.target.closest('[data-add-advisory]'),remove=e.target.closest('[data-remove-advisory]');
    if(add){const key=add.dataset.addAdvisory,section=advisorySections[key];if(data.advisory[key].length>=section.limit)return;data.advisory[key].push(Object.fromEntries(section.fields.map(([field])=>[field,field==='status'?'Awaiting input':''])));changed();renderAdvisory();$(key+'-entries').lastElementChild?.querySelector('input')?.focus();return;}
    if(remove){const key=remove.dataset.removeAdvisory;if(!confirm('Remove this '+advisorySections[key].add+' from the working copy?'))return;data.advisory[key].splice(Number(remove.dataset.index),1);changed();renderAdvisory();return;}
  }
  if(!canEdit()||busy)return;const ongoing=e.target.closest('[data-remove-ongoing]'),task=e.target.closest('[data-remove-task]');
  if(ongoing){if(!confirm('Remove this ongoing activity from the working copy?'))return;data.ongoing_tasks.splice(Number(ongoing.dataset.removeOngoing),1);changed();renderOngoing()}
  if(task){if(!confirm('Remove this additional task from the working copy?'))return;data.additional_tasks.splice(Number(task.dataset.removeTask),1);changed();renderTasks()}
});
$('calendar').addEventListener('click',e=>{if(busy)return;const event=e.target.closest('[data-event]'),day=e.target.closest('[data-day]');if(event)openEvent(Number(event.dataset.event));else if(day&&canEdit())openEvent(-1,day.dataset.day)});
$('add-event').onclick=()=>openEvent();
$('event-form').addEventListener('submit',e=>{
  e.preventDefault();if(!canEdit()||busy)return;const form=e.target,value=Object.fromEntries(new FormData(form));
  if(!value.title.trim())return;
  if(value.end_time&&value.start_time&&value.end_time<value.start_time){form.elements.end_time.setCustomValidity('End time must be after start time.');form.elements.end_time.reportValidity();return}
  form.elements.end_time.setCustomValidity('');
  if(selectedEvent>=0)data.calendar_entries[selectedEvent]=value;else data.calendar_entries.push(value);
  changed();renderCalendar();$('event-dialog').close();
});
$('event-form').elements.end_time.oninput=()=> $('event-form').elements.end_time.setCustomValidity('');
$('delete-event').onclick=()=>{if(selectedEvent<0||!confirm('Remove this calendar activity from the working copy?'))return;data.calendar_entries.splice(selectedEvent,1);changed();renderCalendar();$('event-dialog').close()};
document.querySelectorAll('[data-close]').forEach(button=>button.onclick=()=>$(button.dataset.close).close());
$('save').onclick=()=>{if(!$('dashboard-form').reportValidity())return;withBusy(async()=>{await saveDraft();message('Draft saved. The client still sees the last published version.')})};
$('publish').onclick=()=>{
  if(!$('dashboard-form').reportValidity())return;
  if(!confirm('Save and publish this dashboard for '+(data.client.brand_name||'this client')+' — '+formatMonth(data.month.reporting_month)+'? Linked client accounts will be able to view it.'))return;
  withBusy(async()=>{await saveDraft();await api('publish',{month_id:data.month.id});data=await api('load',undefined,{engagement:data.engagement.id,month:data.month.reporting_month});render();message('Published. Linked client accounts can now view this version.')});
};
$('unpublish').onclick=()=>{
  if(!confirm('Hide this published month from the client? Your working copy will remain.'))return;
  withBusy(async()=>{await api('unpublish',{month_id:data.month.id});data.publication=null;render();message('Published month withdrawn. Your draft is retained.')});
};
$('access').onclick=()=>{
  if(!data.engagement.revision){message('Save this client before managing access.',true);return}
  $('access-message').textContent='';$('access-form').reset();$('access-dialog').showModal();
};
async function changeAccess(action) {
  const form=$('access-form');if(!form.reportValidity())return;const email=form.elements.email.value.trim();
  const allBrands=form.elements.scope.value==='company';
  const target=allBrands?'all current and future brands in '+$('company-heading').textContent:data.client.brand_name;
  if(!confirm((action==='grant-access'?'Grant view-only access to ':'Remove access to ')+target+' for '+email+'?'))return;
  const buttons=form.querySelectorAll('button');buttons.forEach(b=>b.disabled=true);
  try {await api(allBrands?(action==='grant-access'?'grant-company-access':'revoke-company-access'):action,{client_id:data.client.id,company_id:clients.find(c=>c.id===selectedBrandId)?.company_id,email});$('access-message').textContent=action==='grant-access'?'View-only access granted. No invitation email was sent.':allBrands?'Company-wide access removed. Separately granted brand access is retained.':'Brand-specific access removed. Any company-wide access is retained.'}
  catch(e){$('access-message').textContent=e.message}finally{buttons.forEach(b=>b.disabled=false)}
}
$('access-form').onsubmit=e=>{e.preventDefault();changeAccess('grant-access')};$('revoke-access').onclick=()=>changeAccess('revoke-access');
function markCurrentSection(id) {
  document.querySelectorAll('#section-navigation a').forEach(link=>{const active=link.hash==='#'+id;link.classList.toggle('is-current',active);if(active)link.setAttribute('aria-current','location');else link.removeAttribute('aria-current');});
}
$('section-navigation').addEventListener('click',event=>{const link=event.target.closest('a');if(link)markCurrentSection(link.hash.slice(1));});
markCurrentSection('engagement-section');
const sectionObserver=new IntersectionObserver(entries=>{const visible=entries.filter(entry=>entry.isIntersecting).sort((a,b)=>a.boundingClientRect.top-b.boundingClientRect.top);if(visible[0])markCurrentSection(visible[0].target.id);},{rootMargin:'-5% 0px -65% 0px',threshold:0});
document.querySelectorAll('#dashboard-fields > section').forEach(section=>sectionObserver.observe(section));
window.addEventListener('beforeunload',e=>{if(dirty){e.preventDefault();e.returnValue=''}});
(async()=>{try{await enterWorkspace()}catch(e){$('login-screen').hidden=false;$('workspace').hidden=true;$('account').hidden=true;message(e.status===401?'':e.message,e.status!==401)}})();
