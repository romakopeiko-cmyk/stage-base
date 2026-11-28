'use strict';

let authScreen = '';
const authSetupKey = 'stage-base-password-setup';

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
  const passwordField = (name,label) => `<label class="auth-label">${label}<span class="loginfield">${ico('lock')}<input name="${name}" type="password" autocomplete="new-password" minlength="12" required>${typeof passwordToggle==='function'?passwordToggle():''}</span></label>`;
  const fields = invalid
    ? '<p>Посилання прострочене або вже використане. Попросіть адміністратора надіслати нове запрошення або відновіть пароль.</p>'
    : setup
      ? '<p class="demohint">Щонайменше 12 символів.</p>'+passwordField('password','Новий пароль')+passwordField('confirm','Повторіть пароль')
      : '<label class="auth-label">Електронна пошта<span class="loginfield">'+ico('mail')+'<input name="email" type="email" autocomplete="email" required></span></label>';
  return `<form class="loginform" onsubmit="submitAuthScreen(event)"><h1>${heading}</h1>${fields}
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
    if (values.get('password') !== values.get('confirm')) {
      feedback.textContent = 'Паролі не збігаються.';
      return;
    }
    await take(db.auth.updateUser({password:values.get('password')}));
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
    feedback.textContent = error.code === 'weak_password' ? 'Виберіть надійніший пароль.'
      : error.code === 'same_password' ? 'Новий пароль має відрізнятися від поточного.'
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
  const setup = mode === 'invite' || mode === 'recovery';
  if (setup || hash.has('error_code') || hash.has('error') || query.has('error_code')) {
    const url = new URL(location.href);
    url.hash = '';
    for (const key of ['error','error_code','error_description']) url.searchParams.delete(key);
    history.replaceState(history.state,'',url);
    if (!setup || !hash.get('access_token') || !hash.get('refresh_token')) {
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
    passwordSetupState({mode,id:data.session.user.id});
    showAuthScreen(mode);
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
