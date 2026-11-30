'use strict';

const canManageTeamTasks = () => me?.taskRights?.['tasks.assign'] ?? me?.catalogPermissions?.['team.manage']===true;

function teamTaskForm() {
  const priorities = Object.entries(taskPriorities).map(([key, label]) =>
    `<option value="${key}" ${key === 'medium' ? 'selected' : ''}>${label}</option>`).join('');
  form('Призначити завдання', `
    <div class="task-editor-block"><label>Назва<input name="title" maxlength="180" required></label></div>
    <div class="task-editor-block"><label>Опис<textarea name="description" maxlength="8000"></textarea></label></div>
    <div class="task-editor-block"><label>Шоу<select name="show" required>${optionIds('shows')}</select></label>
      <label>Від кого<select name="issuer" required data-current-issuer="${esc(me.id)}"><option value="${esc(me.id)}">${esc(me.full_name)}</option></select></label>
      <label>Кому<select name="person" required disabled><option value="">Спочатку оберіть шоу</option></select></label></div>
    <div class="task-editor-pair">
      <div class="task-editor-block"><label>Пріоритет<select name="priority">${priorities}</select></label></div>
      <div class="task-editor-block">${field('due', 'Дедлайн', 'datetime-local', false)}</div>
    </div>
    <details class="task-editor-block"><summary>Початок</summary>${field('start', 'Дата і час початку', 'datetime-local', false)}</details>`,
  async data => {
    if (!data.get('person')) {
      toast('Оберіть відповідального виконавця');
      return false;
    }
    const iso = key => data.get(key) ? new Date(data.get(key)).toISOString() : null;
    try {
      await take(db.rpc('stage_assign_task_with_issuer', {
        p_show: data.get('show'), p_issuer:data.get('issuer'), p_assignee: data.get('person'), p_title: data.get('title'),
        p_description: data.get('description'), p_priority: data.get('priority'),
        p_start: iso('start'), p_due: iso('due')
      }));
      toast('Завдання призначено');
      taskMode='active';taskShowFilter='';taskPartyFilter='all';taskMetricFilter='';taskQuickFilter='all';
      return true;
    } catch (error) { fail(error); return false; }
  },true);
  modal.querySelector('[type=submit]').textContent='Призначити';
  modal.querySelector('form').classList.add('stage-task-form');
  const show = modal.querySelector('[name=show]');
  const person = modal.querySelector('[name=person]');
  const issuer=modal.querySelector('[name=issuer]');
  let generation = 0;
  show.onchange = async () => {
    const current = ++generation;
    person.replaceChildren(new Option('Оберіть виконавця', ''));
    person.disabled = true;
    issuer.replaceChildren(new Option(me.full_name,me.id));
    if (!show.value) return;
    try {
      const people = await take(db.rpc('stage_task_party_options', { p_show: show.value }));
      if (current !== generation || !person.isConnected) return;
      if (!people.length) {
        person.firstElementChild.textContent = 'Немає доступних співробітників';
        return;
      }
      for (const employee of people) {
        person.add(new Option(employee.name, employee.id));
        if(me.catalogPermissions?.['tasks.assign_on_behalf']&&employee.can_issue===true&&employee.id!==me.id) issuer.add(new Option(employee.name,employee.id));
      }
      if(people.some(employee=>employee.id===me.id)) person.value=me.id;
      person.disabled = false;
    } catch (error) {
      if (current === generation && person.isConnected) fail(error);
    }
  };
}

function taskTransitions(task) {
  if (!taskAllows('status') || task.archived_at || task.owner_id!==me.id || task.inspection_id) return [];
  if (!task.assigned_by) return Object.keys(taskStatuses);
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
  const confirm=async()=>{
    try {
      const people=await take(db.rpc('stage_task_party_options',{p_show:task.show_id}));
      form('Змінити виконавця',`<p>${esc(task.title)}</p>
        <label>Кому<select name="recipient" required><option value="">Оберіть працівника</option>
        ${people.filter(p=>p.id!==task.owner_id).map(p=>`<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('')}</select></label>
        <p class="team-error" role="alert"></p>`,async values=>{
        try{
          await take(db.rpc('stage_reassign_task',{p_task:task.id,p_assignee:values.get('recipient'),p_expected:task.updated_at}));
          toast('Виконавця змінено.');
          return true;
        }catch(error){
          modal.querySelector('[role=alert]').textContent=error.code==='40001'?'Завдання вже змінилося. Оновіть список.':'Це перепризначення недоступне.';
          return false;
        }
      });
    }catch(error){fail(error);}
  };
  modal.addEventListener('close',confirm,{once:true});
  modal.close();
}
