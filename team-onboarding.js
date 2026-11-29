'use strict';

const teamPermissionGroups = {
  assets:'Каталог і файли', reservations:'Бронювання',
  shows:'Шоу', warehouses:'Склади', inventory:'Інвентаризація', repairs:'Ремонти', inspections:'Перевірки майна'
};

function teamChoices(name,rows,key,selected = []) {
  return rows.map(row=>`<label class="team-choice"><input type="checkbox" name="${name}" value="${esc(row[key])}"
    ${selected.includes(row[key])?'checked':''}><span>${esc(row.name)}</span></label>`).join('')
    || '<p class="team-note">Немає доступних варіантів</p>';
}

function teamPermissions(permissions,selected) {
  const groups = new Map();
  for (const permission of permissions) {
    const module = permission.code.split('.')[0];
    const title = teamPermissionGroups[module] || 'Інші дозволи';
    if (!groups.has(title)) groups.set(title,[]);
    groups.get(title).push(permission);
  }
  return Array.from(groups,([title,items])=>`<details class="team-group" data-permissions>
    <summary>${title}<span class="team-count"></span></summary>
    <button type="button" class="team-select-all">Вибрати всі</button>
    ${teamChoices('actions',items,'code',selected)}</details>`).join('')
    || '<p class="team-note">Немає дозволів, доступних для делегування.</p>';
}

function teamScope(name,title,rows,selected) {
  const all=Boolean(rows.length && selected && rows.every(row=>selected.includes(row.id)));
  return `<details class="team-group" data-scope="${name}">
    <summary>${title}<span class="team-count"></span></summary>
    <label class="team-choice"><input type="checkbox" name="all_${name}" ${all?'checked':''}><span>Усі доступні</span></label>
    ${teamChoices(name,rows,'id',selected)}</details>`;
}

function bindTeamChoices() {
  const content = modal.querySelector('.team-form');
  const summary = modal.querySelector('.team-summary');
  const individual=content.querySelector('[data-individual]');
  const applyMode=()=>{const full=content.querySelector('[name=access_mode]:checked').value==='full';individual.hidden=full;
    content.querySelectorAll('[data-scope]').forEach(scope=>{scope.hidden=full;});};
  for(const group of content.querySelectorAll('[data-scope]')){
    const name=group.dataset.scope;
    const toggle=group.querySelector('input[name="all_'+name+'"]');
    const choices=[...group.querySelectorAll('input[name="'+name+'"]')];
    let selected=choices.map(input=>input.checked);
    toggle.addEventListener('change',()=>{
      if(toggle.checked) selected=choices.map(input=>input.checked);
      choices.forEach((input,index)=>{input.checked=toggle.checked||selected[index];});
    });
  }
  function update() {
    applyMode();
    for (const group of content.querySelectorAll('details[data-permissions],details[data-scope]')) {
      const name = group.dataset.scope || 'actions';
      const choices = [...group.querySelectorAll(`input[name="${name}"]`)];
      const all = group.querySelector(`input[name="all_${name}"]`)?.checked;
      const count = choices.filter(input=>input.checked).length;
      choices.forEach(input=>{input.disabled=Boolean(all);});
      group.querySelector('.team-count').textContent = all?'Усі доступні':`${count} / ${choices.length}`;
      const button = group.querySelector('.team-select-all');
      if (button) button.textContent = count===choices.length?'Зняти всі':'Вибрати всі';
    }
    const values = new FormData(content.closest('form'));
    const scope = name=>values.get('access_mode')==='full'||values.has('all_'+name)?'усі доступні':String(values.getAll(name).length);
    const actions=values.getAll('actions');
    const permission=values.get('access_mode')==='full'?'Повний доступ':('Дозволи '+actions.length);
    summary.textContent = `${permission} · Шоу ${scope('shows')} · Склади ${scope('warehouses')}${values.has('admin')?' · Адміністратор':''}`;
  }
  for (const button of content.querySelectorAll('.team-select-all')) {
    button.onclick = () => {
      const choices = [...button.closest('details').querySelectorAll('input[name="actions"]')];
      const checked = choices.some(input=>!input.checked);
      choices.forEach(input=>{input.checked=checked;});
      update();
    };
  }
  content.addEventListener('change',update);
  update();
}

function teamScopes(data,member) {
  return `<fieldset class="team-access-mode"><legend>Права доступу</legend>
    <label class="team-choice"><input type="radio" name="access_mode" value="full"> Повний доступ</label>
    <label class="team-choice"><input type="radio" name="access_mode" value="individual" checked> Індивідуальні права</label>
    <small>Повний доступ охоплює всі дозволи, які ви можете делегувати.</small></fieldset>
    <div data-individual>${teamPermissions(data.permissions,member?.actions)}</div>`
    +teamScope('shows','Доступ до шоу',data.shows,member?.shows)
    +teamScope('warehouses','Доступ до складів',data.warehouses,member?.warehouses);
}

function invitationState(record){
  if(record.archived_at) return 'archived';
  if(record.status==='pending' && Date.parse(record.expires_at)<=Date.now()) return 'expired';
  return record.status;
}

let teamTab='members', teamFilter='all', teamQuery='';

async function loadProfileTeamSummary(){
  const section=app.querySelector('#profile-admin');
  try{
    const [details,people]=await Promise.all([take(db.rpc('stage_v1_invitation_options')),take(db.rpc('stage_v1_catalog_members'))]);
    if(!section?.isConnected) return;
    section.querySelector('#profile-team-count').textContent=
      'Працівники '+people.filter(member=>!member.removed).length+
      ' · Активні запрошення '+details.invitations.filter(invite=>invitationState(invite)==='pending').length;
    section.hidden=false;
    app.querySelector('#profile-admin-label').hidden=false;
  }catch{}
}

async function renderTeamOnboarding() {
  const [data,members] = await Promise.all([take(db.rpc('stage_v1_invitation_options')),take(db.rpc('stage_v1_catalog_members'))]);
  if (page !== 'team-onboarding') return;
  const pending = data.invitations.filter(invitation=>invitationState(invitation)==='pending').length;
  app.innerHTML = `<div class="stage-heading"><h1>Команда</h1>
    <button type="button" class="primary" id="team-add" aria-label="Запросити працівника">+ Запросити</button></div>
    <div class="location-search"><input type="search" id="team-search" aria-label="Пошук працівника" placeholder="Ім’я, посада або пошта" value="${esc(teamQuery)}"></div>
    <div class="team-tabs" role="group" aria-label="Розділи команди"><button type="button" data-team-tab="members">Працівники</button><button type="button" data-team-tab="invites">Запрошення <span class="team-count">${pending}</span></button></div>
    <div id="team-panel-members">
    <div class="location-filters team-filters" role="group" aria-label="Статус працівника">
    <button type="button" data-team-filter="all" aria-pressed="true">${ico('people')} Усі (${members.length})</button>
    <button type="button" data-team-filter="admin" aria-pressed="false">${ico('lock')} Адміністратори</button>
    <button type="button" data-team-filter="active" aria-pressed="false">Активні</button>
    <button type="button" data-team-filter="inactive" aria-pressed="false">Деактивовані</button><button type="button" data-team-filter="removed" aria-pressed="false">Видалені</button></div>
    <section id="team-members"></section><p class="team-note" id="team-empty" hidden>Працівників не знайдено.</p>
    </div><section id="invitation-list"><p class="team-note" id="team-invites-empty"></p><div id="team-invite-rows"></div></section>`;
  app.querySelector('#team-add').onclick = () => onboardingForm(data);
  const add=document.querySelector('#stage-location-add');
  if(add) add.hidden=true;
  const memberList = app.querySelector('#team-members');
  const search = app.querySelector('#team-search');
  const statusButtons = [...app.querySelectorAll('[data-team-filter]')];
  let filter=teamFilter;
  for (const member of members) {
    const entry = document.createElement('article');
    entry.className = 'card team-entry';
    entry.dataset.active=String(member.active);
    entry.dataset.admin=String(member.admin);
    entry.dataset.removed=String(Boolean(member.removed));
    entry.dataset.search=[member.name,member.email,member.job].join(' ').toLocaleLowerCase('uk');
    entry.innerHTML = `<div class="team-member-copy"><span class="task-avatar" aria-hidden="true">${esc(stageInitials(member.name||member.email||''))}</span><div><strong>${esc(member.name)}</strong>${member.job?'<p>'+esc(member.job)+'</p>':''}
      <p>${esc(member.email)}</p><span class="stage-pill" data-tone="${member.admin?'waiting':member.active?'doing':'blocked'}">${member.removed?'Видалений':member.active?'Активний':'Деактивований'}</span>${member.admin?'<span class="stage-pill" data-tone="waiting">Адміністратор</span>':''}</div></div>
      <details class="team-member-menu"><summary aria-label="Дії працівника">${ico('more')}</summary><div class="team-actions"></div></details>`;
    const actions = entry.querySelector('.team-actions');
    addTeamAction(actions,'Переглянути профіль',()=>viewTeamPerson(member));
    if(member.editable && !member.removed){
      addTeamAction(actions,'Редагувати',()=>editTeamPerson(member));
      addTeamAction(actions,'Права доступу',()=>editCatalogMember(member,data));
      addTeamAction(actions,member.active?'Деактивувати':'Активувати',()=>changeTeamMemberState(member,member.active?'inactive':'active'));
      if(data.permanent_deletion) addTeamAction(actions,'Остаточно видалити',()=>deleteTeamPerson(member));
    }
    if(member.editable && member.removed){
      addTeamAction(actions,'Відновити',()=>changeTeamMemberState(member,'active'));
      if(data.permanent_deletion) addTeamAction(actions,'Остаточно видалити',()=>deleteTeamPerson(member));
    }
    if(member.editable && member.id!==me.id && me.catalogPermissions?.['team.manage']){
      const recipients=members.filter(row=>row.editable && row.active && !row.removed && row.id!==member.id);
      if(recipients.length) addTeamAction(actions,'Передати активні завдання',()=>transferTeamTasks(member,recipients));
    }
    if (member.editable && member.active && data.can_delegate_admin) {
      const title = member.admin?'Відкликати адміністративний доступ':'Надати адміністративний доступ';
      addTeamAction(actions,title,()=>form(title,`<p>${esc(member.name)}</p>`,async()=>{
        try {
          await take(db.rpc('stage_v1_set_catalog_admin',{p_member:member.id,p_admin:!member.admin}));
          return true;
        } catch(error) {fail(error);return false;}
      }));
    }
    if (!actions.children.length) entry.querySelector('.team-member-menu').remove();
    memberList.append(entry);
  }
  const updateMembers=()=>{
    const query=search.value.trim().toLocaleLowerCase('uk');
    let shown=0;
    for (const entry of memberList.children) {
      const matches=filter==='removed'?entry.dataset.removed==='true':entry.dataset.removed!=='true'
        && (filter==='all'||(filter==='admin'?entry.dataset.admin==='true':
        (entry.dataset.active==='true')===(filter==='active')));
      entry.hidden=!entry.dataset.search.includes(query)||!matches;
      if (!entry.hidden) shown++;
    }
    app.querySelector('#team-empty').hidden=shown!==0;
    statusButtons.forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.teamFilter===filter)));
  };
  for (const button of statusButtons) button.onclick=()=>{filter=teamFilter=button.dataset.teamFilter;updateMembers();};
  updateMembers();
  const invitationList=app.querySelector('#team-invite-rows');
  const states={accepted:'Прийнято',expired:'Прострочено',cancelled:'Відкликано',archived:'Приховано з основного списку'};
  const deliveries={not_sent:'Не надіслано',sending:'Надсилаємо',sent:'Надіслано',failed:'Помилка надсилання'};
  const reasons={rate_limit:'Вичерпано ліміт пошти Supabase',already_registered:'Адреса вже зареєстрована в Auth',
    address_restricted:'Поштова служба обмежила адресу',mail_unavailable:'Перевірте налаштування SMTP'};
  const drawInvitations=()=>{
    invitationList.replaceChildren();
    for(const record of data.invitations){
      const state=invitationState(record);
      if(record.archived_at || ![record.name,record.job,record.email].join(' ').toLocaleLowerCase('uk').includes(teamQuery.trim().toLocaleLowerCase('uk'))) continue;
      const card=document.createElement('article');
      card.className='card team-entry';
      const label=state==='pending'?(deliveries[record.delivery_state]||'Стан надсилання невідомий'):states[state];
      const detail=state==='pending'&&record.delivery_state==='sent'?'Очікує прийняття':reasons[record.delivery_error];
      const date=record.created_at?new Date(record.created_at).toLocaleDateString('uk-UA'):'';
      card.innerHTML=`<div><strong>${esc(record.name||record.email)}</strong>${record.job?`<p>${esc(record.job)}</p>`:''}
        ${record.name?`<p>${esc(record.email)}</p>`:''}<p class="team-note">${esc(date)}${date?' · ':''}${esc(label)}${detail?' · '+esc(detail):''}</p></div>
        <details class="team-member-menu"><summary aria-label="Дії запрошення">${ico('more')}</summary><div class="team-actions"></div></details>`;
      const actions=card.querySelector('.team-actions');
      if(record.status==='pending' && !record.archived_at){
        addTeamAction(actions,'Надіслати повторно',()=>retryTeamInvitation(record));
        addTeamAction(actions,'Відкликати',()=>archiveTeamInvitation(record,false));
      }
      if(!record.archived_at) addTeamAction(actions,'Видалити',()=>archiveTeamInvitation(record,true));
      invitationList.append(card);
    }
    app.querySelector('#team-invites-empty').textContent=invitationList.children.length?'':'Запрошень не знайдено.';
  };
  const tabs=[...app.querySelectorAll('[data-team-tab]')];
  const drawTab=()=>{
    const invitations=teamTab==='invites';
    app.querySelector('#team-panel-members').hidden=invitations;
    app.querySelector('#invitation-list').hidden=!invitations;
    search.setAttribute('aria-label',invitations?'Пошук запрошення':'Пошук працівника');
    tabs.forEach(tab=>tab.setAttribute('aria-pressed',String(tab.dataset.teamTab===teamTab)));
    if(invitations) drawInvitations(); else updateMembers();
  };
  tabs.forEach(tab=>tab.onclick=()=>{teamTab=tab.dataset.teamTab;drawTab();});
  search.oninput=()=>{teamQuery=search.value;drawTab();};
  drawTab();
  if(teamScroll && page==='team-onboarding') requestAnimationFrame(()=>scrollTo(0,teamScroll));
}

function addTeamAction(container,label,action) {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = label;
  button.onclick = action;
  container.append(button);
}

async function sendTeamInvitation(body) {
  return take(db.functions.invoke('stage-v2-invite',{body}));
}

async function inviteError(error) {
  return await error.context?.json?.().catch(() => null) || {message:'Не вдалося надіслати запрошення. Спробуйте пізніше.'};
}

function retryTeamInvitation(invitation) {
  form('Повторне надсилання',`<p>${esc(invitation.email)}</p><p class="team-error" role="alert"></p>`,async()=>{
    try {
      const result = await sendTeamInvitation({invitation_id:invitation.id});
      teamTab='invites';
      toast(result.message);
      return true;
    } catch (error) {
      modal.querySelector('.team-error').textContent = (await inviteError(error)).message;
      return false;
    }
  },true);
  modal.querySelector('[type=submit]').textContent = 'Надіслати повторно';
}

function onboardingForm(data) {
  let savedId;
  form('Запросити працівника',`<div class="team-form">
    <div class="team-fields">
      <label>Ім’я та прізвище<input name="name" autocomplete="name" maxlength="120" required></label>
      <label>Електронна пошта<input name="email" type="email" autocomplete="email" required></label>
      <label>Посада<input name="job" maxlength="120"></label>
      <label>Телефон<input name="phone" type="tel" autocomplete="tel" maxlength="40"></label>
    </div>
    ${teamScopes(data)}
    ${data.can_delegate_admin?'<label class="team-choice"><input type="checkbox" name="admin"> Адміністратор</label>':''}
    </div><p class="team-summary" aria-live="polite"></p><p class="team-error" role="alert"></p>
`, async values => {
    const submit = modal.querySelector('[type=submit]');
    const cancel = modal.querySelector('.stage-form-actions [type=button]');
    const back = modal.querySelector('.stage-inner-header button');
    const keepOpen = event => event.preventDefault();
    cancel.disabled = back.disabled = true;
    modal.addEventListener('cancel',keepOpen);
    submit.textContent = 'Надсилаємо…';
    try {
      const result = await sendTeamInvitation(savedId?{invitation_id:savedId}:{
        full_access:values.get('access_mode')==='full',admin:values.has('admin'),
        name:values.get('name'),email:values.get('email'),job:values.get('job'),phone:values.get('phone'),
        actions:values.getAll('actions'),shows:values.get('access_mode')==='full'||values.has('all_shows')?null:values.getAll('shows'),
        warehouses:values.get('access_mode')==='full'||values.has('all_warehouses')?null:values.getAll('warehouses')
      });
      teamTab='invites';
      toast(result.message);
      return true;
    } catch(error) {
      const response = await inviteError(error);
      modal.querySelector('.team-error').textContent = response.message;
      if (response.code==='invitation_saved' && response.invitation_id) {
        savedId=response.invitation_id;
        for(const field of modal.querySelectorAll('.team-form input')) field.disabled=true;
      }
      return false;
    } finally {
      cancel.disabled = back.disabled = false;
      modal.removeEventListener('cancel',keepOpen);
      submit.textContent = savedId?'Надіслати повторно':'Надіслати запрошення';
    }
  },true);
  modal.querySelector('[type=submit]').textContent = 'Надіслати запрошення';
  bindTeamChoices();
}

function editCatalogMember(member,data) {
  form('Права доступу',`<div class="team-form">
    <label>Посада<input name="job" maxlength="120" value="${esc(member.job ?? '')}"></label>
    ${teamScopes(data,member)}
    </div><p class="team-summary" aria-live="polite"></p>`, async values=>{
    try {
      await take(db.rpc('stage_v1_save_catalog_member',{
        p_member:member.id,p_job:values.get('job'),p_active:member.active,
        p_actions:values.get('access_mode')==='full'?data.permissions.map(permission=>permission.code):values.getAll('actions'),
        p_shows:values.get('access_mode')==='full'||values.has('all_shows')?data.shows.map(show=>show.id):values.getAll('shows'),
        p_warehouses:values.get('access_mode')==='full'||values.has('all_warehouses')?data.warehouses.map(warehouse=>warehouse.id):values.getAll('warehouses')
      }));
      toast('Права доступу збережено.');
      return true;
    } catch(error) {fail(error);return false;}
  },true);
  bindTeamChoices();
}

function archiveTeamInvitation(record,hide) {
  form(hide?'Остаточно видалити запрошення':'Відкликати запрошення',
    `<p>${esc(record.email)}</p>${record.status==='pending'?'<p>Працівник втратить можливість зареєструватися за цим посиланням.</p>':''}`,async()=>{
      try{
        await take(hide?db.rpc('stage_v3_delete_invitation',{p_invitation:record.id})
          :db.rpc('stage_v2_archive_invitation',{p_id:record.id,p_hide:false}));
        return true;
      }
      catch(error){fail(error);return false;}
  });
}

function editTeamPerson(member) {
  const own=member.id===me.id;
  form('Редагувати профіль',`<div class="team-form team-fields">
    <label>Ім’я та прізвище<input name="name" autocomplete="name" maxlength="120" value="${esc(member.name)}" required></label>
    <label>Телефон<input name="phone" type="tel" maxlength="40" value="${esc(member.phone)}"></label>
    ${own?'':`<label>Посада<input name="job" maxlength="120" value="${esc(member.job)}"></label>`}
    <label>Електронна пошта<input type="email" value="${esc(member.email)}" readonly></label></div>`,async values=>{
    try{
      await take(db.rpc('stage_v2_edit_person',{p_member:member.id,p_name:values.get('name'),
        p_phone:values.get('phone'),p_job:own?null:values.get('job')}));
      if(own){me.full_name=values.get('name').trim();me.contact_phone=values.get('phone').trim();}
      toast('Профіль збережено.');
      return true;
    }catch(error){fail(error);return false;}
  },true);
}

function editOwnTeamProfile() {
  editTeamPerson({id:me.id,name:me.full_name,email:me.email,phone:me.contact_phone});
}

function changeTeamMemberState(member,state) {
  const title={active:'Відновити доступ',inactive:'Деактивувати працівника',removed:'Видалити з команди'}[state];
  form(title,`<p>${esc(member.name)}</p>${state==='removed'?'<p>Доступ припиниться. Завдання та історія збережуться.</p>':''}`,async()=>{
    try{await take(db.rpc('stage_v2_member_state',{p_member:member.id,p_state:state}));return true;}
    catch(error){fail(error);return false;}
  });
}

function transferTeamTasks(member,recipients) {
  form('Передати активні завдання',`<p>${esc(member.name)}</p><label>Новий виконавець
    <select name="recipient" required><option value="">Виберіть працівника</option>
    ${recipients.map(row=>`<option value="${esc(row.id)}">${esc(row.name)} · ${esc(row.email)}</option>`).join('')}</select></label>
    <p>Передаються незавершені завдання в доступних шоу. Складські перевірки залишаються у складському процесі.</p>`,async values=>{
    try{
      const moved=await take(db.rpc('stage_v2_transfer_tasks',{p_member:member.id,p_recipient:values.get('recipient')}));
      toast('Передано завдань: '+moved);
      return true;
    }catch(error){fail(error);return false;}
  });
}

function viewTeamPerson(person){
  modal.classList.remove('stage-form-page');
  modal.innerHTML=`<h2>${esc(person.name)}</h2><dl class="team-profile-data">
    <dt>Посада</dt><dd>${esc(person.job||person.role||'Не вказано')}</dd><dt>Email</dt><dd>${esc(person.email)}</dd>
    <dt>Телефон</dt><dd>${esc(person.phone||'Не вказано')}</dd></dl><button class="full" type="button" data-close>Закрити</button>`;
  modal.querySelector('[data-close]').onclick=()=>modal.close();
  modal.showModal();
}

async function deleteTeamPerson(person){
  try{
    const blockers=await take(db.rpc('stage_v3_member_dependencies',{p_member:person.id}));
    if(page!=='team-onboarding'||modal.open) return;
    if(Object.keys(blockers).length){
      const tasks=blockers['stage_tasks.owner_id'];
      const assets=blockers['assets.responsible_id'];
      const message=[tasks?'Завдання: '+tasks:'',assets?'Майно під відповідальністю: '+assets:''].filter(Boolean).join(' · ');
      form('Є робочі зв’язки',`<p>${esc(person.name)}</p><p>${esc(message)}</p><p>Передайте активні завдання через меню працівника та відповідальність за майно через складський процес. Записи історії збережено.</p>`,async()=>true);
      modal.querySelector('[type=submit]').textContent='Гаразд';
      return;
    }
    form('Остаточне видалення',`<p>${esc(person.name)}</p><p>Обліковий запис, профіль і дозволи буде видалено. Дію неможливо скасувати.</p>`,async()=>{
      try{await take(db.rpc('stage_v3_delete_member',{p_member:person.id}));toast('Працівника видалено.');return true;}
      catch(e){fail(e);return false;}
    });
    modal.querySelector('[type=submit]').textContent='Остаточно видалити';
  }catch(error){fail(error);}
}
