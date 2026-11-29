'use strict';

const availabilityLabels={
  available:'В наявності',limited:'Обмежена кількість',unavailable:'Недоступне',unverified:'Не перевірено'
};

let catalogFavorites=new Set();
let catalogStock=new Map();
const favoriteWrites=new Set();
let favoriteAccount=null;
let favoriteRevision=0;

function resetCatalogBrowse(){
  favoriteAccount=null;
  favoriteRevision++;
  catalogFavorites.clear();
  catalogStock.clear();
  favoriteWrites.clear();
}

function catalogItemKey(asset){
  return asset.import_id?'i:'+asset.import_id:'a:'+asset.id;
}

function availabilityOf(asset){
  return asset.import_id||asset.condition==='unverified'?'unverified':catalogStock.get(asset.id)?.state??null;
}

async function refreshCatalogBrowse(status,refresh){
  if(me?.catalogPermissions?.['assets.view']!==true) return;
  const owner=me.id;
  const snapshot=records;
  const revision=favoriteRevision;
  const relevant=()=>status.isConnected&&me?.id===owner&&records===snapshot;
  try{
    const keys=await take(db.rpc('stage_catalog_favorites'));
    if(!relevant()) return;
    if(!Array.isArray(keys)) throw Error('Некоректна відповідь обраного');
    if(revision===favoriteRevision) catalogFavorites=new Set(keys);
    favoriteAccount=owner;
    const next=new Map();
    for(let cursor=0;cursor<snapshot.length;cursor+=250){
      const part=await take(db.rpc('stage_catalog_stock_now',{p_assets:snapshot.slice(cursor,cursor+250).map(asset=>asset.id)}));
      if(!relevant()) return;
      if(!Array.isArray(part)) throw Error('Некоректна відповідь залишків');
      for(const item of part) next.set(item.asset_id,item);
    }
    catalogStock=next;
    status.textContent='';
    refresh();
  }catch{
    if(relevant()){
      if(favoriteAccount!==owner) catalogFavorites=new Set();
      catalogStock=new Map();
      status.textContent='Не вдалося оновити доступність і обране.';
      refresh();
    }
  }
}

function catalogFavoriteButton(asset,refresh){
  const key=catalogItemKey(asset);
  const button=document.createElement('button');
  button.type='button';
  button.className='catalog-favorite';
  button.innerHTML=ico('heart');
  const setState=()=>{
    const favorite=catalogFavorites.has(key);
    button.setAttribute('aria-pressed',String(favorite));
    button.setAttribute('aria-label',favorite?'Прибрати з обраного':'Додати в обране');
    button.disabled=favoriteWrites.has(key);
    button.hidden=favoriteAccount!==me?.id;
  };
  setState();
  button.onclick=async()=>{
    if(!me||favoriteWrites.has(key)) return;
    const principal=me.id;
    const favorite=!catalogFavorites.has(key);
    favoriteRevision++;
    favoriteWrites.add(key);
    setState();
    try{
      await take(db.rpc('stage_set_catalog_favorite',{p_item:key,p_favorite:favorite}));
      if(me?.id!==principal) return;
      if(favorite) catalogFavorites.add(key); else catalogFavorites.delete(key);
      favoriteWrites.delete(key);
      setState();
      if(page==='catalog'&&catalog.favorite) refresh();
    }catch(error){if(me?.id===principal) fail(error)}
    finally{
      if(me?.id===principal){
        favoriteWrites.delete(key);
        setState();
      }
    }
  };
  return button;
}

function catalogStockBadge(asset){
  const state=availabilityOf(asset);
  const icon=({available:'check',limited:'info',unavailable:'lock',unverified:'info'})[state];
  return Object.hasOwn(availabilityLabels,state)
    ? `<span class="catalog-condition catalog-stock-badge" data-stock="${state}">${ico(icon)}<span>${availabilityLabels[state]}</span></span>`
    :catalogConditionBadge(asset.condition);
}
