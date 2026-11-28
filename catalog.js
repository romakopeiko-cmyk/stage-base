'use strict';

const catalogFields = [
  ['category','Категорія','categories'], ['show','Шоу','shows'],
  ['warehouse','Склад','warehouses'], ['condition','Стан',null]
];
const catalogSorts = [['name','За назвою'],['inventory_number','За інвентарним номером'],
  ['created_at','За датою додавання'],['updated_at','Нещодавно змінені']];
const catalogComparison = new Intl.Collator('uk',{numeric:true,sensitivity:'base'});
const quantityLabel = a => a.quantity == null || a.quantity === '' ? 'Кількість не уточнено' : [a.quantity,a.unit].filter(Boolean).join(' ');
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
function confirmedLocation(a) {
  if (a.import_id) return 'Місце потребує уточнення';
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
  const counter=document.querySelector('#catalog-filter-count');
  if(counter) {
    counter.textContent=count||'';
    counter.hidden=!count;
  }
  const chips=document.querySelector('#catalog-chips');
  if(!chips) return;
  chips.replaceChildren();
  for(const [key] of catalogFields) {
    if(!catalog[key]) continue;
    const label=catalogFilterLabel(key,catalog[key]);
    if(!label) continue;
    const chip=document.createElement('button');
    chip.type='button';
    chip.textContent=label+' ×';
    chip.setAttribute('aria-label','Прибрати фільтр '+label);
    chip.onclick=()=>catalogFilter(key,'');
    chips.append(chip);
  }
  for(const button of app.querySelectorAll('[data-quick-filter]')) {
    button.setAttribute('aria-pressed',String(Boolean(catalog[button.dataset.quickFilter])));
  }
  for(const button of app.querySelectorAll('[data-catalog-layout]')) {
    button.setAttribute('aria-pressed',String(catalog.layout===button.dataset.catalogLayout));
  }
}
function catalogFilter(key,value) {
  catalog[key]=value;
  catalogVisible=36;
  refreshCatalogControls();
  liveResults();
}

function showCatalogFilters(only) {
  const keys=only?[only]:catalogFields.map(([key])=>key);
  modal.classList.add('catalog-filter-sheet');
  const selects=keys.map(key=>{
    const {title,options}=catalogFilterOptions(key);
    return `<label>${title}<select name="${key}"><option value="">Усі</option>${options.map(({id,name})=>
      `<option value="${esc(id)}" ${catalog[key]===id?'selected':''}>${esc(name)}</option>`).join('')}</select></label>`;
  }).join('');
  modal.innerHTML=`<h2 id="catalog-filter-title">${only?catalogFilterOptions(only).title:'Фільтри'}</h2>
    <form>${selects}<div class="catalog-sheet-actions"><button class="primary" type="submit">Застосувати</button>
    <button type="button" data-reset>${only?'Скинути фільтр':'Скинути фільтри'}</button>
    <button type="button" data-close>Скасувати</button></div></form>`;
  modal.setAttribute('aria-labelledby','catalog-filter-title');
  modal.querySelector('form').onsubmit=event=>{
    event.preventDefault();
    const values=new FormData(event.target);
    for(const key of keys) catalog[key]=values.get(key);
    catalogVisible=36;
    modal.close();
    refreshCatalogControls();
    liveResults();
  };
  modal.querySelector('[data-reset]').onclick=()=>{
    for(const key of keys) catalog[key]='';
    catalogVisible=36;
    modal.close();
    refreshCatalogControls();
    liveResults();
  };
  modal.querySelector('[data-close]').onclick=()=>modal.close();
  modal.addEventListener('close',()=>{
    modal.classList.remove('catalog-filter-sheet');
    modal.removeAttribute('aria-labelledby');
  },{once:true});
  modal.showModal();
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
  const matching=catalogRows().filter(a=>{
    const searchable=[a.name,a.inventory_number,a.qr_code,a.material,a.color,a.show_hint,a.warehouse_hint,a.category_hint,...(a.tags||[])];
    return searchable.join(' ').toLocaleLowerCase('uk').includes(query)
      && (!catalog.category || a.category_id===catalog.category)
      && (!catalog.show || a.show_id===catalog.show)
      && (!catalog.warehouse || a.warehouse_id===catalog.warehouse)
      && (!catalog.condition || a.condition===catalog.condition);
  });
  const sort=catalog.sort;
  matching.sort((a,b)=>{
    const ordering=sort.endsWith('_at') ? (Date.parse(b[sort])||0)-(Date.parse(a[sort])||0)
      : catalogComparison.compare(a[sort]??'',b[sort]??'');
    return ordering || catalogComparison.compare(a.inventory_number,b.inventory_number);
  });
  container.className=catalog.layout==='gallery'?'asset-grid':'asset-list';
  document.querySelector('#livecount').textContent=matching.length+' позицій';
  container.replaceChildren();
  for(const a of matching.slice(0,catalogVisible)) {
    const item=document.createElement('button');
    item.type='button';
    item.className='card catalog-item';
    const show=a.show_id?nameOf('shows',a.show_id):(a.show_hint||'');
    item.innerHTML=`${catalogThumbnail(a)}<span class="catalog-item-info">
      <strong>${esc(a.name)}</strong><small>${esc(a.inventory_number)} · ${esc(quantityLabel(a))}</small>
      ${catalog.layout==='list'?`<small>${esc(show?`${show}${a.import_id?' (за джерелом)':''} · `:'')}${esc(confirmedLocation(a))}</small>`:''}
      <span class="badge warn">${esc(cond(a.condition))}</span></span>`;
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
      <button type="button" id="catalog-filters">${ico('filter')} Фільтри <span id="catalog-filter-count" hidden></span></button></div>
    <div class="catalog-quick" aria-label="Швидкі фільтри">${catalogFields.map(([key,label])=>`<button type="button" data-quick-filter="${key}">${label} <span aria-hidden="true">⌄</span></button>`).join('')}</div>
    <div id="catalog-chips" class="catalog-chips"></div>
    <details class="card catalog-overview"><summary>Майно та склад</summary><div id="catalog-metrics" class="catalog-metrics"></div>
      <button type="button" onclick="go('reservations')">Бронювання</button>
      <button type="button" onclick="go('shows')">Шоу та склади</button>
      ${intakeRole()?'<button type="button" onclick="go(\'import-intake\')">Майно потребує уточнення</button>':''}</details>
    <div class="catalog-result-bar"><p id="livecount" aria-live="polite"></p>
      <select id="catalog-sort" aria-label="Сортування">${catalogSorts.map(([value,label])=>`<option value="${value}" ${catalog.sort===value?'selected':''}>${label}</option>`).join('')}</select>
      <div class="catalog-view-toggle" role="group" aria-label="Вигляд каталогу">
      <button type="button" data-catalog-layout="gallery" aria-label="Сітка">${ico('catalog')}</button>
      <button type="button" data-catalog-layout="list" aria-label="Список">${ico('list')}</button></div></div>
    <p id="import-catalog-status" class="catalog-status" aria-live="polite"></p><div id="liveresults"></div>`;
  const add=app.querySelector('#catalog-add');
  if(add) add.onclick=()=>liveForm();
  app.querySelector('#catalog-filters').onclick=()=>showCatalogFilters();
  app.querySelector('input[type=search]').oninput=e=>catalogFilter('query',e.target.value);
  app.querySelector('#catalog-sort').onchange=e=>catalogFilter('sort',e.target.value);
  for(const button of app.querySelectorAll('[data-quick-filter]')) button.onclick=()=>showCatalogFilters(button.dataset.quickFilter);
  for(const button of app.querySelectorAll('[data-catalog-layout]')) button.onclick=()=>catalogFilter('layout',catalogLayoutPreference(button.dataset.catalogLayout));
  refreshCatalogControls();
  refreshCatalogMetrics();
  liveResults();
  if(restore) requestAnimationFrame(()=>{if(page==='catalog') scrollTo(0,catalogScroll);});
  const status=app.querySelector('#import-catalog-status');
  if(!importedCatalog.length && me?.catalogPermissions?.['assets.view']===true) status.textContent='Завантаження імпортованих позицій…';
  fetchImportedCatalog(status,()=>{refreshCatalogMetrics();liveResults();});
}

function renderCatalogLocations() {
  app.innerHTML='<h1>Шоу та склади</h1><p id="location-load" class="catalog-status" aria-live="polite"></p><div id="catalog-locations"></div>';
  const root=app.querySelector('#catalog-locations');
  const update=()=>{
    const rows=catalogRows();
    root.replaceChildren();
    for(const [table,label,key] of [['shows','Шоу','show_id'],['warehouses','Склади','warehouse_id']]) {
      const section=document.createElement('section');
      section.className='catalog-location-list';
      section.innerHTML=`<h2>${label}</h2>`;
      for(const entry of refs[table]||[]) {
        const matched=rows.filter(a=>a[key]===entry.id);
        const imported=matched.filter(a=>a.import_id).length;
        const confirmed=matched.length-imported;
        const button=document.createElement('button');
        button.className='card catalog-location-card';
        button.innerHTML=`<strong>${esc(entry.name)}</strong><small>${confirmed} облікових записів${imported?` · ${imported} за джерелом, потребують уточнення`:''}</small>`;
        button.onclick=()=>{
          catalog.query='';
          for(const [field] of catalogFields) catalog[field]='';
          catalog[table==='shows'?'show':'warehouse']=entry.id;
          catalogVisible=36;
          go('catalog');
        };
        section.append(button);
      }
      root.append(section);
    }
  };
  update();
  fetchImportedCatalog(app.querySelector('#location-load'),update);
}
