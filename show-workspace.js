'use strict';

const showPhases=Object.freeze([
  ['preparation','Підготовка'],['setup','Монтаж'],['performances','Покази'],['strike','Демонтаж']
]);

function drawShowPhases(entry,root,rows){
  const values=new Map(rows.map(row=>[row.phase,row]));
  const today=new Date();
  const localDate=[today.getFullYear(),String(today.getMonth()+1).padStart(2,'0'),String(today.getDate()).padStart(2,'0')].join('-');
  const edit=canSaveLocation('shows','edit');
  root.innerHTML=`<ol class="show-phase-line">${showPhases.map(([key,label])=>{
    const data=values.get(key);
    const state=!data?.starts_on?'unset':data.ends_on<localDate?'done':data.starts_on<=localDate?'current':'planned';
    return `<li data-phase-state="${state}"><span class="show-phase-marker" aria-hidden="true">${state==='done'?ico('check'):''}</span>
      <strong>${label}</strong><small>${data?.starts_on?esc(showDateRange(data)):'—'}</small></li>`;
  }).join('')}</ol>${edit?'<button type="button" id="show-phases-edit">Редагувати графік</button>':''}`;
  if(edit) root.querySelector('#show-phases-edit').onclick=()=>showPhasesEditor(entry,values);
}

function showPhasesEditor(entry,values){
  form('Графік шоу',showPhases.map(([key,label])=>{
    const data=values.get(key);
    return `<section class="task-editor-block"><h3>${label}</h3><div class="task-editor-pair">
      <label>Початок <input type="date" name="${key}_start" value="${esc(data?.starts_on)}"></label>
      <label>Завершення <input type="date" name="${key}_end" value="${esc(data?.ends_on)}"></label></div></section>`;
  }).join('')+'<p class="location-form-error" id="show-phase-error" role="alert"></p>',async data=>{
    const phases=showPhases.map(([phase])=>({phase,starts_on:data.get(phase+'_start')||null,ends_on:data.get(phase+'_end')||null}));
    const status=modal.querySelector('#show-phase-error');
    if(phases.some(phase=>Boolean(phase.starts_on)!==Boolean(phase.ends_on)||phase.starts_on&&phase.ends_on<phase.starts_on)){
      status.textContent='Вкажіть обидві дати етапу та перевірте їхню послідовність.';
      return false;
    }
    try{
      entry.revision=await take(db.rpc('stage_save_show_phases',{p_show:entry.id,p_revision:entry.revision??0,p_phases:phases}));
      toast('Графік шоу збережено.');
      return true;
    }catch(error){status.textContent=error.message||'Не вдалося зберегти графік.';return false;}
  },true);
  modal.querySelector('form').classList.add('stage-task-form');
}

async function downloadShowFile(file,button){
  button.disabled=true;
  try{
    const blob=await take(db.storage.from('stage-show-files').download(file.storage_path));
    if(!button.isConnected) return;
    const url=URL.createObjectURL(blob);
    const link=document.createElement('a');
    link.href=url;
    link.download=file.name;
    link.click();
    setTimeout(()=>URL.revokeObjectURL(url),30000);
  }catch(error){fail(error)}finally{button.disabled=false}
}

function showFileEditor(entry){
  const account=me.id;
  let pending;
  let uploadedFile=null;
  form('Файл шоу',`<label>Виберіть файл до 25 МБ<input name="file" type="file" required></label>
    <p class="location-form-error" id="show-file-error" role="alert"></p>`,async data=>{
    if(me?.id!==account) return false;
    const file=uploadedFile||data.get('file');
    const status=modal.querySelector('#show-file-error');
    if(!file?.size || file.size>25*1024*1024 || file.name.length>255){
      status.textContent='Оберіть непорожній файл до 25 МБ з назвою до 255 символів.';
      return false;
    }
    if(!pending) pending=entry.id+'/'+account+'/'+crypto.randomUUID();
    try{
      if(!uploadedFile){
        await take(db.storage.from('stage-show-files').upload(pending,file,{upsert:false,contentType:file.type||'application/octet-stream'}));
        uploadedFile=file;
        modal.querySelector('[name=file]').disabled=true;
        // Keep the same file metadata available for a retry of the registration step.
      }
      await take(db.rpc('stage_register_show_file',{p_show:entry.id,p_path:pending,p_name:file.name,p_type:file.type||null,p_bytes:file.size}));
      toast('Файл шоу додано.');
      return true;
    }catch(error){
      status.textContent=uploadedFile?'Файл збережено. Натисніть «Зберегти» ще раз, щоб додати його до шоу.':(error.message||'Файл не завантажився.');
      return false;
    }
  });
}

function drawShowFiles(entry,section,files){
  const list=section.querySelector('#show-files-list');
  list.replaceChildren();
  section.querySelector('[data-show-file-count]').textContent=files.length?' ('+files.length+')':'';
  if(!files.length) list.textContent='Файлів ще немає.';
  for(const file of files){
    const button=document.createElement('button');
    button.type='button';
    button.className='stage-attachment';
    const size=file.bytes>=1024*1024?(file.bytes/(1024*1024)).toLocaleString('uk-UA',{maximumFractionDigits:1})+' МБ':
      Math.ceil(file.bytes/1024)+' КБ';
    button.innerHTML=`${ico('document')}<span>${esc(file.name)}</span>${file.bytes?`<small>${size}</small>`:''}`;
    button.onclick=()=>downloadShowFile(file,button);
    list.append(button);
  }
  const upload=section.querySelector('#show-add-file');
  if(upload) upload.onclick=()=>showFileEditor(entry);
}

async function loadShowWorkspace(entry,phaseRoot,fileRoot){
  const results=await Promise.allSettled([
    take(db.from('stage_show_phases').select('phase,starts_on,ends_on').eq('show_id',entry.id)),
    take(db.from('stage_show_files').select('name,storage_path,bytes,mime_type').eq('show_id',entry.id).order('created_at',{ascending:false}).limit(100))
  ]);
  if(!phaseRoot.isConnected||!fileRoot.isConnected) return;
  if(results[0].status==='fulfilled') drawShowPhases(entry,phaseRoot,results[0].value||[]);
  else phaseRoot.textContent='Не вдалося отримати графік.';
  if(results[1].status==='fulfilled') drawShowFiles(entry,fileRoot,results[1].value||[]);
  else fileRoot.querySelector('#show-files-list').textContent='Не вдалося отримати файли шоу.';
}
