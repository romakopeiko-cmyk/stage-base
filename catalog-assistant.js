'use strict';

let aiAvailableFor=null;
let aiSearchTerms=[];
let aiCapabilityCheck;

async function checkCatalogAssistant(button) {
  if (me?.catalogPermissions?.['assets.view']!==true || !db.functions) return;
  const user=me.id;
  try {
    if(aiCapabilityCheck?.user!==user || aiCapabilityCheck.expires<=Date.now()){
      aiCapabilityCheck={user,expires:Date.now()+60000,
        request:take(db.functions.invoke('stage-catalog-assistant?capability=1',{body:{}}))};
    }
    const result=await aiCapabilityCheck.request;
    if (me?.id!==user) return;
    if(result.enabled!==true){aiAvailableFor=null;return;}
    aiAvailableFor=user;
    if (button.isConnected) button.hidden=false;
  } catch {}
}

function assistantImageData(file) {
  if (!file?.size || !['image/jpeg','image/png','image/webp'].includes(file.type) || file.size>2_100_000) {
    throw Error('Оберіть фото JPEG, PNG або WebP до 2 МБ.');
  }
  return new Promise((resolve,reject)=>{
    const reader=new FileReader();
    reader.onload=()=>resolve(reader.result);
    reader.onerror=()=>reject(Error('Не вдалося прочитати фото.'));
    reader.readAsDataURL(file);
  });
}

async function requestCatalogAssistance(body) {
  try { return await take(db.functions.invoke('stage-catalog-assistant',{body})); }
  catch (error) {
    const detail=await error.context?.json?.().catch(()=>null);
    throw Error(detail?.message || 'AI тимчасово недоступний.');
  }
}

function openCatalogAssistant() {
  form('Пошук з AI',`<label>Що знайти?<input name="prompt" maxlength="500" placeholder="Наприклад, дерев’яна арка для сцени"></label>
    <label>Або додайте фото<input name="reference" type="file" accept="image/jpeg,image/png,image/webp"></label>
    <p><small>Текст або вибране фото обробляє OpenAI. Пошук виконується серед доступних вам записів.</small></p>
    <p role="status" data-ai-feedback></p>`,async fields=>{
    const status=modal.querySelector('[data-ai-feedback]');
    const prompt=fields.get('prompt').trim();
    const file=fields.get('reference');
    const hasPhoto=Boolean(file?.size);
    status.textContent='Обробляємо запит…';
    try {
      if (!hasPhoto&&!prompt) throw Error('Опишіть реквізит або додайте фото.');
      const request=hasPhoto?{mode:'reference',image:await assistantImageData(file)}:{mode:'search',prompt};
      const result=await requestCatalogAssistance(request);
      if (!status.isConnected || !modal.open) return false;
      const terms=[...new Set([...(result.terms||[]),...(result.tags||[]),result.material,result.color]
        .filter(term=>typeof term==='string'&&term.trim().length>=2).map(term=>term.trim().toLocaleLowerCase('uk')))];
      if (!terms.length) throw Error('Не вдалося визначити пошукові ознаки.');
      aiSearchTerms=terms;
      catalog.query='';
      catalogVisible=36;
      return true;
    } catch(error) {status.textContent=error.message;return false;}
  });
  modal.querySelector('[type=submit]').textContent='Знайти';
}

function bindCatalogPhotoDraft(asset) {
  if (asset || aiAvailableFor!==me?.id || !modal.querySelector('[name=photo]')) return;
  const editor=modal.querySelector('form');
  const panel=document.createElement('details');
  panel.className='stage-section';
  panel.innerHTML=`<summary>Запропонувати опис за фото</summary>
    <p><small>Фото з форми обробляє OpenAI після натискання «Проаналізувати». Ви вирішуєте, які поля застосувати.</small></p>
    <button type="button" data-ai-draft>Проаналізувати</button>
    <div data-ai-suggestions aria-live="polite"></div>`;
  editor.prepend(panel);
  const output=panel.querySelector('[data-ai-suggestions]');
  const button=panel.querySelector('[data-ai-draft]');
  button.onclick=async()=>{
    if (button.disabled) return;
    button.disabled=true;
    output.textContent='Аналізуємо фото…';
    try {
      const image=await assistantImageData(editor.elements.namedItem('photo').files[0]);
      const draft=await requestCatalogAssistance({mode:'draft',image});
      if (!output.isConnected || !modal.open) return;
      const fields=[
        ['name','Назва',draft.name],['description','Опис',draft.description],
        ['color','Колір',draft.color],['material','Матеріал',draft.material],['tags','Теги',draft.tags.join(', ')]
      ];
      const category=(refs.categories||[]).find(item=>item.name.toLocaleLowerCase('uk')===draft.category.toLocaleLowerCase('uk'));
      if (category) fields.splice(1,0,['category_id','Категорія',category.id,category.name]);
      const candidates=fields.filter(([, ,value])=>value);
      output.replaceChildren();
      if (!candidates.length) {output.textContent='Не вдалося запропонувати характеристики.';return;}
      if (draft.category && !category) {
        const note=document.createElement('p');
        note.textContent='Категорія від AI: '+draft.category+'. Виберіть відповідну наявну категорію.';
        output.append(note);
      }
      for (const [key,label,value,text=value] of candidates) {
        const choice=document.createElement('label');
        choice.className='stage-task-check';
        const checkbox=document.createElement('input');
        checkbox.type='checkbox';
        checkbox.dataset.target=key;
        checkbox.value=value;
        choice.append(checkbox,document.createTextNode(label+': '+text));
        output.append(choice);
      }
      const apply=document.createElement('button');
      apply.type='button';
      apply.textContent='Застосувати вибране';
      apply.onclick=()=>{
        for (const input of output.querySelectorAll('input:checked')) editor.elements.namedItem(input.dataset.target).value=input.value;
        toast('Перевірте поля перед збереженням.');
      };
      output.append(apply);
    } catch(error) { output.textContent=error.message; }
    finally {button.disabled=false;}
  };
}
