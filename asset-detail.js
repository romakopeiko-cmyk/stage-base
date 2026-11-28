'use strict';

function renderAssetDetail(a) {
  const imported=Boolean(a.import_id);
  const heading=[
    ['Категорія',a.category_id?nameOf('categories',a.category_id):a.category_hint],
    ['Шоу',imported && (a.show_id||a.show_hint)?(a.show_id?nameOf('shows',a.show_id):a.show_hint)+' · потребує підтвердження':a.show_id?nameOf('shows',a.show_id):null],
    ['Фізичне місце',confirmedLocation(a)],
    ...(imported&&a.warehouse_hint?[['Склад за джерелом',a.warehouse_hint]]:[]),
    ['Кількість',a.quantity],['Одиниця виміру',a.unit],['Тип обліку',importTypeLabels[a.tracking_type]],
    ['Комплектність',a.completeness],['Колір',a.color],['Матеріал',a.material],
    ['Габарити, см',[a.width_cm,a.depth_cm,a.height_cm].map(v=>v??'—').join(' × ').replace(/^— × — × —$/,'')],
    ['Габарити в розібраному вигляді',a.disassembled_dimensions],['Вага, кг',a.weight_kg],['Опис',a.description],['Теги',a.tags?.join(', ')],['Коментар',a.notes],
    ['QR-код',a.qr_code],['Строк перевірки',a.inspection_due_at?new Date(a.inspection_due_at).toLocaleDateString('uk-UA'):'']
  ];
  app.innerHTML=`<button class="back" type="button" id="asset-back">← Каталог</button>
    <h1 class="asset-detail-title">${esc(a.name)}</h1>
    <p>${esc(a.inventory_number)} · <span class="badge warn">${esc(cond(a.condition))}</span></p>
    <div id="asset-detail-toolbar" class="asset-detail-toolbar"></div>
    ${imported?'<div class="notice">Дані джерела потребують фізичної перевірки.</div>':''}
    <div id="livefiles"></div>
    <div class="card asset-detail-data">${heading.map(([label,value])=>`<div class="line"><small>${label}</small><br><b>${esc(value==null||value===''?'—':value)}</b></div>`).join('')}</div>
    <div id="liveextra"></div>`;
  app.querySelector('#asset-back').onclick=()=>go('catalog');
  const toolbar=app.querySelector('#asset-detail-toolbar');
  const action=(label,fn)=>{
    const button=document.createElement('button');
    button.className='full';
    button.textContent=label;
    button.onclick=fn;
    toolbar.append(button);
  };
  if(imported) {
    app.querySelector('#livefiles').innerHTML='<h2>Фото та документи</h2><p>Можна додати після створення облікової картки.</p>';
    renderImportHistory(a,app.querySelector('#liveextra'));
    if(editOK()) action('Редагувати',()=>editImportDraft(a));
    if(createOK()) action('Підготувати до перевірки',()=>resolveImportItem({...a,id:a.import_id,fromCatalog:true}));
    return;
  }
  if(editOK()) action('Редагувати',()=>liveForm(a));
  if(a.qr_code) action('Друк QR-етикетки',()=>printAssetLabel(a).catch(fail));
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
    });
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
