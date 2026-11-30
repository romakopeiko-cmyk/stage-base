'use strict';

const teamPermissionGroups = {
  tasks:'Завдання', assets:'Каталог і файли', reservations:'Бронювання',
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
  return `<details class="team-group" data-scope="${name}">
    <summary>${title}<span class="team-count"></span></summary>
    <label class="team-choice"><input type="checkbox" name="all_${name}" ${rows.length?'':'disabled'}><span>Усі доступні</span></label>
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
  app.innerHTML='<div class="stage-heading"><h1>Команда</h1></div><p class="team-note" role="status">Завантаження…</p>';
  const target=app.firstElementChild;
  let data,members;
  try {
    [data,members] = await Promise.all([take(db.rpc('stage_v1_invitation_options')),take(db.rpc('stage_v1_catalog_members'))]);
  } catch(error) {
    if(!target.isConnected) return;
    app.innerHTML='<h1>Команда</h1><p class="team-error" role="alert"></p><button type="button">Спробувати ще раз</button>';
    app.querySelector('[role=alert]').textContent=teamErrorMessage(error);
    app.querySelector('button').onclick=renderTeamOnboarding;
    return;
  }
  if (!target.isConnected || page !== 'team-onboarding') return;
  const pending = data.invitations.filter(invitation=>invitationState(invitation)==='pending').length;
  app.innerHTML = `<div class="stage-heading"><h1>Команда</h1>
    <button type="button" class="primary" id="team-add" aria-label="Запросити працівника">${ico('plus')}<span>Запросити</span></button></div>
    <div class="location-search"><input type="search" id="team-search" aria-label="Пошук працівника" placeholder="Ім’я, посада або пошта" value="${esc(teamQuery)}"></div>
    <div class="team-tabs" role="group" aria-label="Розділи команди"><button type="button" data-team-tab="members">Працівники</button><button type="button" data-team-tab="invites">Запрошення <span class="team-count">${pending}</span></button></div>
    <div id="team-panel-members">
    <div class="location-filters team-filters" role="group" aria-label="Статус працівника">
    <button type="button" data-team-filter="all" aria-pressed="true">${ico('people')} Усі (${members.filter(member=>!member.removed).length})</button>
    <button type="button" data-team-filter="admin" aria-pressed="false">${ico('lock')} Адміністратори</button>
    <button type="button" data-team-filter="active" aria-pressed="false">Активні</button>
    <button type="button" data-team-filter="inactive" aria-pressed="false">Деактивовані</button><button type="button" data-team-filter="removed" aria-pressed="false">Видалені</button></div>
    <section id="team-members"></section><p class="team-note" id="team-empty" hidden>Працівників не знайдено.</p>
    </div><section id="invitation-list"><div class="team-archive-control"><label><input id="team-show-archive" type="checkbox"> Архів запрошень</label></div><p class="team-note" id="team-invites-empty"></p><div id="team-invite-rows"></div></section>`;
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
      <button type="button" class="team-member-menu" aria-label="Дії працівника" aria-haspopup="dialog">${ico('more')}</button>`;
    const actions = document.createElement('div');
    actions.className='team-actions';
    addTeamAction(actions,'Переглянути профіль',()=>viewTeamPerson(member));
    if(member.editable && !member.removed){
      addTeamAction(actions,'Редагувати',()=>editTeamPerson(member));
      addTeamAction(actions,'Права доступу',()=>editCatalogMember(member,data));
      addTeamAction(actions,member.active?'Деактивувати':'Активувати',()=>changeTeamMemberState(member,member.active?'inactive':'active'),member.active);
      addTeamAction(actions,'Прибрати з команди',()=>changeTeamMemberState(member,'removed'),true);
    }
    if(member.editable && member.removed){
      addTeamAction(actions,'Відновити',()=>changeTeamMemberState(member,'active'));
    }
    if(member.editable && member.id!==me.id && me.catalogPermissions?.['team.manage']){
      const recipients=members.filter(row=>row.editable && row.active && !row.removed && row.id!==member.id);
      if(recipients.length) addTeamAction(actions,'Передати активні завдання',()=>transferTeamTasks(member,recipients));
    }
    if (member.editable && member.active && data.can_delegate_admin) {
      addTeamAction(actions,teamAdminActionLabel(member),()=>editMemberAdmin(member),member.admin);
    }
    entry.querySelector('.team-member-menu').onclick=()=>openTeamActions(member.name,actions);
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
  const archive=app.querySelector('#team-show-archive');
  const drawInvitations=()=>{
    invitationList.replaceChildren();
    for(const record of data.invitations){
      const state=invitationState(record);
      if(Boolean(record.archived_at)!==archive.checked || ![record.name,record.job,record.email].join(' ').toLocaleLowerCase('uk').includes(teamQuery.trim().toLocaleLowerCase('uk'))) continue;
      const card=document.createElement('article');
      card.className='card team-entry';
      const label=state==='pending'?(deliveries[record.delivery_state]||'Стан надсилання невідомий'):states[state];
      const detail=state==='pending'&&record.delivery_state==='sent'?'Очікує прийняття':reasons[record.delivery_error];
      const date=record.created_at?new Date(record.created_at).toLocaleDateString('uk-UA'):'';
      card.innerHTML=`<div><strong>${esc(record.name||record.email)}</strong>${record.job?`<p>${esc(record.job)}</p>`:''}
        ${record.name?`<p>${esc(record.email)}</p>`:''}<p class="team-note">${esc(date)}${date?' · ':''}${esc(label)}${detail?' · '+esc(detail):''}</p></div>
        <button type="button" class="team-member-menu" aria-label="Дії запрошення" aria-haspopup="dialog">${ico('more')}</button>`;
      const actions=document.createElement('div');
      actions.className='team-actions';
      if(record.status==='pending' && !record.archived_at){
        addTeamAction(actions,'Надіслати повторно',()=>retryTeamInvitation(record));
        addTeamAction(actions,'Відкликати',()=>archiveTeamInvitation(record,false),true);
      }
      if(!record.archived_at) addTeamAction(actions,'Прибрати зі списку',()=>archiveTeamInvitation(record,true),true);
      const menu=card.querySelector('.team-member-menu');
      if(actions.childElementCount) menu.onclick=()=>openTeamActions(record.name||record.email,actions);
      else menu.remove();
      invitationList.append(card);
    }
    app.querySelector('#team-invites-empty').textContent=invitationList.children.length?'':'Запрошень не знайдено.';
  };
  archive.onchange=drawInvitations;
  const tabs=[...app.querySelectorAll('[data-team-tab]')];
  const drawTab=()=>{
    const invitations=teamTab==='invites';
    app.querySelector('#team-panel-members').hidden=invitations;
    app.querySelector('#invitation-list').hidden=!invitations;
    search.setAttribute('aria-label',invitations?'Пошук запрошення':'Пошук працівника');
    tabs.forEach(tab=>tab.setAttribute('aria-pressed',String(tab.dataset.teamTab===teamTab)));
    if(invitations) drawInvitations(); else updateMembers();
  };
  tabs.forEach(tab=>tab.onclick=()=>{
    if(teamTab===tab.dataset.teamTab) return;
    teamTab=tab.dataset.teamTab;
    renderTeamOnboarding();
  });
  search.oninput=()=>{teamQuery=search.value;drawTab();};
  drawTab();
  if(teamScroll && page==='team-onboarding') requestAnimationFrame(()=>scrollTo(0,teamScroll));
}

function openTeamActions(title,actions) {
  modal.classList.remove('stage-form-page','stage-task-page');
  catalogSheet(esc(title),'<div class="team-action-panel"></div>');
  const danger=[...actions.querySelectorAll(':scope > .team-danger')];
  const panel=modal.querySelector('.team-action-panel');
  panel.append(actions);
  if(danger.length){
    const destructive=document.createElement('div');
    destructive.className='team-actions team-destructive-actions';
    destructive.append(...danger);
    actions.append(destructive);
  }
}

function teamErrorMessage(error) {
  if(error.code==='42501') return 'Цю дію заборонено. Перевірте доступ працівника та ваші дозволи.';
  if(error.code==='23514') return 'Сервер не підтвердив адміністративні права. Оновіть список та перевірте статус.';
  if(error.code==='22023') return 'Перевірте введені дані.';
  if(error.code==='PGRST202') return 'Серверну частину ще не оновлено. Спробуйте пізніше.';
  return 'Не вдалося зберегти зміни. Перевірте з’єднання та спробуйте ще раз.';
}

function addTeamAction(container,label,action,danger=false) {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = label;
  if(danger) button.classList.add('team-danger');
  button.onclick = () => {
    modal.addEventListener('close',action,{once:true});
    modal.close();
  };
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
      <label>Посада<input name="job" maxlength="120" autocomplete="organization-title"></label>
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
        for(const field of modal.querySelectorAll('.team-form :is(input,button)')) field.disabled=true;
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

function teamAdminActionLabel(member) {
  return member.admin?'Відкликати адміністративний доступ':'Надати адміністративний доступ';
}

function editMemberAdmin(member) {
  const enable=!member.admin;
  const title=teamAdminActionLabel(member);
  form(title,`<p class="team-editor-subtitle">${esc(member.name)}</p>
    <p>${enable?'Працівник зможе запрошувати людей і керувати дозволеними йому правами команди.'
      :'Працівник втратить доступ до запрошень і керування правами команди.'}</p>
    <p class="team-note">Індивідуальні дозволи на роботу з майном, шоу та складами зберігаються.</p>
    <p class="team-error" role="alert"></p>`,async()=>{
    const feedback=modal.querySelector('.team-error');
    try {
      const saved=await take(db.rpc('stage_v4_set_member_admin',{p_member:member.id,p_admin:enable}));
      if(saved?.id!==member.id || saved.admin!==enable || saved.can_invite!==enable || saved.can_manage_permissions!==enable) {
        feedback.textContent='Сервер не підтвердив зміну. Оновіть список і перевірте статус працівника.';
        return false;
      }
      teamTab='members';
      teamFilter=enable?'admin':'all';
      toast(enable?'Адміністративний доступ надано.':'Адміністративний доступ відкликано.');
      return true;
    } catch(error) {feedback.textContent=teamErrorMessage(error);return false;}
  });
  modal.querySelector('[type=submit]').textContent=enable?'Надати доступ':'Відкликати доступ';
}

function editCatalogMember(member,data) {
  form('Права доступу',`<div class="team-form">
    <p class="team-editor-subtitle">${esc(member.name)}</p>
    <div class="team-admin-status"><strong>Адміністративний доступ</strong>
      <span class="stage-pill" data-tone="${member.admin?'waiting':'neutral'}">${member.admin?'Надано':'Не надано'}</span>
      <small>Керується окремо через меню дій працівника.</small></div>
    ${teamScopes(data,member)}
    </div><p class="team-summary" aria-live="polite"></p><p class="team-error" role="alert"></p>`, async values=>{
    try {
      const full=values.get('access_mode')==='full';
      const actions=full?data.permissions.map(permission=>permission.code):values.getAll('actions');
      const scope=(field)=>full||values.has('all_'+field)?data[field].map(row=>row.id):values.getAll(field);
      const shows=scope('shows'),warehouses=scope('warehouses');
      const saved=await take(db.rpc('stage_v3_save_member_access',{
        p_member:member.id,p_actions:actions,p_shows:shows,p_warehouses:warehouses
      }));
      const equal=(left,right)=>left.length===right.length&&left.every(value=>right.includes(value));
      if (!saved || !equal(actions,saved.actions.filter(code=>data.permissions.some(item=>item.code===code)))
        || !equal(shows,saved.shows) || !equal(warehouses,saved.warehouses)) {
        modal.querySelector('.team-error').textContent='Сервер повернув інший набір доступів. Закрийте форму й перевірте актуальні права.';
        return false;
      }
      toast('Права доступу збережено.');
      return true;
    } catch(error) {modal.querySelector('.team-error').textContent=teamErrorMessage(error);return false;}
  },true);
  bindTeamChoices();
}

function archiveTeamInvitation(record,hide) {
  form(hide?'Прибрати запрошення зі списку':'Відкликати запрошення',
    `<p>${esc(record.email)}</p>${record.status==='pending'?'<p>Працівник втратить можливість зареєструватися за цим посиланням.</p>':''}<p class="team-error" role="alert"></p>`,async()=>{
      try{
        await take(db.rpc('stage_v2_archive_invitation',{p_id:record.id,p_hide:hide}));
        return true;
      }
      catch(error){modal.querySelector('.team-error').textContent=teamErrorMessage(error);return false;}
  });
}

function editTeamPerson(member) {
  const own=member.id===me.id;
  form('Редагувати профіль',`<div class="team-form team-fields">
    <label>Ім’я та прізвище<input name="name" autocomplete="name" maxlength="120" value="${esc(member.name)}" required></label>
    <label>Телефон<input name="phone" type="tel" autocomplete="tel" maxlength="40" value="${esc(member.phone)}"></label>
    ${own?'':`<label>Посада<input name="job" maxlength="120" autocomplete="organization-title" value="${esc(member.job)}"></label>`}
    <label>Електронна пошта<input type="email" value="${esc(member.email)}" readonly></label></div><p class="team-error" role="alert"></p>`,async values=>{
    try{
      await take(db.rpc('stage_v2_edit_person',{p_member:member.id,p_name:values.get('name'),
        p_phone:values.get('phone'),p_job:own?null:values.get('job')}));
      if(own){
        me.full_name=values.get('name').trim();
        me.contact_phone=values.get('phone').trim();
        const stamp=await readProfileAccessStamp().catch(()=>null);
        if(profileMonitor&&stamp?.active) profileMonitor.stamp=stamp;
      }
      toast('Профіль збережено.');
      return true;
    }catch(error){modal.querySelector('.team-error').textContent=teamErrorMessage(error);return false;}
  },true);
}

function editOwnTeamProfile() {
  editTeamPerson({id:me.id,name:me.full_name,email:me.email,phone:me.contact_phone});
}

function changeTeamMemberState(member,state) {
  const title={active:'Відновити доступ',inactive:'Деактивувати працівника',removed:'Видалити з команди'}[state];
  form(title,`<p>${esc(member.name)}</p>${state==='removed'?'<p>Доступ припиниться. Завдання та історія збережуться.</p>':''}<p class="team-error" role="alert"></p>`,async()=>{
    try{await take(db.rpc('stage_v2_member_state',{p_member:member.id,p_state:state}));return true;}
    catch(error){modal.querySelector('.team-error').textContent=teamErrorMessage(error);return false;}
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
  modal.classList.add('stage-form-page');
  modal.setAttribute('aria-labelledby','stage-editor-title');
  modal.innerHTML=`${stageInnerHeader('Закрити профіль працівника')}<h2 id="stage-editor-title">${esc(person.name)}</h2><dl class="team-profile-data">
    <dt>Посада</dt><dd>${esc(person.job||person.role||'Не вказано')}</dd><dt>Email</dt><dd>${esc(person.email)}</dd>
    <dt>Телефон</dt><dd>${esc(person.phone||'Не вказано')}</dd></dl><button class="full" type="button" data-close>Закрити</button>`;
  modal.querySelector('[data-close]').onclick=()=>modal.close();
  modal.showModal();
  fitStageEditor();
}
