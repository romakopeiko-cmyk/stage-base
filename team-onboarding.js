'use strict';

const teamPermissionGroups = {
  assets:'Каталог і файли', reservations:'Бронювання',
  shows:'Шоу', warehouses:'Склади'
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
    <label class="team-choice"><input type="checkbox" name="all_${name}"><span>Усі доступні</span></label>
    ${teamChoices(name,rows,'id',selected)}</details>`;
}

function bindTeamChoices() {
  const content = modal.querySelector('.team-form');
  const summary = modal.querySelector('.team-summary');
  function update() {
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
    const scope = name=>values.has('all_'+name)?'усі доступні':String(values.getAll(name).length);
    const actions = [...content.querySelectorAll('input[name="actions"]:checked')]
      .map(input=>input.closest('label').querySelector('span').textContent);
    summary.textContent = `Дозволи: ${actions.length} · Шоу: ${scope('shows')} · Склади: ${scope('warehouses')}`;
    if (actions.length) {
      const names = document.createElement('span');
      names.className = 'team-summary-actions';
      names.textContent = actions.join(' · ');
      summary.append(names);
    }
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
  return teamScope('shows','Доступ до шоу',data.shows,member?.shows)
    + '<h3>Індивідуальні права</h3>' + teamPermissions(data.permissions,member?.actions)
    + teamScope('warehouses','Доступ до складів',data.warehouses,member?.warehouses);
}

async function renderTeamOnboarding() {
  const [data,members] = await Promise.all([take(db.rpc('stage_v1_invitation_options')),take(db.rpc('stage_v1_catalog_members'))]);
  if (page !== 'team-onboarding') return;
  const pending = data.invitations.filter(invitation=>invitation.status==='pending' && Date.parse(invitation.expires_at)>Date.now()).length;
  app.innerHTML = `<div class="stage-heading"><h1>Команда</h1>
    <button type="button" id="team-invitations">Запрошення <span class="team-count">${pending}</span></button></div>
    <p class="team-intro">Працівники та їхні права доступу.</p>
    <div class="location-search" hidden><input type="search" id="team-search" aria-label="Пошук працівника" placeholder="Ім’я, посада або пошта"></div>
    <div class="location-filters team-filters" role="group" aria-label="Статус працівника">
    <button type="button" data-team-filter="all" aria-pressed="true">${ico('people')} Усі (${members.length})</button>
    <button type="button" data-team-filter="admin" aria-pressed="false">${ico('lock')} Адміністратори</button>
    <button type="button" data-team-filter="active" aria-pressed="false">Активні</button>
    <button type="button" data-team-filter="inactive" aria-pressed="false">Деактивовані</button></div>
    <section id="team-members"></section><p class="team-note" id="team-empty" hidden>Працівників не знайдено.</p>
    <button type="button" class="full" id="team-add">${ico('people')} <strong>Запросити працівника</strong><span aria-hidden="true">›</span></button><section id="invitation-list"><h2>Запрошення</h2></section>`;
  app.querySelector('#team-add').onclick = () => onboardingForm(data);
  const add=document.querySelector('#stage-location-add');
  add.hidden=false;
  add.setAttribute('aria-label','Відкрити нове запрошення');
  add.onclick=()=>onboardingForm(data);
  app.querySelector('#team-invitations').onclick = () => app.querySelector('#invitation-list').scrollIntoView();
  const memberList = app.querySelector('#team-members');
  const search = app.querySelector('#team-search');
  const statusButtons = [...app.querySelectorAll('[data-team-filter]')];
  let filter='all';
  for (const member of members) {
    const entry = document.createElement('article');
    entry.className = 'card team-entry';
    entry.dataset.active=String(member.active);
    entry.dataset.admin=String(member.admin);
    entry.dataset.search=[member.name,member.email,member.job].join(' ').toLocaleLowerCase('uk');
    entry.innerHTML = `<div class="team-member-copy"><span class="task-avatar" aria-hidden="true">${esc(stageInitials(member.name||member.email||''))}</span><div><strong>${esc(member.name)}</strong>${member.job?'<p>'+esc(member.job)+'</p>':''}
      <p>${esc(member.email)}</p><span class="stage-pill" data-tone="${member.admin?'waiting':member.active?'doing':'blocked'}">${member.admin?'Адміністратор':member.active?'Активний':'Деактивований'}</span></div></div>
      <details class="team-member-menu"><summary aria-label="Дії працівника">${ico('more')}</summary><div class="team-actions"></div></details>`;
    const actions = entry.querySelector('.team-actions');
    if (!member.admin) addTeamAction(actions,'Права доступу',()=>editCatalogMember(member,data));
    if (member.active && ['creative_producer','executive_producer'].includes(roleCode())) {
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
      const matches=filter==='all'||(filter==='admin'?entry.dataset.admin==='true':
        (entry.dataset.active==='true')===(filter==='active'));
      entry.hidden=!entry.dataset.search.includes(query)||!matches;
      if (!entry.hidden) shown++;
    }
    app.querySelector('#team-empty').hidden=shown!==0;
    statusButtons.forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.teamFilter===filter)));
  };
  search.oninput=updateMembers;
  for (const button of statusButtons) button.onclick=()=>{filter=button.dataset.teamFilter;updateMembers();};
  updateMembers();
  const invitationList = app.querySelector('#invitation-list');
  if (!data.invitations.length) invitationList.insertAdjacentHTML('beforeend','<p class="team-note">Поки що немає запрошень.</p>');
  const labels = {pending:'Очікує прийняття',accepted:'Прийнято',expired:'Прострочено',cancelled:'Відкликано'};
  for (const invitation of data.invitations) {
    const card = document.createElement('article');
    card.className = 'card team-entry';
    const state = invitation.status === 'pending' && Date.parse(invitation.expires_at) <= Date.now() ? 'expired' : invitation.status;
    card.innerHTML = `<div><strong>${esc(invitation.email)}</strong><p class="team-note">${esc(labels[state] || state)}</p></div>
      <div class="team-actions"></div>`;
    if (invitation.status === 'pending') {
      const actions = card.querySelector('.team-actions');
      addTeamAction(actions,'Надіслати повторно',()=>retryTeamInvitation(invitation));
      addTeamAction(actions,'Відкликати',()=>form('Відкликати запрошення', '<p>' + esc(invitation.email) + '</p>', async () => {
        try { await take(db.rpc('stage_v1_cancel_invitation',{p_id:invitation.id})); return true; }
        catch (error) { fail(error); return false; }
      }));
    }
    invitationList.append(card);
  }
}

function addTeamAction(container,label,action) {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = label;
  button.onclick = action;
  container.append(button);
}

async function sendTeamInvitation(body) {
  return take(db.functions.invoke('stage-v1-invite',{body}));
}

async function inviteError(error) {
  return await error.context?.json?.().catch(() => null) || {message:'Не вдалося надіслати запрошення. Спробуйте пізніше.'};
}

function retryTeamInvitation(invitation) {
  form('Повторне надсилання',`<p>${esc(invitation.email)}</p><p class="team-error" role="alert"></p>`,async()=>{
    try {
      const result = await sendTeamInvitation({invitation_id:invitation.id});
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
  form('Запросити працівника',`<div class="team-form">
    <div class="team-fields">
      <label>Ім’я та прізвище<input name="name" autocomplete="name" maxlength="120" required></label>
      <label>Електронна пошта<input name="email" type="email" autocomplete="email" required></label>
      <label>Посада<input name="job" maxlength="120"></label>
      <label>Телефон<input name="phone" type="tel" autocomplete="tel" maxlength="40"></label>
    </div>
    ${teamScopes(data)}
    <p class="team-note">Адміністративний доступ керується окремо після реєстрації.</p>
    </div><p class="team-summary" aria-live="polite"></p><p class="team-error" role="alert"></p>
    <button class="full" type="button" id="team-open-saved" hidden>Перейти до запрошень</button>`, async values => {
    const submit = modal.querySelector('[type=submit]');
    const cancel = modal.querySelector('.stage-form-actions [type=button]');
    const back = modal.querySelector('.stage-inner-header button');
    const keepOpen = event => event.preventDefault();
    cancel.disabled = back.disabled = true;
    modal.addEventListener('cancel',keepOpen);
    submit.textContent = 'Надсилаємо…';
    try {
      const result = await sendTeamInvitation({
        name:values.get('name'),email:values.get('email'),job:values.get('job'),phone:values.get('phone'),
        actions:values.getAll('actions'),shows:values.has('all_shows')?null:values.getAll('shows'),
        warehouses:values.has('all_warehouses')?null:values.getAll('warehouses')
      });
      toast(result.message);
      return true;
    } catch(error) {
      const response = await inviteError(error);
      modal.querySelector('.team-error').textContent = response.message;
      if (response.code === 'invitation_saved') {
        const next = modal.querySelector('#team-open-saved');
        submit.hidden = true;
        next.hidden = false;
        next.onclick = async () => {
          modal.close();
          try {
            await renderTeamOnboarding();
            if (page === 'team-onboarding') app.querySelector('#invitation-list').scrollIntoView();
          } catch (error) { fail(error); }
        };
      }
      return false;
    } finally {
      cancel.disabled = back.disabled = false;
      modal.removeEventListener('cancel',keepOpen);
      submit.textContent = 'Надіслати запрошення';
    }
  },true);
  modal.querySelector('[type=submit]').textContent = 'Надіслати запрошення';
  bindTeamChoices();
}

function editCatalogMember(member,data) {
  form('Права доступу',`<div class="team-form">
    <label>Посада<input name="job" maxlength="120" value="${esc(member.job ?? '')}"></label>
    <label class="team-choice"><input type="checkbox" name="active" ${member.active?'checked':''}><span>Активний профіль</span></label>
    ${teamScopes(data,member)}
    </div><p class="team-summary" aria-live="polite"></p>`, async values=>{
    try {
      await take(db.rpc('stage_v1_save_catalog_member',{
        p_member:member.id,p_job:values.get('job'),p_active:values.has('active'),
        p_actions:values.getAll('actions'),
        p_shows:values.has('all_shows')?data.shows.map(show=>show.id):values.getAll('shows'),
        p_warehouses:values.has('all_warehouses')?data.warehouses.map(warehouse=>warehouse.id):values.getAll('warehouses')
      }));
      toast('Права доступу збережено.');
      return true;
    } catch(error) {fail(error);return false;}
  },true);
  bindTeamChoices();
}
