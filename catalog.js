'use strict';

const catalogFields = [
  ['category','Категорія','categories'], ['show','Шоу','shows'],
  ['warehouse','Склад','warehouses'], ['condition','Стан',null],
  ['availability','Наявність зараз',null], ['favorite','Обране',null], ['kind','Розділ каталогу',null]
];
const catalogKinds=[['','Всі позиції','catalog'],['scenery','Декорації','shows'],
  ['structures','Конструкції','box'],['props','Реквізит','shows']];
const catalogSections=[...catalogKinds,['sets','Комплекти','layers']];
const catalogPlural=new Intl.PluralRules('uk');
const catalogSorts = [['name','За назвою'],['inventory_number','За інвентарним номером'],
  ['created_at','За датою додавання'],['updated_at','Нещодавно змінені']];
const catalogComparison = new Intl.Collator('uk',{numeric:true,sensitivity:'base'});
const quantityLabel = a => a.quantity == null || a.quantity === ''
  ? 'Кількість не уточнено' : a.unit ? `${a.quantity} ${a.unit}` : String(a.quantity);
let importedCatalog = [], catalogVisible = 36, catalogScroll = 0, returnToCatalog = false;
let thumbnailObserver, thumbnailQueue = [], thumbnailRequests = 0;
const catalogPhotoUrls = new Map();

function catalogLayoutPreference(value) {
  try {
    if (value) localStorage.setItem('stage.catalog.layout',value);
    return localStorage.getItem('stage.catalog.layout') === 'list' ? 'list' : 'gallery';
  } catch { return value === 'list' ? 'list' : 'gallery'; }
}

function catalogRows() { return [...records,...importedCatalog]; }

function catalogKindMatches(asset,kind){
  if(!kind) return true;
  if(kind==='sets') return asset.tracking_type==='set';
  const category=asset.category_id?nameOf('categories',asset.category_id):asset.category_hint||'';
  const prefixes={scenery:/^(декораці|сценографі)/iu,structures:/^конструкці/iu,props:/^реквізит/iu};
  return prefixes[kind]?.test(category.trim())??false;
}

function displayAssetName(asset) {
  const name=asset.name ?? '';
  if(!asset.import_id) return name;
  const withoutEdgeDashes=value=>value.replace(/^[‐‑‒–—−-]+\s+|\s+[‐‑‒–—−-]+$/gu,'');
  let shown=withoutEdgeDashes(name.replace(/\s+/gu,' ').trim());
  const closeQuote=({'"':'"','«':'»','“':'”','„':'“','‘':'’'})[shown[0]];
  const inner=shown.slice(1,-1).trim();
  if(closeQuote && shown.endsWith(closeQuote) && inner &&
     !inner.includes(shown[0]) && !inner.includes(closeQuote)) shown=withoutEdgeDashes(inner);
  // Sentence case for ordinary lowercase Ukrainian phrases. Preserve case in models and codes.
  if(/^[а-щьюяєіїґ]{3,} [а-щьюяєіїґ]{3,}[а-щьюяєіїґ ’ʼ'-]*$/u.test(shown)) {
    shown=shown[0].toLocaleUpperCase('uk')+shown.slice(1);
  }
  return shown || name;
}

function catalogConditionBadge(condition) {
  const key=conditions.includes(condition)?condition:'unknown';
  return `<span class="catalog-condition" data-condition="${key}">${esc(cond(condition)||'Стан не уточнено')}</span>`;
}
function confirmedLocation(a) {
  if (a.import_id) return 'Місце потребує уточнення';
  if (a.storage_address) return a.storage_address;
  if (a.location_type==='warehouse') return a.warehouse_id ? nameOf('warehouses',a.warehouse_id) : 'Місце потребує уточнення';
  if (a.location_type==='project') {
    const show=catalogStock.get(a.id)?.visible_physical_show_id;
    return show&&nameOf('shows',show)!=='—'?nameOf('shows',show):'На проєкті';
  }
  return ({in_transit:'У дорозі',contractor:'У підрядника',workshop:'У майстерні',
    repair:'У ремонті',temporary_storage:'На тимчасовому зберіганні'})[a.location_type] ?? 'Місце потребує уточнення';
}
function catalogMetrics() {
  const rows = catalogRows();
  const counted = rows.filter(a=>!a.import_id);
  return [
    ['Записів у каталозі',rows.length],
    ['Перевірено',counted.filter(a=>a.condition && a.condition!=='unverified').length],
    ['Не перевірено',rows.filter(a=>a.condition==='unverified').length],
    ['Пошкоджено',counted.filter(a=>a.condition==='damaged').length],
    ['На складах',counted.filter(a=>a.location_type==='warehouse'&&a.warehouse_id).length],
    ['На проєктах',counted.filter(a=>a.location_type==='project').length],
    ['Місце потребує уточнення',rows.filter(a=>confirmedLocation(a)==='Місце потребує уточнення').length]
  ];
}
function refreshCatalogMetrics() {
  const metrics=document.querySelector('#catalog-metrics');
  if(metrics) metrics.innerHTML=catalogMetrics().map(([label,n])=>`<div><small>${label}</small><strong>${n}</strong></div>`).join('');
}

async function fetchImportedCatalog(target, onUpdate) {
  if (me?.catalogPermissions?.['assets.view']!==true) return;
  const owner=me.id;
  try {
    let cursor=0;
    const rows=[];
    const incremental=!importedCatalog.length;
    while(target.isConnected && me?.id===owner) {
      const batch=await take(db.rpc('stage_import_catalog_page',{p_after:cursor}));
      if(!target.isConnected || me?.id!==owner) return;
      rows.push(...batch.map(row=>({...row,condition:'unverified'})));
      if(incremental || batch.length<250) {
        importedCatalog=rows;
        onUpdate();
      }
      if(batch.length<250) {
        target.textContent='';
        return;
      }
      const next=Number(batch.at(-1).import_id);
      if(!Number.isSafeInteger(next)||next<=cursor) throw Error('Некоректна сторінка каталогу');
      cursor=next;
    }
  } catch {
    if(target.isConnected) target.textContent='Не вдалося завантажити всі імпортовані позиції.';
  }
}

function catalogFilterOptions(key) {
  const [,title,table]=catalogFields.find(field=>field[0]===key);
  const options=table?refs[table]||[]:key==='availability'
    ?Object.entries(availabilityLabels).map(([id,name])=>({id,name}))
    :key==='favorite'?[{id:'selected',name:'В обраному'}]
    :key==='kind'?catalogSections.slice(1).map(([id,name])=>({id,name})):conditions.map(id=>({id,name:cond(id)}));
  return {title,options};
}
function catalogFilterLabel(key,value) {return catalogFilterOptions(key).options.find(x=>x.id===value)?.name ?? '';}

function refreshCatalogControls() {
  const count=catalogFields.filter(([key])=>catalog[key]).length;
  const counter=app.querySelector('#catalog-filter-count');
  counter.textContent=count||'';
  counter.hidden=!count;
  app.querySelector('#catalog-filters').classList.toggle('catalog-active',count>0);
  for(const group of app.querySelectorAll('.catalog-quick-group')) {
    const button=group.querySelector('[data-quick-filter]');
    const clear=group.querySelector('[data-clear-filter]');
    const [key,title]=catalogFields.find(([key])=>key===button.dataset.quickFilter);
    const value=catalogFilterLabel(key,catalog[key]);
    group.hidden=catalog.layout==='gallery'&&!['category','availability'].includes(key)&&!value;
    group.classList.toggle('catalog-active',Boolean(value));
    button.querySelector('.catalog-quick-value').textContent=value ||
      ({category:'Усі категорії',availability:'Наявність'})[key] || title;
    button.setAttribute('aria-label',value?`${title}: ${value}`:title);
    clear.hidden=!value;
    clear.setAttribute('aria-label',`Прибрати фільтр ${value}`);
  }
  app.querySelector('#catalog-sort span').textContent=catalogSorts.find(([value])=>value===catalog.sort)?.[1]||'Сортування';
  for(const button of app.querySelectorAll('[data-catalog-kind]')) {
    button.setAttribute('aria-pressed',String(catalog.kind===button.dataset.catalogKind));
  }
  for(const button of app.querySelectorAll('[data-catalog-layout]')) {
    button.setAttribute('aria-pressed',String(catalog.layout===button.dataset.catalogLayout));
  }
}

function applyCatalogFilters(values) {
  Object.assign(catalog,values);
  catalogVisible=36;
  refreshCatalogControls();
  liveResults();
}

function catalogChoiceList(key,options,selected) {
  return `<div class="catalog-choices" data-choices="${key}">${options.map(({id,name})=>
    `<button type="button" class="catalog-choice" data-choice="${esc(id)}" aria-pressed="${id===selected}">
      <span>${esc(name)}</span><span aria-hidden="true" class="catalog-choice-check">✓</span></button>`).join('')}</div>`;
}

function catalogOptions(key) {
  return [{id:'',name:'Усі'},...catalogFilterOptions(key).options];
}

function catalogSheet(title,content,actions='') {
  modal.classList.add('catalog-filter-sheet');
  modal.innerHTML=`<div class="catalog-sheet-header"><h2 id="catalog-filter-title">${title}</h2>
    <button type="button" data-close aria-label="Закрити панель">×</button></div>
    <div class="catalog-sheet-content">${content}</div>${actions}`;
  modal.setAttribute('aria-labelledby','catalog-filter-title');
  modal.querySelector('[data-close]').onclick=()=>modal.close();
  modal.addEventListener('close',()=>{
    if(modal.open) return;
    modal.classList.remove('catalog-filter-sheet');
    modal.removeAttribute('aria-labelledby');
  },{once:true});
  modal.showModal();
}

function openCatalogChooser(key) {
  const isSort=key==='sort';
  const title=isSort?'Сортування':catalogFilterOptions(key).title;
  const options=isSort?catalogSorts.map(([id,name])=>({id,name})):catalogOptions(key);
  catalogSheet(title,catalogChoiceList(key,options,catalog[key]));
  modal.querySelector('.catalog-choices').onclick=event=>{
    const choice=event.target.closest('[data-choice]');
    if(!choice) return;
    modal.close();
    applyCatalogFilters({[key]:choice.dataset.choice});
  };
}

function showCatalogFilters() {
  const draft=Object.fromEntries(catalogFields.map(([key])=>[key,catalog[key]]));
  const groups=catalogFields.map(([key,title])=>
    `<details class="catalog-filter-group">
      <summary>${title}<span class="catalog-group-value">${esc(catalogFilterLabel(key,draft[key]) || 'Усі')}</span></summary>
      ${catalogChoiceList(key,catalogOptions(key),draft[key])}
    </details>`).join('');
  catalogSheet('Фільтри',groups,`<div class="catalog-sheet-actions">
    <button type="button" data-reset>Скинути всі</button><button class="primary" type="button" data-apply>Застосувати</button></div>`);
  modal.querySelector('.catalog-sheet-content').onclick=event=>{
    const choice=event.target.closest('[data-choice]');
    if(!choice) return;
    const choices=choice.closest('[data-choices]');
    const key=choices.dataset.choices;
    draft[key]=choice.dataset.choice;
    for(const button of choices.querySelectorAll('[data-choice]')) {
      button.setAttribute('aria-pressed',String(choice===button));
    }
    choices.parentElement.querySelector('.catalog-group-value').textContent=catalogFilterLabel(key,draft[key])||'Усі';
  };
  modal.querySelector('[data-apply]').onclick=()=>{
    modal.close();
    applyCatalogFilters(draft);
  };
  modal.querySelector('[data-reset]').onclick=()=>{
    modal.close();
    applyCatalogFilters(Object.fromEntries(catalogFields.map(([key])=>[key,''])));
  };
}

function catalogThumbnail(a) {
  return `<span class="catalog-thumb" ${a.import_id?'':`data-thumb="${safeId(a.id)}"`}>
    <span class="catalog-thumb-empty" role="img" aria-label="Фото відсутнє">${ico('box')}</span></span>`;
}
function pumpThumbnails() {
  while(thumbnailRequests<4 && thumbnailQueue.length) {
    const el=thumbnailQueue.shift();
    if(!el.isConnected || !el.dataset.thumb) continue;
    thumbnailRequests++;
    (async()=>{
      const assetId=el.dataset.thumb;
      const owner=me?.id;
      const cached=catalogPhotoUrls.get(assetId);
      let url=cached?.expires>Date.now() ? cached.url : null;
      if(!url) {
        const row=await take(db.from('asset_photos').select('storage_path').eq('asset_id',assetId)
          .order('is_primary',{ascending:false}).order('created_at',{ascending:false}).order('id').limit(1).maybeSingle());
        if(!el.isConnected || me?.id!==owner || !row) return;
        const signed=await take(db.storage.from('asset-photos').createSignedUrl(row.storage_path,300));
        if(!el.isConnected || me?.id!==owner || !signed?.signedUrl) return;
        url=signed.signedUrl;
        if(catalogPhotoUrls.size>=200) catalogPhotoUrls.delete(catalogPhotoUrls.keys().next().value);
        catalogPhotoUrls.set(assetId,{url,expires:Date.now()+240000});
      }
      const image=document.createElement('img');
      image.alt='Фото майна';
      image.decoding='async';
      image.onload=()=>{ if(el.isConnected) el.replaceChildren(image); };
      image.src=url;
    })().catch(()=>{}).finally(()=>{thumbnailRequests--;pumpThumbnails();});
  }
}
function observeThumbnails(container) {
  thumbnailObserver?.disconnect();
  thumbnailQueue=[];
  if(!('IntersectionObserver' in window)) return;
  thumbnailObserver=new IntersectionObserver(entries=>{
    for(const {target,isIntersecting} of entries) if(isIntersecting) {
      thumbnailObserver.unobserve(target);
      thumbnailQueue.push(target);
    }
    pumpThumbnails();
  },{rootMargin:'120px'});
  for(const el of container.querySelectorAll('[data-thumb]')) thumbnailObserver.observe(el);
}

function liveResults() {
  const container=document.querySelector('#liveresults');
  if(!container) return;
  const query=catalog.query.trim().toLocaleLowerCase('uk');
  const aiTerms=aiSearchTerms.map(term=>term.toLocaleLowerCase('uk'));
  const matching=catalogRows().map(a=>{
    const name=displayAssetName(a);
    const searchable=[name,a.name,a.inventory_number,a.qr_code,a.material,a.color,a.description,a.show_hint,a.warehouse_hint,a.category_hint,
      nameOf('categories',a.category_id),nameOf('shows',a.show_id),nameOf('warehouses',a.warehouse_id),...(a.tags||[])]
      .join(' ').toLocaleLowerCase('uk');
    return {asset:a,name,searchable,score:aiTerms.filter(term=>searchable.includes(term)).length};
  }).filter(({asset:a,searchable,score})=>{
    return searchable.includes(query) && (!aiTerms.length || score>0)
      && catalogKindMatches(a,catalog.kind)
      && (!catalog.category || a.category_id===catalog.category)
      && (!catalog.show || a.show_id===catalog.show)
      && (!catalog.warehouse || a.warehouse_id===catalog.warehouse)
      && (!catalog.condition || a.condition===catalog.condition)
      && (!catalog.availability || availabilityOf(a)===catalog.availability)
      && (!catalog.favorite || catalogFavorites.has(catalogItemKey(a)));
  });
  const sort=catalog.sort;
  matching.sort(({asset:a,name:an,score:as},{asset:b,name:bn,score:bs})=>{
    if(aiTerms.length && as!==bs) return bs-as;
    const ordering=sort==='name' ? catalogComparison.compare(an,bn)
      : sort.endsWith('_at') ? (Date.parse(b[sort])||0)-(Date.parse(a[sort])||0)
      : catalogComparison.compare(a[sort]??'',b[sort]??'');
    return ordering || catalogComparison.compare(a.inventory_number,b.inventory_number);
  });
  container.className=catalog.layout==='gallery'?'asset-grid':'asset-list';
  const count=matching.length;
  const noun=({one:'позицію',few:'позиції',many:'позицій'})[catalogPlural.select(count)]||'позицій';
  document.querySelector('#livecount').textContent=`Знайдено ${count} ${noun}`;
  container.replaceChildren();
  if(count&&catalog.layout==='list'){
    const head=document.createElement('div');
    head.className='catalog-table-heading';
    head.setAttribute('aria-hidden','true');
    head.innerHTML='<span>Майно</span><span>Інв. номер</span><span>Шоу</span><span>Місце</span><span>Кількість</span><span>Стан</span>';
    container.append(head);
  }
  for(const {asset:a,name} of matching.slice(0,catalogVisible)) {
    const item=document.createElement('button');
    item.type='button';
    item.className='card catalog-item';
    const show=a.show_id?nameOf('shows',a.show_id):(a.show_hint||'');
    const showLabel=show&&show!=='—'?`${show}${a.import_id?' (за джерелом)':''}`:'Шоу не вказано';
    const badge=catalog.layout==='gallery'?catalogStockBadge(a):catalogConditionBadge(a.condition);
    const number=esc(a.inventory_number||'Без номера');
    const code=`<span class="catalog-identifier" title="${number}">${number}</span>`;
    const category=a.category_id?nameOf('categories',a.category_id):a.category_hint;
    const quantity=esc(a.quantity==null?'—':quantityLabel(a));
    item.setAttribute('aria-label',name+', '+(a.inventory_number||'без інвентарного номера'));
    item.innerHTML=catalog.layout==='list'
      ? `<span class="catalog-list-picture">${catalogThumbnail(a)}</span><span class="catalog-item-info">
        <strong class="catalog-list-name">${esc(name)}</strong><small class="catalog-list-code">${code}</small>
        <small class="catalog-list-show">${ico('layers')}${esc(showLabel)}</small><small class="catalog-list-place">${ico('pin')}${esc(confirmedLocation(a))}</small>
      </span><span class="catalog-item-side"><strong aria-label="${esc(quantityLabel(a))}">${a.quantity==null?'—':esc(quantityLabel(a))}</strong>${badge}</span>
      <span class="catalog-chevron" aria-hidden="true">›</span>`
      : `<span class="catalog-grid-photo">${catalogThumbnail(a)}${badge}</span><span class="catalog-item-info">
        <strong class="catalog-grid-title">${esc(name)}</strong><small class="catalog-grid-category" title="${esc(category)}">${esc(category)}</small>
        <span class="catalog-grid-meta"><small>${ico('box')}${code}</small><small title="${esc(quantityLabel(a))}">${ico('layers')}<span>${quantity}</span></small></span></span>`;
    item.onclick=()=>{
      catalogScroll=window.scrollY;
      returnToCatalog=true;
      active=a;
      go('detail');
    };
    if(catalog.layout==='gallery'){
      const card=document.createElement('div');
      card.className='catalog-grid-card';
      card.append(item,catalogFavoriteButton(a,liveResults));
      container.append(card);
    }else container.append(item);
  }
  if(!matching.length) container.textContent='Немає майна за цими параметрами.';
  if(matching.length>catalogVisible) {
    const more=document.createElement('button');
    more.className='full catalog-more';
    more.textContent='Показати ще';
    more.onclick=()=>{catalogVisible+=36;liveResults();};
    container.append(more);
  }
  observeThumbnails(container);
}

function renderCatalog() {
  const restore=returnToCatalog;
  returnToCatalog=false;
  app.innerHTML=`
    <div class="catalog-title"><h1>Каталог</h1>${createOK()?'<button class="primary catalog-add" id="catalog-add" aria-label="Додати майно">＋ <span>Додати</span></button>':''}</div>
    <div class="catalog-search" ${catalog.query?'':'hidden'}><input type="search" aria-label="Пошук майна" placeholder="Назва, номер, тег" value="${esc(catalog.query)}"></div>
    <div class="catalog-ai-actions">
      <button type="button" id="catalog-ai-open" aria-haspopup="dialog" hidden>${ico('search')} Пошук з AI</button>
      ${aiSearchTerms.length?`<button type="button" id="catalog-ai-clear">Очистити AI-пошук ×</button>`:''}</div>
    ${catalog.layout==='gallery'?`<div class="catalog-kinds" role="group" aria-label="Розділи каталогу">
      ${catalogKinds.map(([key,label,icon])=>`<button type="button" data-catalog-kind="${key}">${ico(icon)}${label}</button>`).join('')}
    </div>`:''}
    <div class="catalog-filter-bar"><div class="catalog-quick" aria-label="Швидкі фільтри">
      ${catalogFields.filter(([key])=>!['favorite','kind'].includes(key)).map(([key])=>`<div class="catalog-quick-group">
      <button type="button" data-quick-filter="${key}" aria-haspopup="dialog">
        <span class="catalog-quick-value"></span><span class="stage-chevron" aria-hidden="true"></span></button>
      <button type="button" data-clear-filter="${key}" hidden>×</button></div>`).join('')}</div>
      <button type="button" class="stage-control" id="catalog-sort" aria-label="Сортування" aria-haspopup="dialog">${ico('sort')}<span></span> <span class="stage-chevron" aria-hidden="true"></span></button>
    </div>
    <div class="catalog-result-bar">
      <span id="livecount" aria-live="polite"></span>
      <button type="button" class="stage-control" id="catalog-filters" aria-label="Фільтри" aria-haspopup="dialog">${ico('filter')}<span id="catalog-filter-count" hidden></span></button>
    <details class="card catalog-overview"><summary>Майно та склад</summary><div class="catalog-overview-body"><div id="catalog-metrics" class="catalog-metrics"></div>
      <button type="button" onclick="go('reservations')">Бронювання</button>
      <button type="button" onclick="go('operations')">Складські операції</button>
      <button type="button" onclick="go('shows')">Шоу та склади</button>
      ${intakeRole()?'<button type="button" onclick="go(\'import-intake\')">Майно потребує уточнення</button>':''}</div></details>
      <div class="catalog-view-toggle" role="group" aria-label="Вигляд каталогу">
      <button type="button" data-catalog-layout="gallery" aria-label="Сітка">${ico('catalog')}</button>
      <button type="button" data-catalog-layout="list" aria-label="Список">${ico('list')}</button></div></div>
    <p id="import-catalog-status" class="catalog-status" aria-live="polite"></p>
    <p id="catalog-browse-status" class="catalog-status" aria-live="polite"></p><div id="liveresults"></div>`;
  const add=app.querySelector('#catalog-add');
  if(add) add.onclick=()=>liveForm();
  app.querySelector('#catalog-filters').onclick=()=>showCatalogFilters();
  app.querySelector('input[type=search]').oninput=e=>{
    aiSearchTerms=[];
    app.querySelector('#catalog-ai-clear')?.remove();
    applyCatalogFilters({query:e.target.value});
  };
  const assistant=app.querySelector('#catalog-ai-open');
  assistant.onclick=openCatalogAssistant;
  checkCatalogAssistant(assistant);
  const clearAI=app.querySelector('#catalog-ai-clear');
  if(clearAI) clearAI.onclick=()=>{aiSearchTerms=[];clearAI.remove();applyCatalogFilters({});};
  app.querySelector('#catalog-sort').onclick=()=>openCatalogChooser('sort');
  for(const button of app.querySelectorAll('[data-catalog-kind]')) button.onclick=()=>applyCatalogFilters({kind:button.dataset.catalogKind});
  for(const button of app.querySelectorAll('[data-quick-filter]')) button.onclick=()=>openCatalogChooser(button.dataset.quickFilter);
  for(const button of app.querySelectorAll('[data-clear-filter]')) button.onclick=()=>{
    applyCatalogFilters({[button.dataset.clearFilter]:''});
    button.previousElementSibling.focus();
  };
  for(const button of app.querySelectorAll('[data-catalog-layout]')) button.onclick=()=>{catalog.layout=catalogLayoutPreference(button.dataset.catalogLayout);renderCatalog();};
  refreshCatalogControls();
  refreshCatalogMetrics();
  liveResults();
  if(restore) requestAnimationFrame(()=>{if(page==='catalog') scrollTo(0,catalogScroll);});
  const status=app.querySelector('#import-catalog-status');
  if(!importedCatalog.length && me?.catalogPermissions?.['assets.view']===true) status.textContent='Завантаження імпортованих позицій…';
  fetchImportedCatalog(status,()=>{refreshCatalogMetrics();liveResults();});
  refreshCatalogBrowse(app.querySelector('#catalog-browse-status'),liveResults);
}

let locationTab='shows';
let selectedLocation=null;
let locationStatus='all';

const locationSections={
  shows:{title:'Шоу',single:'Шоу',filter:'show',field:'show_id'},
  warehouses:{title:'Склади',single:'Склад',filter:'warehouse',field:'warehouse_id'}
};

function locationCounts(table,id) {
  const matched=catalogRows().filter(asset=>asset[locationSections[table].field]===id);
  const registered=matched.filter(asset=>!asset.import_id);
  return {
    verified:registered.filter(asset=>asset.condition && asset.condition!=='unverified'
      && (table!=='warehouses' || asset.location_type==='warehouse')).length,
    unverified:registered.filter(asset=>asset.condition==='unverified').length,
    imported:matched.length-registered.length
  };
}

function locationMetrics(counts) {
  return `<div class="stage-metrics">
    <div class="stage-section"><small>Перевірені</small><strong>${counts.verified}</strong></div>
    <div class="stage-section"><small>Не перевірені</small><strong>${counts.unverified}</strong></div>
    <div class="stage-section"><small>За джерелом Excel</small><strong>${counts.imported}</strong></div></div>`;
}

const locationReadFields={
  shows:'id,name,status,description,cover_url,venue,starts_on,ends_on,revision,is_planned',
  warehouses:'id,name,address,description,is_active,kind,cover_url,revision'
};
const locationRecord=(table,row)=>table==='shows'&&row.is_planned?{...row,status:'planned'}:row;
const showStateLabels={active:'Активне',planned:'Підготовка',paused:'Призупинено',archived:'Архів'};
const warehouseKindLabels={main:'Основний',mobile:'Виїзний',archive:'Архів'};
const locationDateFormat=new Intl.DateTimeFormat('uk-UA',{day:'numeric',month:'short',year:'numeric',timeZone:'UTC'});

function showDateRange(entry){
  if(entry.starts_on && entry.ends_on) return locationDateFormat.formatRange(new Date(entry.starts_on),new Date(entry.ends_on));
  if(entry.starts_on) return 'З '+locationDateFormat.format(new Date(entry.starts_on));
  if(entry.ends_on) return 'До '+locationDateFormat.format(new Date(entry.ends_on));
  return '';
}

function canSaveLocation(table,action){
  return me?.catalogPermissions?.[table+'.view']===true&&me.catalogPermissions[table+'.'+action]===true;
}

function renderLocationHeader(){
  const add=document.querySelector('#stage-location-add');
  add.hidden=page!=='shows'||!canSaveLocation(locationTab,'create');
  if(add.hidden) return;
  add.setAttribute('aria-label',locationTab==='shows'?'Додати шоу':'Додати склад');
  add.onclick=()=>locationEditor(locationTab);
}

function locationEditor(table,entry){
  const show=table==='shows';
  if(!canSaveLocation(table,entry?'edit':'create')) return;
  const options=(list,selected)=>Object.entries(list).map(([value,label])=>
    `<option value="${value}" ${value===selected?'selected':''}>${label}</option>`).join('');
  const title=show?(entry?'Редагувати шоу':'Нове шоу'):(entry?'Редагувати склад':'Новий склад');
  form(title,`
    <div class="task-editor-block"><label>Назва<input name="name" maxlength="160" required value="${esc(entry?.name)}"></label></div>
    <div class="task-editor-block"><label>Опис<textarea name="description" maxlength="5000">${esc(entry?.description)}</textarea></label></div>
    ${show?`<div class="task-editor-block"><label>Стан<select name="status">${options(showStateLabels,entry?.status??'planned')}</select></label>
      <label>Локація<input name="venue" maxlength="240" value="${esc(entry?.venue)}"></label></div>
      <div class="task-editor-pair">
        <div class="task-editor-block"><label>Початок<input name="starts" type="date" value="${esc(entry?.starts_on)}"></label></div>
        <div class="task-editor-block"><label>Завершення<input name="ends" type="date" value="${esc(entry?.ends_on)}"></label></div>
      </div>`:
      `<div class="task-editor-block"><label>Тип складу<select name="kind"><option value="">Не вказано</option>${options(warehouseKindLabels,entry?.kind)}</select></label>
      <label>Адреса<input name="address" maxlength="300" value="${esc(entry?.address)}"></label></div>`}
    <div class="task-editor-block"><label>Обкладинка<input name="cover" type="url" inputmode="url" autocomplete="off" placeholder="https://" maxlength="2048" value="${esc(entry?.cover_url)}"></label></div>
    <p class="location-form-error" data-location-error role="alert"></p>`,async values=>{
    try{
      const value=key=>values.get(key)?.trim()||null;
      const params={p_id:entry?.id??null,p_revision:entry?.revision??null,p_name:value('name'),
        p_description:value('description'),p_cover_url:value('cover')};
      if(show) Object.assign(params,{p_status:value('status'),p_venue:value('venue'),p_starts:value('starts'),p_ends:value('ends')});
      else Object.assign(params,{p_kind:value('kind'),p_address:value('address')});
      const savedId=await take(db.rpc(show?'stage_save_show':'stage_save_warehouse',params));
      try{
        const saved=locationRecord(table,await take(db.from(table).select(locationReadFields[table]).eq('id',savedId).single()));
        refs[table]=[...(refs[table]||[]).filter(row=>row.id!==saved.id),saved].sort((a,b)=>a.name.localeCompare(b.name,'uk'));
        selectedLocation={table,entry:saved};
        page='location-detail';
        toast(show?'Шоу збережено.':'Склад збережено.');
      }catch{
        toast('Зміни збережено. Оновіть сторінку, щоб побачити картку.');
      }
      return true;
    }catch(error){
      modal.querySelector('[data-location-error]').textContent=error.message||'Не вдалося зберегти зміни.';
      return false;
    }
  },true);
  modal.querySelector('form').classList.add('stage-task-form','location-editor');
}

function locationCover(parent,entry) {
  const cover=document.createElement('div');
  cover.className='location-cover';
  cover.innerHTML=ico('shows');
  if(entry.cover_url){
    try {
      const url=new URL(entry.cover_url);
      if(url.protocol==='https:'&&!url.username&&!url.password){
        const image=document.createElement('img');
        image.alt='';
        image.loading='lazy';
        image.referrerPolicy='no-referrer';
        image.onerror=()=>image.remove();
        image.src=url.href;
        cover.append(image);
      }
    } catch {}
  }
  parent.prepend(cover);
}

function renderCatalogLocations() {
  const warehouse=locationTab==='warehouses';
  const statusFilters=warehouse?{all:'Усі склади',main:'Основні',mobile:'Виїзні',archive:'Архів'}:
    {all:'Усі шоу',active:'Активні',planned:'Підготовка',archived:'Архів'};
  const filterIcons={all:warehouse?'catalog':'shows',main:'home',mobile:'transfer',archive:'box',active:'check',planned:'calendar',archived:'box'};
  const entries=refs[locationTab]||[];
  const stateOf=entry=>warehouse?(entry.kind||(entry.is_active===false?'archive':null)):entry.status;
  const otherTable=warehouse?'shows':'warehouses';
  if(!warehouse&&entries.some(entry=>entry.status==='paused')) statusFilters.paused='Призупинені';
  app.innerHTML=`<div class="location-list-heading"><h1>${warehouse?'Склади':'Список шоу'}</h1>
    ${me?.catalogPermissions?.[otherTable+'.view']? `<button type="button" data-location-tab="${otherTable}">${locationSections[otherTable].title}</button>`:''}</div>
    <div class="location-search" hidden><input type="search" id="locations-search" aria-label="Пошук шоу або складу" placeholder="Пошук за назвою"></div>
    <div class="location-filters" role="group" aria-label="Стани">
     ${Object.entries(statusFilters).map(([status,title])=>`<button type="button" data-location-status="${status}"
      aria-pressed="${status===locationStatus}">${ico(filterIcons[status]||'calendar')}${title} (${status==='all'?entries.length:entries.filter(item=>stateOf(item)===status).length})</button>`).join('')}
    </div><p id="location-load" class="catalog-status" aria-live="polite"></p><div id="catalog-locations" class="catalog-location-list"></div>
    ${warehouse?`<section class="stage-section"><h2 class="location-compact-heading">Загалом на складах</h2><div id="warehouse-summary"></div></section>
       <h2 class="location-compact-heading">Швидкі дії</h2><div class="location-quick">
       <button type="button" onclick="go('lookup')">${ico('lookup')} Сканувати майно</button>
       ${me?.catalogPermissions?.['movements.transfer']?`<button type="button" onclick="go('stock')">${ico('transfer')} Переміщення між складами</button>`:''}
       ${me?.catalogPermissions?.['inventory.view']?`<button type="button" onclick="go('inventory')">${ico('clipboard')} Інвентаризація</button>`:''}</div>`:''}`;
  const root=app.querySelector('#catalog-locations');
  const search=app.querySelector('#locations-search');
  const update=()=>{
    const query=search.value.trim().toLocaleLowerCase('uk');
    root.replaceChildren();
    for(const entry of entries) {
      if(!entry.name.toLocaleLowerCase('uk').includes(query) || (locationStatus!=='all'&&locationStatus!==stateOf(entry))) continue;
      const counts=locationCounts(locationTab,entry.id);
      const card=document.createElement('article');
      card.className='card catalog-location-entry';
      const button=document.createElement('button');
      button.type='button';
      button.className='catalog-location-card';
      const show=locationTab==='shows';
      const state=show?showStateLabels[entry.status]:warehouseKindLabels[stateOf(entry)]||(entry.is_active===false?'Архів':'');
      const dates=show?showDateRange(entry):'';
      const place=show?entry.venue:entry.address;
      button.innerHTML=`<span class="location-card-copy"><strong>${esc(entry.name)}</strong>
        ${state?`<span class="stage-pill" data-tone="${entry.status==='active'?'done':entry.status==='planned'?'waiting':''}">${state}</span>`:''}
        ${dates?`<small>${ico('calendar')}${esc(dates)}</small>`:''}
        ${place?`<small>${ico('pin')}${esc(place)}</small>`:''}
        ${warehouse || !dates&&!place ?`<small>${ico('box')}${counts.verified+counts.unverified+counts.imported} позицій</small>`:''}</span>
        <span aria-hidden="true">›</span>`;
      locationCover(button,entry);
      button.onclick=()=>{
        selectedLocation={table:locationTab,entry};
        go('location-detail');
      };
      card.append(button);
      if(canSaveLocation(locationTab,'edit')){
        const edit=document.createElement('button');
        edit.type='button';
        edit.className='location-quick-edit';
        edit.setAttribute('aria-label','Редагувати '+entry.name);
        edit.innerHTML=ico('more');
        edit.onclick=()=>locationEditor(locationTab,entry);
        card.append(edit);
      }
      root.append(card);
    }
    if(!root.children.length) root.textContent='Немає доступних записів за цим пошуком.';
    const summary=app.querySelector('#warehouse-summary');
    if(summary){
      const combined={verified:0,unverified:0,imported:0};
      for(const entry of entries){
        const counts=locationCounts('warehouses',entry.id);
        for(const key of Object.keys(combined)) combined[key]+=counts[key];
      }
      summary.innerHTML=locationMetrics(combined);
    }
  };
  for(const button of app.querySelectorAll('[data-location-tab]')) button.onclick=()=>{
    locationTab=button.dataset.locationTab;
    locationStatus='all';
    renderLocationHeader();
    renderCatalogLocations();
  };
  const statuses=[...app.querySelectorAll('[data-location-status]')];
  for(const button of statuses) button.onclick=()=>{
    locationStatus=button.dataset.locationStatus;
    statuses.forEach(choice=>choice.setAttribute('aria-pressed',String(choice===button)));
    update();
  };
  search.oninput=update;
  update();
  fetchImportedCatalog(app.querySelector('#location-load'),update);
}

function renderLocationDetail() {
  const {table,entry}=selectedLocation;
  const section=locationSections[table];
  const show=table==='shows';
  app.innerHTML=`<div id="location-cover"></div>
    <div class="location-detail-heading"><h1>${esc(entry.name)}</h1>
      ${canSaveLocation(table,'edit')?`<button type="button" id="location-edit">${ico('tool')} Редагувати</button>`:''}</div>
    <div id="location-meta"></div>
    <div class="location-detail-actions">
      ${show?`<button type="button" aria-current="page" id="location-overview">${ico('list')} Огляд</button>
        <button type="button" id="location-tasks">${ico('calendar')} Завдання</button>`:''}
      <button type="button" id="location-collection" aria-label="Переглянути майно">${ico('box')} ${show?'Майно':'Переглянути майно'}</button>
      ${show?`<button type="button" id="location-files-tab" aria-controls="show-files">${ico('document')} Файли</button>`:''}
    </div>
    <div id="location-information" aria-live="polite"></div>
    <div id="location-summary"></div><div id="location-related"></div><p id="location-catalog-load" class="catalog-status"></p>`;
  const edit=app.querySelector('#location-edit');
  if(edit) edit.onclick=()=>locationEditor(table,entry);
  if(show){
    app.querySelector('#location-overview').onclick=()=>app.querySelector('#location-information').scrollIntoView({block:'nearest'});
    app.querySelector('#location-tasks').onclick=()=>showLocationTasks(entry,false);
    app.querySelector('#location-files-tab').onclick=()=>app.querySelector('#show-files').focus();
  }
  app.querySelector('#location-collection').onclick=()=>{
    catalog.query='';
    aiSearchTerms=[];
    for(const [field] of catalogFields) catalog[field]='';
    catalog[section.filter]=entry.id;
    catalogVisible=36;
    go('catalog');
  };
  const summary=app.querySelector('#location-summary');
  const related=app.querySelector('#location-related');
  const update=()=>{
    summary.innerHTML=locationMetrics(locationCounts(table,entry.id));
    const items=catalogRows().filter(asset=>asset[section.field]===entry.id).slice(0,4);
    if(!items.length) return;
    related.innerHTML='<h2 class="location-compact-heading">Майно</h2><div class="location-related-list"></div>';
    const list=related.lastElementChild;
    items.forEach(asset=>{
      const button=document.createElement('button');
      button.type='button';
      button.className='card';
      button.innerHTML=`${catalogThumbnail(asset)}<strong>${esc(displayAssetName(asset))}</strong>`;
      button.onclick=()=>{active=asset;go('detail');};
      list.append(button);
    });
    observeThumbnails(list);
  };
  update();
  fetchImportedCatalog(app.querySelector('#location-catalog-load'),update);
  const info=app.querySelector('#location-information');
  const state=show?showStateLabels[entry.status]:warehouseKindLabels[entry.kind]||(entry.is_active===false?'Архів':'');
  const dates=show?showDateRange(entry):'';
  const place=show?entry.venue:entry.address;
  if(show||entry.cover_url) locationCover(app.querySelector('#location-cover'),entry);
  app.querySelector('#location-meta').innerHTML=`
    ${state?`<span class="stage-pill" data-tone="${entry.status==='active'?'done':entry.status==='planned'?'waiting':''}">${state}</span>`:''}
    <div>${dates?`<span>${ico('calendar')}${esc(dates)}</span>`:''}${place?`<span>${ico('pin')}${esc(place)}</span>`:''}</div>`;
  info.innerHTML=`
    ${entry.description?`<section class="stage-section"><h2>Опис</h2><p>${esc(entry.description)}</p></section>`:''}
    ${show?`<section class="stage-section location-schedule">
       <div><h2>Графік</h2><button type="button" id="location-calendar">${ico('calendar')} Дивитись календар</button></div>
       <div id="show-phases">Завантаження графіка…</div>
     </section>
     <section class="stage-section show-file-section" id="show-files" tabindex="-1" aria-labelledby="show-files-heading">
       <div class="show-file-heading"><h2 id="show-files-heading">${ico('document')} Файли<span data-show-file-count></span></h2>
       ${canSaveLocation(table,'edit')?'<button type="button" id="show-add-file">＋ Додати</button>':''}</div>
       <div class="stage-attachments" id="show-files-list">Завантаження…</div>
     </section>`:''}`;
  if(show){
    app.querySelector('#location-calendar').onclick=()=>showLocationTasks(entry,true);
    loadShowWorkspace(entry,app.querySelector('#show-phases'),app.querySelector('#show-files'));
  }
}

function showLocationTasks(entry,wantCalendar){
  taskShowFilter=entry.id;
  taskMode=wantCalendar?'calendar':'active';
  if(wantCalendar&&entry.starts_on) calendarDate=new Date(entry.starts_on+'T12:00:00');
  go('tasks');
}
