'use strict';

const catalogFields = [
  ['category','Категорія','categories'], ['show','Шоу','shows'],
  ['warehouse','Склад','warehouses'], ['condition','Стан',null]
];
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
  if (a.location_type==='project') return 'На проєкті';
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
  const options=table?refs[table]||[]:conditions.map(id=>({id,name:cond(id)}));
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
    group.classList.toggle('catalog-active',Boolean(value));
    button.querySelector('.catalog-quick-value').textContent=value || title;
    button.setAttribute('aria-label',value?`${title}: ${value}`:title);
    clear.hidden=!value;
    clear.setAttribute('aria-label',`Прибрати фільтр ${value}`);
  }
  app.querySelector('#catalog-sort span').textContent=catalogSorts.find(([value])=>value===catalog.sort)?.[1]||'Сортування';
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
    <span aria-hidden="true">${ico('box')}</span><small>Фото відсутнє</small></span>`;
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
  const matching=catalogRows().map(asset=>({asset,name:displayAssetName(asset)})).filter(({asset:a,name})=>{
    const searchable=[name,a.name,a.description,a.inventory_number,a.qr_code,a.material,a.color,
      a.show_hint,a.warehouse_hint,a.category_hint,...(a.tags||[])].join(' ').toLocaleLowerCase('uk');
    return searchable.includes(query) && (!aiSearchTerms.length ||
      aiSearchTerms.some(term=>searchable.includes(term.toLocaleLowerCase('uk'))))
      && (!catalog.category || a.category_id===catalog.category)
      && (!catalog.show || a.show_id===catalog.show)
      && (!catalog.warehouse || a.warehouse_id===catalog.warehouse)
      && (!catalog.condition || a.condition===catalog.condition);
  });
  const sort=catalog.sort;
  matching.sort(({asset:a,name:an},{asset:b,name:bn})=>{
    const ordering=sort==='name' ? catalogComparison.compare(an,bn)
      : sort.endsWith('_at') ? (Date.parse(b[sort])||0)-(Date.parse(a[sort])||0)
      : catalogComparison.compare(a[sort]??'',b[sort]??'');
    return ordering || catalogComparison.compare(a.inventory_number,b.inventory_number);
  });
  container.className=catalog.layout==='gallery'?'asset-grid':'asset-list';
  document.querySelector('#livecount').textContent=matching.length+' позицій';
  container.replaceChildren();
  for(const {asset:a,name} of matching.slice(0,catalogVisible)) {
    const item=document.createElement('button');
    item.type='button';
    item.className='card catalog-item';
    const show=a.show_id?nameOf('shows',a.show_id):(a.show_hint||'');
    const showLabel=show&&show!=='—'?`${show}${a.import_id?' (за джерелом)':''}`:'Шоу не вказано';
    const badge=catalogConditionBadge(a.condition);
    const number=esc(a.inventory_number||'Без інвентарного номера');
    item.innerHTML=`${catalogThumbnail(a)}<span class="catalog-item-info">
      <span class="catalog-item-heading"><strong>${esc(name)}</strong>${catalog.layout==='list'?badge:''}</span>
      <small class="catalog-item-meta">${number} · ${esc(quantityLabel(a))}</small>
      ${catalog.layout==='list'? `<small class="catalog-item-place">${esc(showLabel)} · ${esc(confirmedLocation(a))}</small>` : badge}</span>`;
    item.onclick=()=>{
      catalogScroll=window.scrollY;
      returnToCatalog=true;
      active=a;
      go('detail');
    };
    container.append(item);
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
    <div class="catalog-title"><h1>Каталог майна</h1>${createOK()?'<button class="primary catalog-add" id="catalog-add" aria-label="Додати майно">＋ <span>Додати</span></button>':''}</div>
    <div class="catalog-search"><input type="search" aria-label="Пошук майна" placeholder="Назва, номер, тег" value="${esc(catalog.query)}">
      <button type="button" id="catalog-filters" aria-haspopup="dialog">${ico('filter')} Фільтри <span id="catalog-filter-count" hidden></span></button></div>
    <div class="stage-segments"><button type="button" id="catalog-ai" hidden>Пошук з AI</button>
      ${aiSearchTerms.length?'<button type="button" id="clear-ai-search">Скинути AI-пошук</button>':''}</div>
    <div class="catalog-quick" aria-label="Швидкі фільтри">${catalogFields.map(([key])=>`<div class="catalog-quick-group">
      <button type="button" data-quick-filter="${key}" aria-haspopup="dialog">
        <span class="catalog-quick-value"></span><span aria-hidden="true">⌄</span></button>
      <button type="button" data-clear-filter="${key}" hidden>×</button></div>`).join('')}</div>
    <details class="card catalog-overview"><summary>Майно та склад</summary><div id="catalog-metrics" class="catalog-metrics"></div>
      <button type="button" onclick="go('reservations')">Бронювання</button>
      <button type="button" onclick="go('operations')">Складські операції</button>
      <button type="button" onclick="go('shows')">Шоу та склади</button>
      ${intakeRole()?'<button type="button" onclick="go(\'import-intake\')">Майно потребує уточнення</button>':''}</details>
    <div class="catalog-result-bar"><p id="livecount" aria-live="polite"></p>
      <button type="button" id="catalog-sort" aria-label="Сортування" aria-haspopup="dialog"><span></span> <span aria-hidden="true">⌄</span></button>
      <div class="catalog-view-toggle" role="group" aria-label="Вигляд каталогу">
      <button type="button" data-catalog-layout="gallery" aria-label="Сітка">${ico('catalog')}</button>
      <button type="button" data-catalog-layout="list" aria-label="Список">${ico('list')}</button></div></div>
    <p id="import-catalog-status" class="catalog-status" aria-live="polite"></p><div id="liveresults"></div>`;
  const assistant=app.querySelector('#catalog-ai');
  assistant.onclick=openCatalogAssistant;
  checkCatalogAssistant(assistant);
  const clearAssistant=app.querySelector('#clear-ai-search');
  if(clearAssistant) clearAssistant.onclick=()=>{aiSearchTerms=[];renderCatalog();};
  const add=app.querySelector('#catalog-add');
  if(add) add.onclick=()=>liveForm();
  app.querySelector('#catalog-filters').onclick=()=>showCatalogFilters();
  app.querySelector('input[type=search]').oninput=e=>{
    if(aiSearchTerms.length) {
      aiSearchTerms=[];
      clearAssistant?.remove();
    }
    applyCatalogFilters({query:e.target.value});
  };
  app.querySelector('#catalog-sort').onclick=()=>openCatalogChooser('sort');
  for(const button of app.querySelectorAll('[data-quick-filter]')) button.onclick=()=>openCatalogChooser(button.dataset.quickFilter);
  for(const button of app.querySelectorAll('[data-clear-filter]')) button.onclick=()=>{
    applyCatalogFilters({[button.dataset.clearFilter]:''});
    button.previousElementSibling.focus();
  };
  for(const button of app.querySelectorAll('[data-catalog-layout]')) button.onclick=()=>applyCatalogFilters({layout:catalogLayoutPreference(button.dataset.catalogLayout)});
  refreshCatalogControls();
  refreshCatalogMetrics();
  liveResults();
  if(restore) requestAnimationFrame(()=>{if(page==='catalog') scrollTo(0,catalogScroll);});
  const status=app.querySelector('#import-catalog-status');
  if(!importedCatalog.length && me?.catalogPermissions?.['assets.view']===true) status.textContent='Завантаження імпортованих позицій…';
  fetchImportedCatalog(status,()=>{refreshCatalogMetrics();liveResults();});
}

let locationTab='shows';
let selectedLocation=null;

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

function renderCatalogLocations() {
  app.innerHTML=`<h1>${locationSections[locationTab].title}</h1><div class="stage-segments" role="group" aria-label="Місця">
    ${Object.entries(locationSections).map(([table,section])=>`<button type="button" data-location-tab="${table}"
      aria-pressed="${locationTab===table}">${section.title}</button>`).join('')}</div>
    <input type="search" id="locations-search" aria-label="Пошук шоу або складу" placeholder="Пошук за назвою">
    <p id="location-load" class="catalog-status" aria-live="polite"></p><div id="catalog-locations" class="catalog-location-list"></div>`;
  const root=app.querySelector('#catalog-locations');
  const search=app.querySelector('#locations-search');
  const update=()=>{
    const query=search.value.trim().toLocaleLowerCase('uk');
    root.replaceChildren();
    for(const entry of refs[locationTab]||[]) {
      if(!entry.name.toLocaleLowerCase('uk').includes(query)) continue;
      const counts=locationCounts(locationTab,entry.id);
      const button=document.createElement('button');
      button.type='button';
      button.className='card catalog-location-card stage-tile';
      button.innerHTML=`<strong>${esc(entry.name)}</strong><span aria-hidden="true">›</span>
        <small>${counts.verified} перевірено · ${counts.unverified} не перевірено${counts.imported?` · ${counts.imported} за джерелом`:''}</small>`;
      button.onclick=()=>{
        selectedLocation={table:locationTab,entry};
        go('location-detail');
      };
      root.append(button);
    }
    if(!root.children.length) root.textContent='Немає доступних записів за цим пошуком.';
  };
  for(const button of app.querySelectorAll('[data-location-tab]')) button.onclick=()=>{
    locationTab=button.dataset.locationTab;
    renderCatalogLocations();
  };
  search.oninput=update;
  update();
  fetchImportedCatalog(app.querySelector('#location-load'),update);
}

async function renderLocationDetail() {
  const {table,entry}=selectedLocation;
  const section=locationSections[table];
  const show=table==='shows';
  app.innerHTML=`<button class="back" type="button" id="location-back">← ${section.title}</button>
    <h1>${esc(entry.name)}</h1><div id="location-information" aria-live="polite"></div>
    <div id="location-summary"></div><div class="stage-task-actions">
      <button class="primary" type="button" id="location-collection">Переглянути майно</button>
    </div><p id="location-catalog-load" class="catalog-status"></p>`;
  app.querySelector('#location-back').onclick=()=>go('shows');
  app.querySelector('#location-collection').onclick=()=>{
    catalog.query='';
    for(const [field] of catalogFields) catalog[field]='';
    catalog[section.filter]=entry.id;
    catalogVisible=36;
    go('catalog');
  };
  const summary=app.querySelector('#location-summary');
  const update=()=>{summary.innerHTML=locationMetrics(locationCounts(table,entry.id));};
  update();
  fetchImportedCatalog(app.querySelector('#location-catalog-load'),update);
  const info=app.querySelector('#location-information');
  try {
    const data=await take(db.from(table).select(show?'description,status,cover_url':'description,address,is_active')
      .eq('id',entry.id).maybeSingle());
    if(!info.isConnected || !data) return;
    const states={active:'Активне',planned:'Заплановане',archived:'Архівне',completed:'Завершене'};
    info.innerHTML=`<section class="stage-section">
      ${show && states[data.status] ? `<span class="stage-pill" data-tone="${data.status==='active'?'done':''}">${states[data.status]}</span>` : ''}
      ${!show && data.address ? `<p>${esc(data.address)}</p>` : ''}
      ${data.description ? `<p>${esc(data.description)}</p>` : ''}</section>`;
    if(show && data.cover_url) {
      let url;
      try { url=new URL(data.cover_url,location.href); } catch { return; }
      if(url.protocol!=='https:') return;
      const image=document.createElement('img');
      image.className='stage-photo-cover';
      image.alt='';
      image.referrerPolicy='no-referrer';
      image.onerror=()=>image.remove();
      image.src=url.href;
      info.firstElementChild.prepend(image);
    }
  } catch(error) {
    if(info.isConnected) info.textContent='Не вдалося завантажити деталі.';
  }
}
