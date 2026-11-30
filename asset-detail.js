'use strict';

function renderAssetDetail(a) {
  const imported=Boolean(a.import_id);
  const kit=a.tracking_type==='set';
  const printQR=Boolean(a.qr_code&&me.catalogPermissions['assets.qr_print']);
  const dimensions=[a.width_cm,a.height_cm,a.depth_cm].map(v=>v??'—').join(' × ');
  const summary=kit?[
    ['lookup','Інв. номер',a.inventory_number],['layers','Розміри Ш×В×Г',dimensions==='— × — × —'?null:dimensions+' см'],
    ['box','Комплектність',a.completeness]
  ]:[
    ['layers','Категорія',a.category_id?nameOf('categories',a.category_id):a.category_hint],
    ['shows','Шоу',imported && (a.show_id||a.show_hint)?(a.show_id?nameOf('shows',a.show_id):a.show_hint)+' · потребує підтвердження':a.show_id?nameOf('shows',a.show_id):null],
    ['pin','Фізичне місце',confirmedLocation(a)],
    ['box','Кількість',quantityLabel(a)]
  ];
  const specs=[
    ...(imported&&a.warehouse_hint?[['Склад за джерелом',a.warehouse_hint]]:[]),
    ['Тип обліку',importTypeLabels[a.tracking_type]],...(!kit?[['Комплектність',a.completeness]]:[]),
    ...(kit?[['Категорія',nameOf('categories',a.category_id)],['Шоу',nameOf('shows',a.show_id)],
      ['Фізичне місце',confirmedLocation(a)],['Кількість',quantityLabel(a)]]:[]),
    ['Колір',a.color],['Матеріал',a.material],
    ['Габарити, см',[a.width_cm,a.depth_cm,a.height_cm].map(v=>v??'—').join(' × ').replace(/^— × — × —$/,'')],
    ['Габарити в розібраному вигляді',a.disassembled_dimensions],['Вага, кг',a.weight_kg],
    ['Теги',a.tags?.join(', ')],['Коментар',a.notes],
    ['Строк перевірки',a.inspection_due_at?new Date(a.inspection_due_at).toLocaleDateString('uk-UA'):'']
  ].filter(([,value])=>value!=null&&value!=='');
  app.innerHTML=`<div class="stage-asset-workspace"><div class="stage-asset-media"><div class="asset-gallery${kit?' asset-kit-gallery':''}" id="livephotos">${catalogThumbnail({...a,import_id:true})}</div></div><div class="stage-asset-content">
    <div class="asset-title-row${kit?' asset-kit-title':''}"><h1 class="asset-detail-title">${esc(displayAssetName(a))}</h1>${catalogConditionBadge(a.condition)}</div>
    ${a.inventory_number&&!kit?`<p class="asset-inventory">${esc(a.inventory_number)}</p>`:''}
    <div class="asset-summary${kit?' asset-kit-summary':''}">${summary.map(([icon,label,value])=>`<div class="stage-section">${ico(icon)}<div>
      <small>${label}</small><strong>${esc(value??'—')}</strong></div></div>`).join('')}</div>
    ${a.description?`<section class="stage-section asset-description"><h2>Опис</h2><p>${esc(a.description)}</p></section>`:''}
    ${specs.length?`<details class="stage-section" ${kit?'open':''}><summary>Характеристики</summary>
      <dl class="asset-specs">${specs.map(([label,value])=>`<div><dt>${label}</dt><dd>${esc(value)}</dd></div>`).join('')}</dl></details>`:''}
    ${imported?'<div class="notice">Дані джерела потребують фізичної перевірки.</div>':''}
    <div id="livefiles"></div>
    ${a.qr_code?`<${printQR?'button type="button" id="asset-qr" aria-label="Друк QR-етикетки"':'div'} class="stage-section asset-qr-row">${ico('lookup')}
      <span><strong>QR-код</strong><small>${esc(a.qr_code)}</small></span>${printQR?'<span aria-hidden="true">›</span>':''}</${printQR?'button':'div'}>`:''}
    <div id="asset-detail-toolbar" class="asset-detail-toolbar"></div><div id="liveextra"></div></div></div>`;
  const qr=app.querySelector('#asset-qr');
  if(qr) qr.onclick=()=>printAssetLabel(a).catch(fail);
  const toolbar=app.querySelector('#asset-detail-toolbar');
  const action=(label,fn)=>{
    const button=document.createElement('button');
    button.className=label===(kit?'Додати в завдання':'Редагувати')?'full primary':'full';
    button.textContent=label;
    button.onclick=fn;
    toolbar.append(button);
  };
  if(imported) {
    app.querySelector('#livefiles').innerHTML='<h2>Фото та документи</h2><p>Можна додати після створення облікової картки.</p>';
    renderImportHistory(a,app.querySelector('#liveextra'));
    if(editOK()) action('Редагувати',()=>editImportDraft(a));
    if(editOK()) action('Запит на видалення',()=>requestAssetArchive(a));
    if(createOK()) action('Підготувати до перевірки',()=>resolveImportItem({...a,id:a.import_id,fromCatalog:true}));
    return;
  }
  if(editOK()) action('Редагувати',()=>liveForm(a));
  if(editOK()&&!a.is_archived) action('Запит на видалення',()=>requestAssetArchive(a));
  if(!a.is_archived&&taskAllows('read')&&(taskAllows('edit')||taskAllows('create'))) action('Додати в завдання',()=>showTaskAssetPicker(a));
  liveFiles(a.id);
  liveExtra(a.id);
}

function draftSpecialFields(a){
  const types=Object.entries(importTypeLabels).map(([value,label])=>
    `<option value="${value}" ${a.tracking_type===value?'selected':''}>${label}</option>`).join('');
  const f=(name,label,value,type='text')=>`<label>${label}<input name="${name}" type="${type}" value="${esc(value??'')}" ${type==='number'?'min="0" step="0.001"':''}></label>`;
  return f('name','Назва',a.name)+
    `<label>Категорія<select name="category_id">${optionIds('categories',a.category_id)}</select></label>
    <label>Шоу<select name="show_id">${optionIds('shows',a.show_id)}</select></label>
    <label>Склад<select name="warehouse_id">${optionIds('warehouses',a.warehouse_id)}</select></label>
    <label>Тип обліку<select name="tracking_type"><option value="">Потребує уточнення</option>${types}</select></label>`+
    f('quantity','Кількість',/^\d+(\.\d{1,3})?$/.test(String(a.quantity??''))?a.quantity:'','number')+
    f('unit','Одиниця виміру',a.unit)+f('color','Колір',a.color)+f('material','Матеріал',a.material)+
    f('width_cm','Ширина, см',a.width_cm,'number')+f('height_cm','Висота, см',a.height_cm,'number')+
    f('depth_cm','Глибина, см',a.depth_cm,'number')+f('weight_kg','Вага, кг',a.weight_kg,'number')+
    f('tags','Теги через кому',a.tags?.join(', '))+
    `<label>Опис<textarea name="description">${esc(a.description??'')}</textarea></label>
    <label>Коментар<textarea name="notes">${esc(a.notes??'')}</textarea></label>`;
}
function editImportDraft(a){
  let baseline;
  form('Уточнення імпортованої позиції',
    '<p>Можна зберегти відомі характеристики. Стан залишиться «Не перевірено».</p>'+draftSpecialFields(a),async values=>{
      try {
        const data=Object.fromEntries(Array.from(values).filter(([key,value])=>baseline.get(key)!==value));
        if(!Object.keys(data).length) return true;
        for(const key of Object.keys(data)) if(data[key]==='') data[key]=null;
        if(Object.hasOwn(data,'tags')) data.tags=data.tags?.split(',').map(tag=>tag.trim()).filter(Boolean)??[];
        const row=await take(db.rpc('stage_edit_import_catalog_item',{p_item:a.import_id,p_fields:data}));
        active={...row,condition:'unverified'};
        importedCatalog=importedCatalog.map(item=>item.import_id===row.import_id?active:item);
        toast('Уточнення збережено');
        return true;
      }catch(error){fail(error);return false;}
    },true);
  baseline=new FormData(modal.querySelector('form'));
}
async function renderImportHistory(a, target) {
  target.innerHTML='<h2>Історія змін</h2>';
  try {
    const rows=await take(db.rpc('stage_import_catalog_history',{p_item:a.import_id}));
    if(!target.isConnected) return;
    if(!rows?.length) target.insertAdjacentHTML('beforeend','<p>Уточнень ще немає.</p>');
    const names={name:'назва',category_id:'категорія',show_id:'шоу',warehouse_id:'склад',tracking_type:'тип обліку',
      quantity:'кількість',unit:'одиниця виміру',color:'колір',material:'матеріал',width_cm:'ширина',
      height_cm:'висота',depth_cm:'глибина',weight_kg:'вага',description:'опис',notes:'коментар',tags:'теги'};
    for(const row of rows) {
      const fields=(row.changed||[]).map(key=>names[key]).filter(Boolean).join(', ');
      target.insertAdjacentHTML('beforeend',`<div class="line">${esc(row.author)} · ${esc(new Date(row.created_at).toLocaleString('uk-UA'))}
        ${fields?`<br><small>Змінено: ${esc(fields)}</small>`:''}</div>`);
    }
  }catch(error){
    if(target.isConnected) target.insertAdjacentHTML('beforeend','<p>Не вдалося завантажити історію.</p>');
  }
}
