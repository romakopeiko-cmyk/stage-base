'use strict';

let authScreen = '';
const authSetupKey = 'stage-base-password-setup';

const stagePasswordMinimum=6;

function stagePasswordFields(){
  const field=(name,label)=>`<label class="auth-label"><span id="password-${name}-label">${label}</span><span class="loginfield">${ico('lock')}<input
    name="${name}" type="password" autocomplete="new-password" aria-labelledby="password-${name}-label" aria-describedby="password-${name}-error">
    ${typeof passwordToggle==='function'?passwordToggle():''}</span>
    <small class="password-field-error" id="password-${name}-error" aria-live="polite"></small></label>`;
  return `<p class="demohint">Щонайменше ${stagePasswordMinimum} символів.</p>`
    +field('password','Новий пароль')+field('confirm','Повторіть пароль');
}

function setStagePasswordError(form,name,message){
  form.querySelector('#password-'+name+'-error').textContent=message;
  form.elements[name].setAttribute('aria-invalid',String(Boolean(message)));
}

function validateStagePassword(form,values){
  const password=values.get('password')||'';
  const confirm=values.get('confirm')||'';
  const length=[...password].length<stagePasswordMinimum?`Введіть щонайменше ${stagePasswordMinimum} символів.`:'';
  const mismatch=!confirm?'Повторіть пароль.':password!==confirm?'Паролі не збігаються.':'';
  setStagePasswordError(form,'password',length);
  setStagePasswordError(form,'confirm',mismatch);
  if(length||mismatch) form.elements[length?'password':'confirm'].focus();
  return !length&&!mismatch;
}


function passwordSetupState(value) {
  try {
    if (value === null) sessionStorage.removeItem(authSetupKey);
    else if (value) sessionStorage.setItem(authSetupKey,JSON.stringify(value));
    else return JSON.parse(sessionStorage.getItem(authSetupKey) || 'null');
  } catch { return null; }
}

function showAuthScreen(screen) {
  authScreen = screen;
  render();
}

function showRecoveryRequest() { showAuthScreen('request'); }

function authScreenMarkup() {
  const setup = authScreen === 'invite' || authScreen === 'recovery';
  const invalid = authScreen === 'invalid';
  const heading = invalid ? 'Посилання недійсне' : authScreen === 'invite' ? 'Створіть пароль'
    : setup ? 'Новий пароль' : 'Відновлення пароля';
  const fields = invalid
    ? '<p>Посилання прострочене або вже використане. Попросіть адміністратора надіслати нове запрошення або відновіть пароль.</p>'
    : setup
      ? stagePasswordFields()
      : '<label class="auth-label">Електронна пошта<span class="loginfield">'+ico('mail')+'<input name="email" type="email" autocomplete="email" required></span></label>';
  return `<form class="loginform" ${setup?'novalidate':''} onsubmit="submitAuthScreen(event)"><h1>${heading}</h1>${fields}
    <p class="auth-feedback" role="status"></p>
    ${invalid ? '' : `<button class="primary" type="submit">${setup?'Зберегти пароль':'Надіслати посилання'}</button>`}
    <button class="auth-link" type="button" onclick="leaveAuthScreen()">До входу</button></form>`;
}

async function submitAuthScreen(event) {
  event.preventDefault();
  const mode = authScreen;
  const authForm = event.currentTarget;
  const button = authForm.querySelector('[type=submit]');
  if (!button || button.disabled) return;
  const values = new FormData(authForm);
  const feedback = authForm.querySelector('.auth-feedback');
  button.disabled = true;
  feedback.textContent = '';
  try {
    if (mode === 'request') {
      await take(db.auth.resetPasswordForEmail(values.get('email').trim(),{redirectTo:new URL('./',location.href).href}));
      feedback.textContent = 'Якщо для цієї адреси існує акаунт, надіслано посилання для відновлення.';
      return;
    }
    if(!validateStagePassword(authForm,values)) return;
    const setup=passwordSetupState();
    if (mode==='invite' && (setup?.attempt || setup?.checkLegacy)) {
      if (!await take(db.rpc('stage_v2_password_setup_allowed',{p_attempt:setup.attempt||null}))) {
        await db.auth.signOut({scope:'local'});
        passwordSetupState(null);
        showAuthScreen('invalid');
        return;
      }
    }
    if (!setup?.passwordSet) {
      await take(db.auth.updateUser({password:values.get('password')}));
      if (setup) passwordSetupState({...setup,passwordSet:true});
    }
    if (setup?.attempt && !await take(db.rpc('stage_v2_claim_invitation',{p_attempt:setup.attempt}))) {
      await db.auth.signOut({scope:'local'});
      passwordSetupState(null);
      showAuthScreen('invalid');
      return;
    }
    passwordSetupState(null);
    authScreen = '';
    try {
      await loadLive();
      go(me ? 'tasks' : 'login');
      if (me) toast('Пароль збережено.');
    } catch (error) {
      await db.auth.signOut({scope:'local'});
      me = null;
      showAuthScreen(error.code === 'PGRST116' ? 'invalid' : '');
      if (error.code !== 'PGRST116') toast('Пароль збережено. Спробуйте увійти ще раз.');
    }
  } catch (error) {
    if (mode!=='request' && ['weak_password','same_password','validation_failed'].includes(error.code)) {
      setStagePasswordError(authForm,'password',error.code==='same_password'
        ?'Новий пароль має відрізнятися від поточного.':'Пароль не відповідає вимогам сервера. Спробуйте довший пароль.');
      return;
    }
    feedback.textContent = error.code === 'weak_password' ? 'Виберіть надійніший пароль.'
      : error.code === 'same_password' ? 'Новий пароль має відрізнятися від поточного.'
      : error.code === 'over_email_send_rate_limit' ? 'Досягнуто ліміту пошти Supabase. Спробуйте пізніше.'
      : mode === 'request' ? 'Не вдалося надіслати посилання. Спробуйте пізніше.'
      : 'Не вдалося зберегти пароль. Перевірте підключення або запросіть нове посилання.';
  } finally { button.disabled = false; }
}

async function leaveAuthScreen() {
  if (authScreen === 'invite' || authScreen === 'recovery') {
    await db.auth.signOut({scope:'local'});
    passwordSetupState(null);
  }
  showAuthScreen('');
}

async function openStageSession() {
  const hash = new URLSearchParams(location.hash.slice(1));
  const query = new URLSearchParams(location.search);
  const mode = hash.get('type');
  const callback = mode === 'invite' || mode === 'recovery';
  const attempt = query.get('stage_invite');
  const setup = attempt ? 'invite' : mode;
  if (callback || attempt || hash.has('error_code') || hash.has('error') || query.has('error_code') || query.has('error')) {
    const url = new URL(location.href);
    url.hash = '';
    for (const key of ['stage_invite','error','error_code','error_description']) url.searchParams.delete(key);
    history.replaceState(history.state,'',url);
    if (!callback || (attempt && !/^[a-f0-9-]{36}$/i.test(attempt)) || !hash.get('access_token') || !hash.get('refresh_token')) {
      showAuthScreen('invalid');
      return;
    }
    const {data,error} = await db.auth.setSession({
      access_token:hash.get('access_token'),refresh_token:hash.get('refresh_token')
    });
    if (error || !data.session) {
      showAuthScreen('invalid');
      return;
    }
    if (setup==='invite' && !await take(db.rpc('stage_v2_password_setup_allowed',{p_attempt:attempt}))) {
      await db.auth.signOut({scope:'local'});
      showAuthScreen('invalid');
      return;
    }
    passwordSetupState({mode:setup,id:data.session.user.id,attempt,checkLegacy:setup==='invite'&&!attempt});
    showAuthScreen(setup);
    return;
  }
  const saved = passwordSetupState();
  if (saved) {
    const {data:{session}} = await db.auth.getSession();
    if (session?.user.id === saved.id && (saved.mode === 'invite' || saved.mode === 'recovery')) {
      showAuthScreen(saved.mode);
      return;
    }
    passwordSetupState(null);
  }
  await loadLive();
  if (me) go('tasks');
}
