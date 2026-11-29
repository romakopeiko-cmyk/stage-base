'use strict';

function assetArchiveParams(asset){
  return {p_asset:asset.import_id?null:asset.id,p_import:asset.import_id||null};
}

async function requestAssetArchive(asset){
  try{
    const params=assetArchiveParams(asset);
    const people=await take(db.rpc('stage_asset_archive_people',params));
    if(!people.length){toast('Немає доступного погоджувача для цього запиту.');return;}
    form('Запит на видалення',`<p>${esc(displayAssetName(asset))}</p>
      <label>Причина<textarea name="reason" maxlength="2000" required></textarea></label>
      <label>Хто погоджує<select name="approver" required><option value="">Оберіть адміністратора</option>
      ${people.map(p=>`<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('')}</select></label>
      <p class="team-note">Позиція залишиться в каталозі до погодження.</p>
      <p class="team-error" role="alert"></p>`,async values=>{
      try{
        await take(db.rpc('stage_request_asset_archive',{...params,p_approver:values.get('approver'),p_reason:values.get('reason')}));
        toast('Запит надіслано на погодження.');
        return true;
      }catch(error){
        modal.querySelector('[role=alert]').textContent=error.code==='23505'?'Для цієї позиції вже є активний запит.':
          'Не вдалося надіслати запит. Перевірте причину й доступ погоджувача.';
        return false;
      }
    },true);
    modal.querySelector('[type=submit]').textContent='Надіслати запит';
  }catch(error){fail(error);}
}

async function openAssetArchiveReview(id,token=null){
  try{
    const params={p_request:id,p_token:token};
    const request=await take(db.rpc('stage_get_asset_archive',params));
    if(request.status!=='pending'){
      toast(request.status==='approved'?'Запит уже погоджено.':'Запит уже відхилено.');
      return;
    }
    form('Погодження видалення майна',`<h3>${esc(request.name)}</h3><p>${esc(request.reason)}</p>
      <label>Рішення<select name="decision" required><option value="">Оберіть рішення</option>
        <option value="approve">Погодити</option><option value="decline">Відхилити</option></select></label>
      <p class="team-note">У разі погодження позиція зникне з активного каталогу. Облікова історія і файли збережуться.</p>
      <p class="team-error" role="alert"></p>`,async values=>{
      try{
        const approve=values.get('decision')==='approve';
        await take(db.rpc('stage_decide_asset_archive',{...params,p_approve:approve}));
        if(approve){
          records=records.filter(asset=>asset.id!==request.asset_id);
          importedCatalog=importedCatalog.filter(asset=>String(asset.import_id)!==String(request.import_id));
        }
        toast(approve?'Запит погоджено.':'Запит відхилено.');
        return true;
      }catch(error){
        modal.querySelector('[role=alert]').textContent=error.code==='23514'?error.message:
          'Запит недоступний, уже розглянутий або посилання прострочене.';
        return false;
      }
    },true);
    modal.querySelector('[type=submit]').textContent='Зберегти рішення';
  }catch{toast('Запит недоступний, уже розглянутий або посилання прострочене.');}
}

let pendingArchiveLink;
function readAssetArchiveLink(){
  const hash=new URLSearchParams(location.hash.slice(1));
  if(!hash.has('asset-archive')) return;
  const id=hash.get('asset-archive'),token=hash.get('key');
  history.replaceState(history.state,'',location.pathname+location.search);
  if(safeId(id)&&/^[0-9a-f-]{72}$/i.test(token||'')) pendingArchiveLink={id,token};
}

function openPendingAssetArchive(){
  if(!pendingArchiveLink||!me) return;
  const {id,token}=pendingArchiveLink;
  pendingArchiveLink=null;
  openAssetArchiveReview(id,token);
}
