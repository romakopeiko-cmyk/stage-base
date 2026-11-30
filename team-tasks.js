'use strict';

const canManageTeamTasks = () => me?.taskRights?.['tasks.assign'] ?? me?.catalogPermissions?.['team.manage']===true;

function taskEmployeePicker(name,label) {
  return `<div class="task-person-field"><span class="task-person-label" id="task-person-${name}-label">${label}</span>
    <input type="hidden" name="${name}"><details class="stage-picker">
      <summary id="task-person-${name}" class="stage-picker-trigger" aria-labelledby="task-person-${name}-label task-person-${name}-value">
        <span id="task-person-${name}-value" data-picker-value>Оберіть працівника</span><span class="stage-chevron" aria-hidden="true"></span></summary>
      <div class="stage-picker-panel"><input type="search" aria-label="Пошук працівника · ${label}" placeholder="Знайти за іменем" autocomplete="off">
        <div class="stage-picker-options" role="group" aria-label="${label}"></div></div>
    </details></div>`;
}

function initTaskEmployeePicker(editor,name) {
  const field=editor.elements[name].parentElement;
  const value=field.querySelector('input[type=hidden]');
  const picker=field.querySelector('details');
  const summary=picker.querySelector('summary');
  const query=picker.querySelector('input[type=search]');
  const choice=picker.querySelector('[data-picker-value]');
  const options=picker.querySelector('.stage-picker-options');
  let people=[];
  const normalize=text=>text.normalize('NFKC').toLocaleLowerCase('uk').trim();
  function draw() {
    const term=normalize(query.value);
    options.replaceChildren();
    for(const person of people.filter(person=>normalize(person.name).includes(term))){
      const button=document.createElement('button');
      button.type='button';
      button.className='stage-picker-option';
      button.setAttribute('aria-pressed',String(person.id===value.value));
      const avatar=document.createElement('span');
      avatar.className='task-avatar';
      avatar.setAttribute('aria-hidden','true');
      avatar.textContent=stageInitials(person.name);
      button.append(avatar,person.name);
      button.onclick=()=>{select(person.id);picker.open=false;summary.focus();editor.setAttribute('data-stage-dirty','');};
      options.append(button);
    }
    if(!options.children.length) options.textContent=term?'Нікого не знайдено.':'Немає доступних працівників.';
  }
  function select(id) {
    const found=people.find(person=>person.id===id);
    value.value=found?.id||'';
    choice.textContent=found?.name||'Оберіть працівника';
    if(picker.open) draw();
  }
  function preparePicker() {
    for(const other of editor.querySelectorAll('.stage-picker[open]')) if(other!==picker)other.open=false;
    query.value='';
    draw();
  }
  summary.addEventListener('click',()=>{if(!picker.open)preparePicker();});
  picker.addEventListener('keydown',event=>{
    if(event.key==='Escape'&&picker.open){
      event.preventDefault();
      event.stopPropagation();
      picker.open=false;
      summary.focus();
    }else if((event.key==='ArrowDown'||event.key==='Enter')&&event.target===query){
      event.preventDefault();
      options.querySelector('button')?.focus();
    }
  });
  query.oninput=draw;
  return {set(available,preferred){people=available;select(preferred);},focus(){
    if(!picker.open){preparePicker();picker.open=true;}
    query.focus();
  }};
}

function bindTaskParticipants(editor,{defaultIssuer=me.id,defaultRecipient=me.id,excludeRecipient}={}) {
  const show=editor.elements.show;
  const submit=editor.querySelector('[type=submit]');
  const feedback=editor.querySelector('[data-task-people-status]');
  const issuer=editor.elements.issuer?initTaskEmployeePicker(editor,'issuer'):null;
  const recipient=initTaskEmployeePicker(editor,'recipient');
  let generation=0;
  const load=async()=>{
    const request=++generation;
    const currentIssuer=editor.elements.issuer?.value||defaultIssuer;
    const currentRecipient=editor.elements.recipient.value||defaultRecipient;
    submit.disabled=true;
    feedback.textContent='Завантаження працівників…';
    try{
      const people=await take(db.rpc('stage_task_party_options',{p_show:show.value||null}));
      if(request!==generation||!editor.isConnected)return;
      issuer?.set(people,currentIssuer);
      recipient.set(people.filter(person=>person.id!==excludeRecipient),currentRecipient);
      feedback.textContent=people.length?'':'Немає доступних працівників.';
      submit.disabled=!people.length;
    }catch(error){
      if(request!==generation||!editor.isConnected)return;
      issuer?.set([],'');
      recipient.set([],'');
      feedback.textContent='Не вдалося завантажити працівників. ';
      const retry=document.createElement('button');
      retry.type='button';retry.textContent='Повторити';retry.onclick=load;
      feedback.append(retry);
    }
  };
  show.onchange=load;
  load();
  return {issuer,recipient};
}

function taskTransitions(task) {
  if (!taskAllows('status') || task.archived_at || task.owner_id!==me.id || task.inspection_id) return [];
  if (!taskNeedsReview(task)) return Object.keys(taskStatuses);
  if (['done','review'].includes(task.status)) return [];
  return ['planned','todo','doing','blocked',...(task.status==='doing'?['review']:[])];
}

function reviewAssignedTask(task) {
  form('Перевірити результат',
    '<label>Рішення<select name="decision"><option value="accept">Прийняти</option><option value="return">Повернути на доопрацювання</option></select></label>'+
    '<label>Причина повернення<textarea name="reason" maxlength="4000"></textarea></label>',async data=>{
    try {
      await take(db.rpc('stage_decide_team_task',{
        p_task:task.id,p_accept:data.get('decision')==='accept',p_reason:data.get('reason')||null
      }));
      toast('Рішення збережено.');
      return true;
    } catch(error) {fail(error);return false;}
  });
}

async function loadTaskParticipantNames(tasks) {
  for (let start=0;start<tasks.length;start+=100) {
    const group=tasks.slice(start,start+100);
    try {
      const names=await take(db.rpc('stage_task_participants',{p_tasks:group.map(task=>task.id)}));
      const byTask=new Map((Array.isArray(names)?names:[]).map(row=>[String(row.task_id),row]));
      for (const task of group) Object.assign(task,byTask.get(String(task.id)));
    } catch {return;}
  }
}

function reassignTaskForm(task) {
  const confirm=()=>{
      let picker;
      form('Змінити виконавця',`<p>${esc(task.title)}</p>
        <input type="hidden" name="show" value="${esc(task.show_id)}">
        ${taskEmployeePicker('recipient','Кому')}
        <p role="status" data-task-people-status></p>
        <p class="team-error" role="alert"></p>`,async values=>{
        if(!values.get('recipient')){
          modal.querySelector('[role=alert]').textContent='Оберіть нового виконавця.';
          picker.recipient.focus();
          return false;
        }
        try{
          await take(db.rpc('stage_reassign_task',{p_task:task.id,p_assignee:values.get('recipient'),p_expected:task.updated_at}));
          toast('Виконавця змінено.');
          return true;
        }catch(error){
          modal.querySelector('[role=alert]').textContent=error.code==='40001'?'Завдання вже змінилося. Оновіть список.':'Це перепризначення недоступне.';
          return false;
        }
      });
      picker=bindTaskParticipants(modal.querySelector('form'),{defaultRecipient:'',excludeRecipient:task.owner_id});
  };
  modal.addEventListener('close',confirm,{once:true});
  modal.close();
}
