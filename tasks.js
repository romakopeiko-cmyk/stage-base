'use strict';

const taskStatuses = {
  planned: 'Заплановано', todo: 'До виконання', doing: 'В роботі',
  review: 'На перевірці', done: 'Виконано', blocked: 'Заблоковано'
};
const taskPriorities = { critical: 'Критичний', high: 'Високий', medium: 'Середній', low: 'Низький' };
const taskDate = value => value ? new Date(value).toLocaleString('uk-UA') : '';
const taskTimeLabel = value => {
  const date=new Date(value);
  const now=new Date();
  const tomorrow=dateShift(now,1);
  const day=date.toDateString()===now.toDateString()?'Сьогодні':date.toDateString()===tomorrow.toDateString()?'Завтра':
    date.toLocaleDateString('uk-UA',{day:'numeric',month:'short'});
  return day+', '+date.toLocaleTimeString('uk-UA',{hour:'2-digit',minute:'2-digit'});
};
const taskNumber = id => 'SB-' + String(id).padStart(3, '0');
let taskMode = 'active';
let taskShowFilter = '';
let taskQuickFilter = 'all';
let taskMetricFilter = '';
let taskPartyFilter = 'all';
const taskAllows = action => me?.taskRights?.['tasks.'+action] ?? action !== 'delete';
const canArchiveTask = task => taskAllows('delete') && !task.inspection_id && task.status==='done'
  && (task.owner_id===me.id || (task.assigned_by===me.id && canManageTeamTasks()));
let taskBoardScroll = 0;
let calendarMode = document.documentElement.classList.contains('stage-brand') ? 'month' : 'week';
let calendarDate = new Date();

async function readTasks() {
  const items = [];
  for (let start = 0; ; start += 100) {
    const batch = await take(db.from('stage_tasks')
      .select('id,owner_id,assigned_by,show_id,inspection_id,title,description,priority,status,starts_at,due_at,updated_at,archived_at,created_by')
      .order('due_at', { nullsFirst: false }).order('id').range(start, start + 99));
    items.push(...batch);
    if (batch.length < 100) return items;
  }
}

function taskOverdue(task) {
  return task.status !== 'done' && task.due_at && +new Date(task.due_at) < Date.now();
}

const taskNeedsReview = task => Boolean(task.assigned_by && task.assigned_by!==task.owner_id);
const taskIssuer = task => task.assigned_by || (!task.inspection_id ? task.created_by || task.owner_id : null);
const taskPartyName = (id,name) => id===me.id ? me.full_name : name || '—';
function taskParty(label,id,name){
  const text=taskPartyName(id,name);
  return `<span class="task-party"><span class="task-avatar" aria-hidden="true">${esc(text==='—'?'':stageInitials(text))}</span>
    <span><small>${label}</small><span>${esc(text)}</span></span></span>`;
}

function taskCard(task, draggable = false, statusControl = true, moveTask) {
  const card = document.createElement('article');
  card.className = 'card task-card';
  card.dataset.priority = task.priority;
  card.dataset.status = task.status;
  const open = document.createElement('button');
  open.className = 'task-card-open';
  open.innerHTML = `<span class="task-card-mark" aria-hidden="true">${task.status==='done'?ico('check'):''}</span>
    <span class="task-card-body"><span class="task-card-id"><small>${esc(taskNumber(task.id))}</small>
    <span class="task-status">${esc(taskStatuses[task.status])}</span></span><strong>${esc(task.title)}</strong>
    <span class="task-card-meta">
      <span>${ico('flag')}${esc(taskPriorities[task.priority])}</span>
      ${task.due_at ? `<span>${ico('calendar')}${esc(taskTimeLabel(task.due_at))}</span>` : ''}
      ${task.show_id?`<span>${ico('shows')}${esc(nameOf('shows',task.show_id))}</span>`:''}
      ${taskOverdue(task) ? '<span class="task-overdue">Прострочено</span>' : ''}
    </span><span class="task-party-list">
      ${taskParty('Від кого',taskIssuer(task),task.issuer_name)}
      ${taskParty('Кому',task.owner_id,task.assignee_name)}</span></span>`;
  open.onclick = () => showTaskCard(task);
  card.append(open);
  const transitions=typeof taskTransitions==='function'?taskTransitions(task):(!task.inspection_id?Object.keys(taskStatuses):[]);
  if (draggable && transitions.length) {
    if (!statusControl) {
      if(taskAllows('edit') && !taskNeedsReview(task)){
        card.draggable=true;
        card.ondragstart=event=>{
          event.dataTransfer.effectAllowed='move';
          event.dataTransfer.setData('application/x-stage-task',String(task.id));
        };
      }
      return card;
    }
    const handle=document.createElement('button');
    handle.type='button';
    handle.className='task-drag-handle';
    handle.setAttribute('aria-label','Перетягнути '+taskNumber(task.id));
    handle.tabIndex=-1;
    handle.innerHTML=ico('grip');
    handle.onpointerdown=event=>beginTaskDrag(event,task,card,handle,moveTask);
    card.append(handle);
    const status = document.createElement('select');
    status.className = 'task-status-select';
    status.setAttribute('aria-label', 'Змінити статус ' + taskNumber(task.id));
    for (const value of new Set([task.status,...transitions])) status.add(new Option(taskStatuses[value], value));
    status.value = task.status;
    status.onchange = async () => {
      status.disabled=true;
      await moveTask(task,status.value);
      if(status.isConnected){status.value=task.status;status.disabled=false;}
    };
    card.append(status);
  }
  if(!draggable && canArchiveTask(task)){
    const action=document.createElement('button');
    action.type='button';
    action.className='task-archive-action';
    action.textContent=task.archived_at?'Відновити':'Видалити';
    action.setAttribute('aria-label',action.textContent+' '+taskNumber(task.id));
    action.onclick=()=>archiveTaskForm(task);
    card.append(action);
  }
  return card;
}

function beginTaskDrag(event,task,card,handle,moveTask){
  if(event.button!==0||!event.isPrimary) return;
  const board=card.closest('.task-board');
  if(!board) return;
  const allowed=new Set(taskTransitions(task).filter(value=>value!==task.status));
  const origin={x:event.clientX,y:event.clientY};
  let x=origin.x,y=origin.y,ghost,target,frame;
  handle.setPointerCapture(event.pointerId);
  const position=()=>{
    if(!board.isConnected){finish(false);return;}
    const rect=board.getBoundingClientRect();
    const edge=55;
    if(y>=rect.top && y<=rect.bottom && x>=rect.left-12 && x<=rect.right+12){
      if(x<rect.left+edge) board.scrollLeft-=Math.ceil(Math.max(0,rect.left+edge-x)/4);
      else if(x>rect.right-edge) board.scrollLeft+=Math.ceil(Math.max(0,x-rect.right+edge)/4);
    }
    ghost.style.transform='translate('+x+'px,'+y+'px)';
    const column=document.elementFromPoint(x,y)?.closest('.task-column');
    const next=column&&board.contains(column)&&allowed.has(column.dataset.column)?column:null;
    if(next!==target){
      target?.classList.remove('task-drop-target');
      target=next;
      target?.classList.add('task-drop-target');
    }
    frame=requestAnimationFrame(position);
  };
  const onMove=move=>{
    if(move.pointerId!==event.pointerId) return;
    x=move.clientX;y=move.clientY;
    if(!ghost&&Math.hypot(x-origin.x,y-origin.y)>6){
      ghost=document.createElement('div');
      ghost.className='task-drag-preview';
      ghost.setAttribute('aria-hidden','true');
      ghost.textContent=task.title;
      document.body.append(ghost);
      card.classList.add('task-dragging');
      board.classList.add('task-board-dragging');
      frame=requestAnimationFrame(position);
    }
  };
  const cleanup=()=>{
    cancelAnimationFrame(frame);
    ghost?.remove();
    target?.classList.remove('task-drop-target');
    card.classList.remove('task-dragging');
    board.classList.remove('task-board-dragging');
    handle.removeEventListener('pointermove',onMove);
    handle.removeEventListener('pointerup',onUp);
    handle.removeEventListener('lostpointercapture',onCancel);
    handle.removeEventListener('pointercancel',onCancel);
    if(handle.hasPointerCapture(event.pointerId)) handle.releasePointerCapture(event.pointerId);
  };
  const finish=commit=>{
    const column=target?.dataset.column;
    cleanup();
    if(commit&&column) moveTask(task,column);
  };
  const onUp=up=>{
    x=up.clientX;y=up.clientY;
    if(ghost){cancelAnimationFrame(frame);position();}
    finish(true);
  };
  const onCancel=()=>finish(false);
  handle.addEventListener('pointermove',onMove);
  handle.addEventListener('pointerup',onUp);
  handle.addEventListener('pointercancel',onCancel);
  handle.addEventListener('lostpointercapture',onCancel);
}

function archiveTaskForm(task){
  if(!canArchiveTask(task)) return;
  const archive=!task.archived_at;
  const accept=()=>{
    form(archive?'Видалити виконане завдання?':'Відновити завдання?',
      `<p>${esc(task.title)}</p><p>${archive?'Завдання буде приховано. Історія, коментарі та вкладення збережуться.':'Завдання знову з’явиться у вкладці «Виконані».'}</p>
      <p class="team-error" data-archive-error role="alert"></p>`,async()=>{
      try {
        await take(db.rpc('stage_archive_task',{p_task:task.id,p_archive:archive,p_expected:task.updated_at}));
        toast(archive?'Завдання видалено.':'Завдання відновлено.');
        return true;
      } catch(error){
        modal.querySelector('[data-archive-error]').textContent=error.code==='40001'
          ?'Завдання вже змінено. Закрийте форму й оновіть список.':'Не вдалося змінити архів. Перевірте ваші права.';
        return false;
      }
    });
    modal.querySelector('[type=submit]').textContent=archive?'Видалити':'Відновити';
  };
  if(modal.open){modal.addEventListener('close',accept,{once:true});modal.close();}
  else accept();
}

async function saveTask(task, values) {
  if (!task) return take(db.from('stage_tasks').insert(values).select('id').single());
  return take(db.from('stage_tasks').update(values).eq('id', task.id)
    .eq('updated_at', task.updated_at).select('id,updated_at').single());
}

async function renderTasks() {
  const previousBoard = app.querySelector('.task-board');
  if (previousBoard) taskBoardScroll = previousBoard.scrollLeft;
  if(!taskAllows('read')){
    app.innerHTML='<div class="task-heading"><h1>Завдання</h1>'+(taskAllows('create')?'<button class="primary" id="add-task">Створити завдання</button>':'')+'</div><p>Вам недоступний перегляд завдань.</p>';
    app.querySelector('#add-task')?.addEventListener('click',()=>taskForm());
    return;
  }
  if(taskMode==='deleted'&&!taskAllows('delete')) taskMode='active';
  const modeIcons = {active:'list',board:'catalog',calendar:'calendar',archive:'check',deleted:'box'};
  const modes = { active: 'Список', board: 'Дошка', calendar: 'Календар', archive: 'Виконані' };
  if(taskAllows('delete')) modes.deleted='Видалені';
  const quickFilters = { all: 'Усі терміни', today: 'На сьогодні', overdue: 'Прострочені',
    soon: 'Найближчі', noDeadline: 'Без дедлайну' };
  const timeMatch = task => {
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    const upcoming = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 8);
    const due = task.due_at ? new Date(task.due_at) : null;
    const start = task.starts_at ? new Date(task.starts_at) : null;
    switch (taskQuickFilter) {
      case 'today': return Boolean((due && due >= today && due < tomorrow) ||
        (start && start < tomorrow && (due || start) >= today));
      case 'overdue': return taskOverdue(task);
      case 'soon': return Boolean(due && due >= tomorrow && due < upcoming);
      case 'noDeadline': return !due;
      default: return true;
    }
  };
  app.innerHTML = `
    <div class="task-heading"><h1>Завдання</h1>${taskAllows('create')?'<button class="primary" id="add-task" aria-label="Нове завдання">＋ Додати</button>':''}
    </div>
    <div class="task-views" role="group" aria-label="Вигляд завдань">
      ${Object.entries(modes).map(([value, label]) => `<button type="button" data-mode="${value}">${ico(modeIcons[value])}${label}</button>`).join('')}
    </div>
    <div class="task-quick task-party-filters" role="group" aria-label="Учасники завдань">
      <button type="button" data-party="all">Усі доступні завдання</button>
      <button type="button" data-party="mine">Поставлені мені</button>
      <button type="button" data-party="issued">Поставлені мною</button>
    </div>
    <div class="task-quick" role="group" aria-label="Терміни завдань">
      ${Object.entries(quickFilters).map(([value, label]) => `<button type="button" data-quick="${value}">${label}</button>`).join('')}
    </div>
    <details class="task-filter-panel"><summary>Фільтри <output id="task-filter-count" aria-label="Активні фільтри"></output></summary>
    <div class="task-filters">
      <label>Пошук<input type="search" id="task-query" placeholder="Назва або номер"></label>
      <label>Учасники<select id="task-scope">
        <option value="all">Усі доступні</option><option value="mine">Мої завдання</option>
        <option value="issued">Поставлені мною</option><option value="created">Створені мною</option><option value="team">Командні</option>
      </select></label>
      <label>Постановник<select id="task-issuer"><option value="">Усі</option></select></label>
      <label>Виконавець<select id="task-assignee"><option value="">Усі</option></select></label>
      <div><label for="task-show">Шоу</label><select id="task-show"><option value="">Усі доступні</option>${optionIds('shows',null,false)}</select></div>
      <label>Статус<select id="task-filter-status"><option value="">Усі</option>
        ${Object.entries(taskStatuses).map(([key, label]) => `<option value="${key}">${label}</option>`).join('')}
      </select></label>
      <label>Пріоритет<select id="task-priority"><option value="">Усі</option>
        ${Object.entries(taskPriorities).map(([key, label]) => `<option value="${key}">${label}</option>`).join('')}
      </select></label>
    </div>
    </details>
    ${document.documentElement.classList.contains('stage-brand')?'<div id="task-metrics" class="stage-metrics" aria-label="Підсумок завдань"></div>':''}
    <div id="task-results" aria-live="polite">Завантаження…</div>`;
  const results = app.querySelector('#task-results');
  const modesButtons = [...app.querySelectorAll('[data-mode]')];
  const quickRow=app.querySelector('.task-quick[aria-label="Терміни завдань"]');
  const partyButtons=[...app.querySelectorAll('[data-party]')];
  const filterPanel=app.querySelector('.task-filter-panel');
  const quickButtons = [...app.querySelectorAll('[data-quick]')];
  const query = app.querySelector('#task-query');
  const statusFilter = app.querySelector('#task-filter-status');
  const priority = app.querySelector('#task-priority');
  const scope=app.querySelector('#task-scope');
  const show=app.querySelector('#task-show');
  const issuer=app.querySelector('#task-issuer'),assignee=app.querySelector('#task-assignee');
  scope.value=taskPartyFilter;
  show.value=taskShowFilter;
  app.querySelector('#add-task')?.addEventListener('click',()=>taskForm());
  try {
    const tasks = await readTasks();
    if (!results.isConnected) return;
    if (typeof loadTaskParticipantNames==='function') await loadTaskParticipantNames(tasks);
    if (!results.isConnected) return;
    const fillParties=(select,idOf,nameOf)=>{
      const options=new Map();
      for(const task of tasks){
        const id=idOf(task);
        if(id) options.set(id,taskPartyName(id,nameOf(task)));
      }
      for(const [id,name] of [...options].sort((a,b)=>a[1].localeCompare(b[1],'uk'))) select.add(new Option(name,id));
    };
    fillParties(issuer,taskIssuer,task=>task.issuer_name);
    fillParties(assignee,task=>task.owner_id,task=>task.assignee_name);
    const metrics=app.querySelector('#task-metrics');
    const metricOptions=[
      ['active','Активні',task=>task.status!=='done'],
      ['doing','В роботі',task=>task.status==='doing'],
      ['review','На перевірці',task=>task.status==='review'],
      ['overdue','Прострочені',taskOverdue]
    ];
    const updateMetrics=()=>{
      if(!metrics) return;
      metrics.replaceChildren(...metricOptions.map(([code,label,matches])=>{
        const button=document.createElement('button');
        button.type='button';button.className='stage-section';
        button.setAttribute('aria-pressed',String(taskMetricFilter===code));
        button.innerHTML=`<small>${label}</small><strong>${tasks.filter(task=>!task.archived_at&&matches(task)).length}</strong>`;
        button.onclick=()=>{
          taskMetricFilter=taskMetricFilter===code?'':code;
          renderResults();
          metrics.querySelectorAll('button')[metricOptions.findIndex(option=>option[0]===code)]?.focus();
        };
        return button;
      }));
    };
    let changing=false;
    const moveTask=async(task,status)=>{
      if(changing||task.status===status||!taskTransitions(task).includes(status)) return;
      changing=true;
      results.setAttribute('aria-busy','true');
      try{
        const saved=await saveTask(task,{status});
        task.status=status;
        if(saved.updated_at) task.updated_at=saved.updated_at;
        if(results.isConnected) renderResults();
        toast('Статус оновлено.');
      }catch(error){
        fail(error);
        // A rejected move leaves the card at the last server-confirmed status.
      }finally{
        changing=false;
        results.removeAttribute('aria-busy');
      }
    };
    let bookings = [];
    const renderResults = () => {
      const boardPosition = results.classList.contains('task-board') ? results.scrollLeft : taskBoardScroll;
      partyButtons.forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.party===scope.value)));
      quickButtons.forEach(button => button.setAttribute('aria-pressed', String(button.dataset.quick === taskQuickFilter)));
      modesButtons.forEach(button => button.setAttribute('aria-pressed', String(button.dataset.mode === taskMode)));
      results.classList.toggle('task-board', taskMode === 'board');
      if(metrics) metrics.hidden=taskMode!=='active';
      updateMetrics();
      if(taskMode==='calendar'&&document.documentElement.classList.contains('stage-brand')){
        if(quickRow.parentElement!==filterPanel) filterPanel.querySelector('summary').after(quickRow);
      }else if(quickRow.parentElement===filterPanel){
        filterPanel.before(quickRow);
      }
      const term = query.value.trim().toLocaleLowerCase('uk');
      const count = [term, priority.value, statusFilter.value, scope.value!=='all', issuer.value, assignee.value, show.value, taskQuickFilter !== 'all',taskMode==='active'&&taskMetricFilter].filter(Boolean).length;
      const filterCount = app.querySelector('#task-filter-count');
      filterCount.textContent = count;
      filterCount.hidden = count === 0;
      const matchesScope=task=>{
        switch(scope.value){
          case 'mine': return task.owner_id===me.id;
          case 'issued': return taskIssuer(task)===me.id;
          case 'created': return task.created_by===me.id || (!task.created_by&&!task.assigned_by&&!task.inspection_id&&task.owner_id===me.id);
          case 'team': return taskNeedsReview(task) || Boolean(task.assigned_by&&(task.show_id||task.created_by&&task.created_by!==task.owner_id));
          default: return true;
        }
      };
      const metric=taskMode==='active'?metricOptions.find(option=>option[0]===taskMetricFilter)?.[2]:null;
      const filtered = tasks.filter(task => Boolean(task.archived_at)===(taskMode==='deleted') && (!metric||metric(task)) && (['archive','deleted'].includes(taskMode) ? task.status === 'done' :
        taskMode === 'board' || taskMode === 'calendar' || task.status !== 'done') && timeMatch(task) && matchesScope(task) &&
        (!show.value||task.show_id===show.value) && (!issuer.value||taskIssuer(task)===issuer.value) &&
        (!assignee.value||task.owner_id===assignee.value) &&
        (!statusFilter.value || task.status === statusFilter.value) && (!priority.value || task.priority === priority.value) &&
        [task.title, task.description, taskNumber(task.id), 'STG-' + String(task.id).padStart(4, '0')].join(' ').toLocaleLowerCase('uk').includes(term));
      results.replaceChildren();

      if (taskMode === 'board') {
        for (const [status, label] of Object.entries(taskStatuses)) {
          const section = document.createElement('section');
          section.className = 'task-column';
          const heading = document.createElement('h2');
          section.dataset.status = status;
          section.dataset.column = status;
          const matches = filtered.filter(task => task.status === status);
          heading.textContent = label + ' · ' + matches.length;
          section.append(heading);
          matches.forEach(task => section.append(taskCard(task,true,true,moveTask)));
          results.append(section);
        }
        results.scrollLeft = boardPosition;
        return;
      }
      if (taskMode === 'calendar') {
        renderTaskCalendar(results, filtered, {full:true,bookings:show.value?bookings.filter(item=>item.show_id===show.value):bookings});
        return;
      }
      filtered.forEach(task => results.append(taskCard(task)));
      if (!filtered.length) results.textContent = 'Немає завдань за цими параметрами.';
    };
    modesButtons.forEach(button => {
      button.onclick = () => { taskMode = button.dataset.mode; renderResults(); };
    });
    quickButtons.forEach(button => { button.onclick = () => {
      taskQuickFilter = button.dataset.quick;
      renderResults();
    }; });
    query.oninput = priority.onchange = statusFilter.onchange = issuer.onchange = assignee.onchange = renderResults;
    scope.onchange=()=>{taskPartyFilter=scope.value;renderResults();};
    partyButtons.forEach(button=>button.onclick=()=>{scope.value=button.dataset.party;scope.onchange();});
    show.onchange=()=>{taskShowFilter=show.value;renderResults();};
    renderResults();
    take(db.rpc('stage_list_reservations')).then(data => {
      bookings = data.reservations.filter(item => ['approved', 'issued'].includes(item.status));
      if (results.isConnected && taskMode === 'calendar') renderResults();
    }).catch(() => {
      if (results.isConnected && taskMode === 'calendar') toast('Не вдалося завантажити бронювання.');
    });
  } catch (error) {
    if (results.isConnected) results.textContent = 'Не вдалося завантажити завдання.';
    fail(error);
  }
}

function showTaskCard(task) {
  // Shared by both clients. The old Staging client keeps its existing task views.
  if (!document.documentElement.classList.contains('stage-brand')) {
    taskForm(task);
    return;
  }
  const mine=task.owner_id===me.id;
  const personal=!taskNeedsReview(task) && !task.inspection_id;
  const transitions=!task.archived_at&&typeof taskTransitions==='function'?taskTransitions(task):[];
  const canReview=taskAllows('status') && taskNeedsReview(task) && task.assigned_by===me.id && task.status==='review';
  const statuses = {doing:'doing',review:'waiting',done:'done',blocked:'blocked'};
  const status = `<span class="stage-pill" data-tone="${statuses[task.status] || ''}">${esc(taskStatuses[task.status] || '—')}</span>`;
  modal.classList.add('stage-task-page');
  modal.innerHTML = `${stageInnerHeader('Закрити завдання')}
    <section class="stage-task-hero"><div class="stage-task-meta">${status}<small>${esc(taskNumber(task.id))}</small></div>
      <h1 id="work-task-title">${esc(task.title)}</h1>
      ${task.description ? `<p>${esc(task.description)}</p>` : ''}
      <div class="stage-task-meta">${task.due_at ? `<span>${ico('calendar')}${esc(taskTimeLabel(task.due_at))}</span>` : ''}
        <span data-task-priority="${esc(task.priority)}">${ico('flag')}${esc(taskPriorities[task.priority] || '—')}</span>
        ${task.show_id?`<span>${ico('shows')}${esc(nameOf('shows',task.show_id))}</span>`:''}</div></section>
    <div class="stage-section stage-task-assignment"><div class="task-party-list">
      ${taskParty('Від кого',taskIssuer(task),task.issuer_name)}
      ${taskParty('Кому',task.owner_id,task.assignee_name)}
      ${task.created_by&&task.created_by!==taskIssuer(task)?taskParty('Автор запису',task.created_by,task.creator_name):''}
      </div></div>
    <div data-task-details></div><div data-task-assets></div><div data-task-files></div><div data-task-discussion></div><details class="stage-section"><summary>Історія змін</summary><div data-task-history aria-live="polite">Завантаження…</div></details>
    ${task.inspection_id?'<p class="notice">Строк і статус оновлюються під час перевірки майна.</p>':''}
    <div class="stage-task-actions">
      ${mine&&personal&&taskAllows('edit')&&!task.archived_at ? '<button type="button" data-task-edit>Редагувати</button>' : ''}
      ${mine&&personal&&taskAllows('status')&&task.status!=='done'&&!task.archived_at ? '<button type="button" class="primary" data-task-done>Завершити</button>' : ''}
      ${taskNeedsReview(task)&&transitions.length?`<label>Статус<select data-task-status>${transitions.map(state=>
        `<option value="${state}" ${task.status===state?'selected':''}>${esc(taskStatuses[state])}</option>`).join('')}</select></label>`:''}
      ${task.assigned_by&&(task.assigned_by===me.id||task.created_by===me.id)&&canManageTeamTasks()&&!['done','review'].includes(task.status)?'<button type="button" data-task-reassign>Змінити виконавця</button>':''}
      ${canReview?'<button type="button" class="primary" data-task-review>Перевірити результат</button>':''}
      ${canArchiveTask(task)?`<button type="button" class="task-archive-action" data-task-archive>${task.archived_at?'Відновити':'Видалити'}</button>`:''}
    </div>`;
  modal.setAttribute('aria-labelledby','work-task-title');
  modal.querySelector('[data-task-reassign]')?.addEventListener('click',()=>reassignTaskForm(task));
  modal.querySelector('[data-task-archive]')?.addEventListener('click',()=>archiveTaskForm(task));
  const panel = modal.querySelector('[data-task-history]');
  modal.addEventListener('close', () => {
    if (!modal.open || !modal.querySelector('#work-task-title')) {
      modal.classList.remove('stage-task-page');
      modal.removeAttribute('aria-labelledby');
    }
  }, {once:true});
  const edit = modal.querySelector('[data-task-edit]');
  if (edit) edit.onclick = () => {
    modal.close();
    modal.classList.remove('stage-task-page');
    modal.removeAttribute('aria-labelledby');
    taskForm(task);
  };
  const change=modal.querySelector('[data-task-status]');
  if (change) change.onchange=async()=>{
    change.disabled=true;
    try {
      await saveTask(task,{status:change.value});
      if (change.isConnected && modal.open) modal.close();
      if (page==='tasks') await renderTasks();
    } catch(error) {
      change.disabled=false;
      change.value=task.status;
      fail(error);
    }
  };
  const review=modal.querySelector('[data-task-review]');
  if(review) review.onclick=()=>{
    modal.close();
    modal.removeAttribute('aria-labelledby');
    reviewAssignedTask(task);
  };
  const done = modal.querySelector('[data-task-done]');
  if (done) done.onclick = async () => {
    done.disabled = true;
    try {
      await saveTask(task, {status:'done'});
      if (done.isConnected && modal.open) modal.close();
      if (page === 'tasks') await renderTasks();
      toast('Завдання завершено.');
    } catch (error) {
      done.disabled = false;
      fail(error);
    }
  };
  modal.showModal();
  renderTaskWorkDetails(task,modal.querySelector('[data-task-details]'),modal.querySelector('[data-task-discussion]'));
  renderTaskFiles(task,modal.querySelector('[data-task-files]'));
  renderTaskAssets(task,modal.querySelector('[data-task-assets]'));
  take(db.from('stage_task_history').select('changes,created_at,actor_id').eq('task_id',task.id)
    .order('created_at',{ascending:false}).limit(30)).then(history => {
    if (!panel.isConnected || !modal.open) return;
    panel.innerHTML = history.map(({changes,created_at,actor_id}) => {
      const before=changes?.before?.status;
      const after=changes?.after?.status;
      const author=taskPartyName(actor_id,actor_id===task.created_by?task.creator_name:null);
      const action = changes?.action==='asset_linked'?'Додано майно':!changes?.before ? (author==='—'?'Створено':'Створено · '+author)
        : before !== after ? `Статус змінено на «${taskStatuses[after] || '—'}»`
        : changes.before.owner_id!==changes.after?.owner_id?'Змінено виконавця':'Оновлено';
      return `<p>${esc(action)} <small>${esc(taskDate(created_at))}</small></p>`;
    }).join('') || '<p>Записів поки немає.</p>';
  }).catch(() => { if (panel.isConnected) panel.textContent = 'Не вдалося завантажити історію.'; });
}

async function renderTaskAssets(task, root) {
  if(!me.catalogPermissions['assets.view']) return;
  try{
    const linked=await take(db.from('stage_task_assets').select('asset_id').eq('task_id',task.id).limit(100));
    if(!root.isConnected||!modal.open||!linked.length) return;
    const available=new Map(records.map(asset=>[asset.id,asset]));
    const assets=linked.map(link=>available.get(link.asset_id)).filter(Boolean);
    if(!assets.length) return;
    root.innerHTML='<section class="stage-section"><h3>Майно</h3><div class="stage-task-assets"></div></section>';
    for(const asset of assets){
      const button=document.createElement('button');
      button.type='button';
      button.innerHTML=`${ico('box')}<span>${esc(displayAssetName(asset))}<small>${esc(asset.inventory_number)}</small></span>`;
      button.onclick=()=>{modal.close();liveDetail(asset.id);};
      root.querySelector('.stage-task-assets').append(button);
    }
  }catch(error){if(root.isConnected) fail(error)}
}

async function showTaskAssetPicker(asset){
  try{
    const items=await readTasks();
    if(page!=='detail'||active?.id!==asset.id||modal.open) return;
    const choices=taskAllows('edit')?items.filter(task=>task.owner_id===me.id&&!task.inspection_id&&task.status!=='done'
      &&(!taskNeedsReview(task)||task.status==='doing')):[];
    const options=choices.map(task=>`<option value="${esc(task.id)}">${esc(taskNumber(task.id)+' · '+task.title)}</option>`).join('');
    form('Додати майно в завдання', `<p>${esc(displayAssetName(asset))}</p>
      ${choices.length?`<label>Моє завдання<select name="task" required>${options}</select></label>`
        :'<p>Немає доступних завдань для цього майна.</p>'}
      ${taskAllows('create')?'<button type="button" id="create-linked-task">Створити завдання</button>':''}`,async values=>{
      try{
        const task=choices.find(item=>String(item.id)===values.get('task'));
        if(!task) return false;
        await linkTaskAsset(task.id,asset);
        toast('Майно додано в завдання.');
        return true;
      }catch(error){
        if(error.code==='23505') toast('Це майно вже додано в завдання.');
        else fail(error);
        return false;
      }
    });
    modal.querySelector('[type=submit]').hidden=!choices.length;
    modal.querySelector('[type=submit]').textContent='Додати майно';
    modal.querySelector('#create-linked-task')?.addEventListener('click',()=>{modal.close();taskForm(null,null,asset);});
  }catch(error){fail(error)}
}

function linkTaskAsset(id,asset){
  return take(db.from('stage_task_assets').insert({task_id:id,asset_id:asset.id}));
}

async function renderTaskWorkDetails(task, root, thread) {
  try {
    const [steps,comments]=await Promise.all([
      take(db.from('stage_task_steps').select('id,title,is_done').eq('task_id',task.id).order('id')),
      take(db.from('stage_task_comments').select('author_id,body,created_at').eq('task_id',task.id)
        .order('created_at',{ascending:false}).limit(100))
    ]);
    if (!root.isConnected || !modal.open) return;
    const editable=taskAllows('edit')&&!task.archived_at&&task.owner_id===me.id&&(!taskNeedsReview(task)||task.status==='doing');
    const fields=editable?`<details class="stage-task-add"><summary>＋ Додати пункт</summary><form class="stage-task-input" data-add-step><label>Новий пункт
      <input name="content" maxlength="180" required></label><button type="submit">Додати</button></form></details>`:'';
    const discussion=taskAllows('edit')&&!task.archived_at&&(task.owner_id===me.id||task.assigned_by===me.id)?`<details class="stage-task-add"><summary>＋ Додати коментар</summary><form class="stage-task-input" data-add-comment><label>Написати коментар
      <textarea name="content" maxlength="4000" required></textarea></label><button type="submit">Надіслати</button></form></details>`:'';
    root.innerHTML=`<section class="stage-section">
      <div class="stage-task-meta"><strong>Прогрес</strong><small data-task-count></small></div>
      <progress class="stage-task-progress" value="0" max="1" aria-label="Виконані пункти"></progress></section>
      <section class="stage-section"><h3>Чекліст</h3><div data-task-steps></div>${fields}</section>`;
    thread.innerHTML=`<section class="stage-section stage-thread"><h3>Коментарі <small>(${comments.length})</small></h3>
        ${comments.map(comment=>`<article class="stage-comment"><strong>${comment.author_id===me.id?esc(me.full_name):'Учасник'}</strong>
          <small>${esc(taskDate(comment.created_at))}</small><p>${esc(comment.body)}</p></article>`).join('')||'<p>Коментарів поки немає.</p>'}
        ${discussion}</section>`;
    const progress=root.querySelector('progress');
    const progressLabel=root.querySelector('[data-task-count]');
    const updateProgress=()=>{
      const done=steps.filter(step=>step.is_done).length;
      progress.max=steps.length||1;
      progress.value=done;
      progressLabel.textContent=`${done} з ${steps.length}`;
    };
    updateProgress();
    const list=root.querySelector('[data-task-steps]');
    if (!steps.length) list.textContent='Пунктів поки немає.';
    for (const step of steps) {
      const label=document.createElement('label');
      label.className='stage-task-check';
      const check=document.createElement('input');
      check.type='checkbox';
      check.checked=step.is_done;
      check.disabled=!editable;
      check.onchange=async()=>{
        check.disabled=true;
        try {
          await take(db.from('stage_task_steps').update({is_done:check.checked}).eq('id',step.id).select('id').single());
          step.is_done=check.checked;
          updateProgress();
        } catch(error) {
          check.checked=step.is_done;
          fail(error);
        } finally { check.disabled=false; }
      };
      label.append(check,document.createTextNode(step.title));
      list.append(label);
    }
    for (const editor of [...root.querySelectorAll('form'),...thread.querySelectorAll('form')]) editor.onsubmit=async event=>{
      event.preventDefault();
      const submit=editor.querySelector('button');
      const text=String(new FormData(editor).get('content')).trim();
      if (!text || submit.disabled) return;
      submit.disabled=true;
      try {
        const step=editor.hasAttribute('data-add-step');
        await take(db.from(step?'stage_task_steps':'stage_task_comments')
          .insert({task_id:task.id,[step?'title':'body']:text}));
        editor.reset();
        await renderTaskWorkDetails(task,root,thread);
      } catch(error) {
        submit.disabled=false;
        fail(error);
      }
    };
  } catch(error) {
    if (root.isConnected) root.innerHTML='<p class="notice">Не вдалося завантажити чекліст і коментарі.</p>';
  }
}

const stageTaskFileLimit=20*1024*1024;
async function storeTaskFile(task,file){
  // Keep the object key ASCII while retaining the original display filename.
  const bytes=new TextEncoder().encode(Array.from(file.name.normalize('NFC')).slice(-140).join(''));
  const name=btoa(String.fromCharCode(...bytes)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
  return take(db.storage.from('stage-task-files').upload(
    `${task.id}/${me.id}/${crypto.randomUUID()}-${name}`,file,
    {upsert:false,contentType:file.type||'application/octet-stream'}
  ));
}

async function renderTaskFiles(task, root) {
  const prefix=`${task.id}/${task.owner_id}`;
  const storage=db.storage.from('stage-task-files');
  root.innerHTML='<section class="stage-section"><h3>Вкладення</h3><p role="status">Завантаження…</p></section>';
  const section=root.firstElementChild;
  const feedback=section.querySelector('[role=status]');
  try {
    const sources=new Set([prefix,...(task.created_by?[`${task.id}/${task.created_by}`]:[])]);
    const folders=await take(storage.list(String(task.id),{limit:100})).catch(()=>[]);
    for(const folder of folders) if(safeId(folder.name)) sources.add(`${task.id}/${folder.name}`);
    const files=(await Promise.all([...sources].map(async source=>(await take(
      storage.list(source,{limit:100,sortBy:{column:'created_at',order:'desc'}})
    )).map(file=>({...file,source}))))).flat().sort((a,b)=>String(b.created_at).localeCompare(String(a.created_at)));
    if (!section.isConnected || !modal.open) return;
    feedback.textContent=files.length?'':'Вкладень поки немає.';
    const attachments=document.createElement('div');
    attachments.className='stage-attachments';
    section.append(attachments);
    for (const file of files) {
      let name=file.name.slice(37);
      try {
        const encoded=name.replace(/-/g,'+').replace(/_/g,'/');
        const bytes=Uint8Array.from(atob(encoded),character=>character.charCodeAt(0));
        name=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
      } catch {}
      name=name.replace(/[/\\]/g,'_')||'Вкладення';
      const button=document.createElement('button');
      button.type='button';
      button.className='stage-attachment';
      button.innerHTML=`${ico('document')}<span>${esc(name)}</span>`;
      const raster=['image/jpeg','image/png','image/webp','image/gif'];
      if(raster.includes(file.metadata?.mimetype)&&typeof storage.createSignedUrl==='function'){
        const preview=new IntersectionObserver(entries=>{
          if(!entries.some(entry=>entry.isIntersecting)) return;
          preview.disconnect();
          take(storage.createSignedUrl(file.source+'/'+file.name,60)).then(result=>{
            if(!button.isConnected||!modal.open) return;
            const image=document.createElement('img');
            image.alt='';
            image.draggable=false;
            image.src=result.signedUrl;
            button.prepend(image);
          }).catch(()=>{});
        });
        preview.observe(button);
        modal.addEventListener('close',()=>preview.disconnect(),{once:true});
      }

      button.onclick=async()=>{
        button.disabled=true;
        try {
          const blob=await take(storage.download(file.source+'/'+file.name));
          if (!button.isConnected) return;
          const url=URL.createObjectURL(blob);
          const link=document.createElement('a');
          link.href=url;
          link.download=name;
          link.click();
          setTimeout(()=>URL.revokeObjectURL(url),30000);
        } catch(error) { fail(error); }
        finally { button.disabled=false; }
      };
      attachments.append(button);
    }
    if (!taskAllows('edit') || task.archived_at || task.owner_id!==me.id || (taskNeedsReview(task) && task.status!=='doing')) return;
    const label=document.createElement('label');
    label.className='stage-task-upload';
    label.textContent='Додати фото або документ';
    const input=document.createElement('input');
    input.type='file';
    input.onchange=async()=>{
      const file=input.files[0];
      if (!file || input.disabled) return;
      if (file.size<=0 || file.size>stageTaskFileLimit) {
        feedback.textContent='Оберіть непорожній файл розміром до 20 МБ.';
        return;
      }
      input.disabled=true;
      feedback.textContent='Завантаження…';
      try {
        await storeTaskFile(task,file);
        if (root.isConnected && modal.open) await renderTaskFiles(task,root);
      } catch(error) {
        feedback.textContent='Не вдалося завантажити файл. Спробуйте ще раз.';
        fail(error);
      } finally {
        input.disabled=false;
        input.value='';
      }
    };
    label.append(input);
    section.append(label);
  } catch(error) {
    if (feedback.isConnected) feedback.textContent='Вкладення недоступні.';
  }
}

function localDateValue(value) {
  if (!value) return '';
  const date = new Date(value);
  return new Date(+date - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

function taskForm(task, date, asset) {
  if(!taskAllows(task?'edit':'create')||task?.archived_at){toast('Ця дія недоступна.');return;}
  const options = (values, selected) => Object.entries(values).map(([key,label]) =>
    `<option value="${key}" ${selected === key ? 'selected' : ''}>${label}</option>`).join('');
  const branded=document.documentElement.classList.contains('stage-brand');
  const canChoosePeople=!task&&branded&&typeof bindTaskParticipants==='function';
  const canAddDraftMaterials=branded&&!task&&taskAllows('read')&&taskAllows('edit');
  let participants;
  form(task ? 'Редагувати завдання · '+taskNumber(task.id) : branded?'Створити завдання':'Нове завдання', `
    ${asset?`<div class="stage-section"><small>Майно</small><p>${esc(displayAssetName(asset))}</p></div>`:''}
    ${canChoosePeople?`<fieldset class="task-participants">
      <legend>Учасники</legend>
      <div class="task-editor-pair">${taskEmployeePicker('issuer','Від кого')}${taskEmployeePicker('recipient','Кому')}</div>
      <label>Шоу<select name="show"><option value="">Без шоу</option>${optionIds('shows',asset?.show_id,false)}</select></label>
      <p data-task-people-status role="status"></p>
    </fieldset>`:''}
    <div class="task-editor-block"><label>Назва<input name="title" maxlength="180" required value="${esc(task?.title)}"></label></div>
    <div class="task-editor-block"><label>Опис<textarea name="description" maxlength="8000">${esc(task?.description)}</textarea></label>
    <div class="task-format" role="group" aria-label="Форматування опису">
      <button type="button" data-format="bold">Жирний</button>
      <button type="button" data-format="list">Список</button>
      <button type="button" data-format="preview" aria-pressed="false">Перегляд</button>
    </div><div class="task-description-preview" hidden></div></div>
    <div class="task-editor-pair">
      <div class="task-editor-block"><label>Пріоритет<select name="priority">${options(taskPriorities, task?.priority || 'medium')}</select></label></div>
      ${task&&taskAllows('status')?`<div class="task-editor-block"><label>Статус<select name="status">${options(taskStatuses,task.status)}</select></label></div>`:''}
    </div>
    <div class="task-editor-block"><label>Дедлайн<input type="datetime-local" name="due" value="${localDateValue(task?.due_at)}"></label></div>
    <details class="task-more task-editor-block" ${date ? 'open' : ''}><summary>Додаткові параметри</summary>
      <label>Початок<input type="datetime-local" name="start" value="${localDateValue(task?.starts_at || date)}"></label>
    </details>
    ${canAddDraftMaterials?`<div class="task-editor-block task-create-checklist"><div class="stage-task-meta">
      <strong>Чекліст</strong><button type="button" data-new-task-step>${ico('plus')} Додати пункт</button></div>
      <div data-task-draft-steps></div></div>
      <label class="task-editor-block task-create-attachment">${ico('document')} Вкладення
      <input type="file" name="attachment" aria-label="Додати вкладення"><small>Вкладень немає</small></label>`:''}`,
  async data => {
    const iso = (field, original) => {
      const value = data.get(field);
      if (!value) return null;
      if (original && value === localDateValue(original)) return original;
      return new Date(value).toISOString();
    };
    try {
      const values = { title: data.get('title').trim(), description: data.get('description').trim(),
        priority: data.get('priority'), starts_at: iso('start', task?.starts_at || date), due_at: iso('due', task?.due_at) };
      if (task&&data.has('status')) values.status = data.get('status');
      const file=data.get('attachment');
      if(file?.size>stageTaskFileLimit){
        toast('Розмір вкладення не повинен перевищувати 20 МБ.');
        return false;
      }
      let saved;
      if(canChoosePeople){
        const issuer=data.get('issuer'), recipient=data.get('recipient');
        if(!issuer||!recipient){
          modal.querySelector('[data-task-people-status]').textContent='Оберіть постановника й виконавця.';
          (issuer?participants.recipient:participants.issuer).focus();
          return false;
        }
        const id=await take(db.rpc('stage_assign_task_with_issuer',{
          p_show:data.get('show')||null,p_issuer:issuer,p_assignee:recipient,
          p_title:values.title,p_description:values.description,p_priority:values.priority,
          p_start:values.starts_at,p_due:values.due_at
        }));
        saved={id};
      }else saved=await saveTask(task, values);
      if(!task){taskMode='active';taskShowFilter='';taskPartyFilter='all';taskMetricFilter='';taskQuickFilter='all';}
      if(branded&&!task){
        const steps=data.getAll('checklist').map(title=>title.trim()).filter(Boolean);
        const failed=[];
        if(asset){
          try{await linkTaskAsset(saved.id,asset);}
          catch{failed.push('майно')}
        }
        if(steps.length){
          try{await take(db.from('stage_task_steps').insert(steps.map(title=>({task_id:saved.id,title}))));}
          catch{failed.push('чекліст')}
        }
        if(file?.size){
          try{await storeTaskFile({id:saved.id,owner_id:me.id},file);}
          catch{failed.push('вкладення')}
        }
        if(failed.length) toast('Завдання створено. Додайте в картці: '+failed.join(', ')+'.');
      }
      return true;
    } catch (error) {
      fail(error);
      return false;
    }
  },branded);
  if(branded){
    modal.querySelector('[type=submit]').textContent=task?'Зберегти зміни':'Створити завдання';
    modal.querySelector('form').classList.add('stage-task-form');
    if(canAddDraftMaterials){
      const list=modal.querySelector('[data-task-draft-steps]');
      modal.querySelector('[data-new-task-step]').onclick=()=>{
        const row=document.createElement('div');
        row.className='task-create-step';
        row.innerHTML='<input name="checklist" maxlength="180" aria-label="Пункт чекліста" placeholder="Назва пункту"><button type="button" aria-label="Вилучити пункт">×</button>';
        row.querySelector('button').onclick=()=>row.remove();
        list.append(row);
        row.querySelector('input').focus();
      };
      const attachment=modal.querySelector('[name=attachment]');
      attachment.onchange=()=>{attachment.nextElementSibling.textContent=attachment.files[0]?.name||'Вкладень немає';};
    }
  }
  if(canChoosePeople) participants=bindTaskParticipants(modal.querySelector('form'));
  modal.classList.add('task-editor');
  const viewport = window.visualViewport;
  const fitEditor = () => {
    if (!viewport || viewport.scale !== 1) return;
    modal.style.setProperty('--editor-top', viewport.offsetTop + 'px');
    modal.style.setProperty('--editor-height', viewport.height + 'px');
  };
  fitEditor();
  viewport?.addEventListener('resize', fitEditor);
  viewport?.addEventListener('scroll', fitEditor);
  modal.addEventListener('close', () => {
    viewport?.removeEventListener('resize', fitEditor);
    viewport?.removeEventListener('scroll', fitEditor);
    modal.classList.remove('task-editor');
    modal.style.removeProperty('--editor-top');
    modal.style.removeProperty('--editor-height');
  }, { once: true });
  const description = modal.querySelector('[name=description]');
  const preview = modal.querySelector('.task-description-preview');
  const markup = text => esc(text).replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  const refresh = () => {
    preview.innerHTML = description.value.split('\n').map(line =>
      line.startsWith('- ') ? '<div>• ' + markup(line.slice(2)) + '</div>' : '<div>' + markup(line || ' ') + '</div>'
    ).join('');
  };
  description.addEventListener('input', refresh);
  for (const toolbarButton of modal.querySelectorAll('[data-format]')) {
    toolbarButton.onclick = () => {
      if (toolbarButton.dataset.format === 'preview') {
        preview.hidden = !preview.hidden;
        toolbarButton.setAttribute('aria-pressed', String(!preview.hidden));
        if (!preview.hidden) refresh();
        return;
      }
      const start = description.selectionStart;
      const end = description.selectionEnd;
      const selection = description.value.slice(start, end);
      const replacement = toolbarButton.dataset.format === 'bold' ? '**' + (selection || 'текст') + '**'
        : (start && description.value[start - 1] !== '\n' ? '\n' : '') + '- ' + (selection || 'пункт');
      if (description.value.length - selection.length + replacement.length > description.maxLength) return;
      description.setRangeText(replacement, start, end, 'select');
      description.focus();
      refresh();
    };
  }
}

function dateShift(date, days) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days, 12);
}

function renderTaskCalendar(container, tasks, { full = false, bookings = [] } = {}) {
  let selected = full ? calendarDate : new Date();
  let mode = full ? calendarMode : 'week';
  const modeLabels = { day: 'День', week: 'Тиждень', month: 'Місяць', year: 'Рік' };
  const views = document.createElement('div');
  views.className = 'calendar-modes';
  views.setAttribute('role', 'group');
  views.setAttribute('aria-label', 'Режим календаря');
  const navigation = document.createElement('div');
  navigation.className = 'calendar-navigation';
  const controls = document.createElement('div');
  controls.className = 'task-week';
  const agenda = document.createElement('div');
  const timeline = document.createElement('div');
  timeline.className = 'calendar-timeline';
  const title = document.createElement('strong');
  const button = (label, onclick) => {
    const element = document.createElement('button');
    element.type = 'button';
    element.textContent = label;
    element.onclick = onclick;
    return element;
  };

  function navigate(delta) {
    if (mode === 'month' || mode === 'year') {
      const first = new Date(selected.getFullYear(), selected.getMonth() + delta * (mode === 'year' ? 12 : 1), 1, 12);
      const last = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
      selected = dateShift(first, Math.min(last, selected.getDate()) - 1);
    } else {
      selected = dateShift(selected, delta * (mode === 'week' ? 7 : 1));
    }
    draw();
  }

  const datePicker = document.createElement('input');
  datePicker.type = 'date';
  datePicker.setAttribute('aria-label', 'Перейти до дати');
  datePicker.onchange = () => {
    if (!datePicker.value) return;
    const next = new Date(datePicker.value + 'T12:00');
    if (!Number.isFinite(+next)) return;
    selected = next;
    draw();
  };
  if (full) {
    for (const [value, label] of Object.entries(modeLabels)) {
      const view = button(label, () => { mode = value; draw(); });
      view.dataset.calendarMode = value;
      views.append(view);
    }
    const previous = button('‹', () => navigate(-1));
    previous.setAttribute('aria-label', 'Попередній період');
    const next = button('›', () => navigate(1));
    next.setAttribute('aria-label', 'Наступний період');
    navigation.append(previous, title, next);
    const jump = document.createElement('div');
    jump.className = 'calendar-jump';
    jump.append(button('Сьогодні', () => { selected = new Date(); draw(); }), datePicker);
    if(document.documentElement.classList.contains('stage-brand')){
      const calendarPanel=document.createElement('section');
      calendarPanel.className='stage-calendar-panel';
      const options=document.createElement('div');
      options.className='stage-calendar-options';
      const adjustment=document.createElement('details');
      adjustment.className='stage-date-jump';
      const label=document.createElement('summary');
      label.textContent='До дати';
      adjustment.append(label,jump);
      options.append(views,adjustment);
      calendarPanel.append(navigation,controls,timeline);
      container.append(options,calendarPanel,agenda);
    }else container.append(views,navigation,jump,controls,timeline,agenda);
  }
  if(!full) container.append(controls,timeline,agenda);

  const dateLabel = day => day.toLocaleDateString('uk-UA', { dateStyle: 'full' });
  const sameDay = (first, second) => first.toDateString() === second.toDateString();
  const base = date => new Date(date.getFullYear(), date.getMonth(), 1, 12);
  const monday = date => dateShift(date, -(date.getDay() + 6) % 7);
  function entries(day, days = 1) {
    const start = new Date(day.getFullYear(), day.getMonth(), day.getDate());
    const end = new Date(day.getFullYear(), day.getMonth(), day.getDate() + days);
    return {
      due: tasks.filter(task => {
        if (!task.starts_at && !task.due_at) return false;
        const first = new Date(task.starts_at || task.due_at);
        const last = new Date(task.due_at || task.starts_at);
        return first < end && last >= start;
      }),
      reserved: bookings.filter(item => new Date(item.start_date) < end && new Date(item.end_date) > start)
    };
  }

  function addDateDrop(cell, day) {
    cell.ondragover = event => {
      if (event.dataTransfer.types.includes('application/x-stage-task')) event.preventDefault();
    };
    cell.ondrop = async event => {
      event.preventDefault();
      const task = tasks.find(item => String(item.id) === event.dataTransfer.getData('application/x-stage-task'));
      if (!task || task.inspection_id || taskNeedsReview(task) || (!task.starts_at && !task.due_at)) return;
      const original = new Date(task.starts_at || task.due_at);
      const dateIndex = date => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000;
      const change = dateIndex(day) - dateIndex(original);
      if (!change) return;
      const shift = value => {
        if (!value) return null;
        const next = new Date(value);
        next.setDate(next.getDate() + change);
        return next.toISOString();
      };
      try {
        await saveTask(task, { starts_at: shift(task.starts_at), due_at: shift(task.due_at) });
        calendarDate = day;
      } catch (error) { fail(error); }
      if (page === 'tasks') await renderTasks();
    };
  }

  function drawTimeline(first, days) {
    timeline.classList.toggle('calendar-timeline-week', days === 7);
    const now = new Date();
    let currentHour;
    if (days === 7) {
      const rail = document.createElement('div');
      rail.className = 'calendar-hour-rail';
      rail.setAttribute('aria-hidden', 'true');
      rail.append(document.createElement('div'));
      for (let hour = 0; hour < 24; hour++) {
        const label = document.createElement('div');
        label.textContent = String(hour).padStart(2, '0') + ':00';
        rail.append(label);
      }
      const spans = document.createElement('div');
      spans.className = 'calendar-multiday';
      const week = Array.from({ length: days }, (_, index) => dateShift(first, index));
      const dayKey = value => localDateValue(value).slice(0, 10);
      for (const task of tasks) {
        if (!task.starts_at || !task.due_at) continue;
        const starts = dayKey(task.starts_at);
        const ends = dayKey(task.due_at);
        if (starts >= ends) continue;
        const covered = week.map(dayKey).map((key, index) => key >= starts && key <= ends ? index : -1)
          .filter(index => index >= 0);
        if (!covered.length) continue;
        const entry = button(task.title, () => showTaskCard(task));
        entry.style.gridColumn = (covered[0] + 2) + ' / span ' + covered.length;
        spans.append(entry);
      }
      if (spans.childElementCount) timeline.append(spans);
      timeline.append(rail);
    }
    for (let index = 0; index < days; index++) {
      const day = dateShift(first, index);
      const start = new Date(day.getFullYear(), day.getMonth(), day.getDate());
      const end = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1);
      const column = document.createElement('section');
      const heading = document.createElement('h3');
      heading.textContent = day.toLocaleDateString('uk-UA', { weekday: 'short', day: 'numeric' });
      heading.className = 'calendar-day-heading';
      column.append(heading);
      // Iterate real elapsed hours so DST days contain 23 or 25 slots.
      const { due, reserved } = entries(day);
      for (let instant = +start; instant < +end; instant += 3600000) {
        const time = new Date(instant);
        const label = time.toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit' });
        const row = document.createElement('div');
        row.className = 'calendar-hour';
        const add = button(days === 7 ? '' : label, () => taskForm(null, time.toISOString()));
        add.className = 'calendar-slot';
        if (+now >= instant && +now < instant + 3600000) {
          currentHour = row;
          const marker = document.createElement('span');
          marker.className = 'calendar-now';
          marker.style.top = ((+now - instant) / 3600000 * 100) + '%';
          marker.setAttribute('aria-label', 'Поточний час');
          row.append(marker);
        }
        add.setAttribute('aria-label', 'Нове завдання · ' + dateLabel(day) + ' · ' + label +
          ' · ' + time.toLocaleTimeString('uk-UA', { timeZoneName: 'shortOffset' }).split(' ').at(-1));
        if(taskAllows('create')) row.append(add);
        const within = value => value && +new Date(value) >= instant && +new Date(value) < instant + 3600000;
        for (const task of due) {
          if (!within(task.starts_at) && !within(task.due_at)) continue;
          const entry = button((within(task.due_at) ? 'Строк · ' : '') + task.title, () => showTaskCard(task));
          entry.className = 'calendar-hour-entry';
          row.append(entry);
        }
        for (const booking of reserved) {
          if (!within(booking.start_date)) continue;
          const entry = button('Бронювання · ' + booking.show_name, () => go('reservations'));
          entry.className = 'calendar-hour-entry';
          row.append(entry);
        }
        column.append(row);
      }
      timeline.append(column);
    }
    timeline.scrollTop = 0;
    if (currentHour) requestAnimationFrame(() => {
      if (!currentHour.isConnected) return;
      timeline.scrollTop = Math.max(0, currentHour.getBoundingClientRect().top -
        timeline.getBoundingClientRect().top + timeline.scrollTop - 90);
    });
  }

  function draw() {
    if (full) {
      calendarDate = selected;
      calendarMode = mode;
      datePicker.value = localDateValue(selected).slice(0,10);
      for (const view of views.children) view.setAttribute('aria-pressed', String(view.dataset.calendarMode === mode));
    }
    const first = mode === 'month' ? monday(base(selected)) : monday(selected);
    const count = mode === 'day' || mode === 'year' ? 0 : mode === 'week' ? 7 : 42;
    timeline.hidden=mode==='month'||mode==='year';
    title.textContent = mode === 'day' ? dateLabel(selected)
      : mode === 'week' ? first.toLocaleDateString('uk-UA') + ' – ' + dateShift(first, 6).toLocaleDateString('uk-UA')
      : mode === 'year' ? String(selected.getFullYear()) : selected.toLocaleDateString('uk-UA', { month: 'long', year: 'numeric' });
    controls.replaceChildren();
    controls.classList.toggle('calendar-year', mode === 'year');
    controls.classList.toggle('calendar-month-grid', full && mode === 'month');
    if (full && mode === 'month') {
      for (let offset = 0; offset < 7; offset++) {
        const weekday = document.createElement('span');
        weekday.className = 'calendar-weekday';
        weekday.textContent = dateShift(first, offset).toLocaleDateString('uk-UA', { weekday: 'short' });
        controls.append(weekday);
      }
    }
    timeline.replaceChildren();
    if (mode === 'year') {
      for (let month = 0; month < 12; month++) {
        const day = new Date(selected.getFullYear(), month, 1, 12);
        const days = new Date(selected.getFullYear(), month + 1, 0).getDate();
        const { due, reserved } = entries(day, days);
        const title = day.toLocaleDateString('uk-UA', { month: 'long' });
        controls.append(button(title + ' · ' + (due.length + reserved.length), () => {
          selected = day; mode = 'month'; draw();
        }));
      }
    }
    for (let index = 0; index < count; index++) {
      const day = dateShift(first, index);
      const { due, reserved } = entries(day);
      const cell = button(mode === 'month' ? String(day.getDate())
        : day.toLocaleDateString('uk-UA', { weekday: 'short', day: 'numeric' }), () => { selected = day; draw(); });
      cell.setAttribute('aria-label', dateLabel(day) + ' · Подій: ' + (due.length + reserved.length));
      cell.setAttribute('aria-pressed', String(sameDay(day, selected)));
      if (sameDay(day, new Date())) cell.setAttribute('aria-current', 'date');
      cell.classList.toggle('calendar-outside', mode === 'month' && day.getMonth() !== selected.getMonth());
      cell.classList.toggle('calendar-has-events', due.length + reserved.length > 0);
      if (full) addDateDrop(cell, day);
      controls.append(cell);
    }
    if (full && mode === 'day') drawTimeline(selected, 1);
    if (full && mode === 'week') drawTimeline(first, 7);
    agenda.replaceChildren();
    const heading = document.createElement('h3');
    const weekday=selected.toLocaleDateString('uk-UA',{weekday:'long'});
    heading.textContent = selected.toLocaleDateString('uk-UA',{day:'numeric',month:'long'})+', '+weekday;
    agenda.append(heading);
    const { due, reserved } = entries(selected);
    due.forEach(task=>{
      const entry=taskCard(task,full,false);
      if(full&&document.documentElement.classList.contains('stage-brand')){
        const time=value=>value?new Date(value).toLocaleTimeString('uk-UA',{hour:'2-digit',minute:'2-digit'}):'';
        const starts=time(task.starts_at), ends=time(task.due_at);
        const marker=entry.querySelector('.task-card-mark');
        marker.className='stage-agenda-time';
        marker.innerHTML=`<strong>${esc(starts||ends)}</strong>${starts&&ends?`<small>– ${esc(ends)}</small>`:''
          }`;
      }
      agenda.append(entry);
    });
    for (const item of reserved) {
      const card = document.createElement('button');
      card.className = 'full';
      card.textContent = 'Бронювання · ' + item.show_name;
      card.onclick = () => go('reservations');
      agenda.append(card);
    }
    if (!due.length && !reserved.length) agenda.append(document.createTextNode('На цей день немає подій.'));
    if (full) {
      const add = button('Створити завдання на цю дату', () => taskForm(null,
        new Date(selected.getFullYear(), selected.getMonth(), selected.getDate(), 9).toISOString()));
      add.className = 'full';
      if(taskAllows('create')) agenda.append(add);
      const undated = tasks.filter(task => !task.starts_at && !task.due_at && task.status !== 'done');
      if (undated.length) {
        const backlog = document.createElement('details');
        backlog.className = 'task-more';
        const label = document.createElement('summary');
        label.textContent = 'Без дати · ' + undated.length;
        backlog.append(label, ...undated.map(task => taskCard(task, false)));
        agenda.append(backlog);
      }
    }
  }
  draw();
}
