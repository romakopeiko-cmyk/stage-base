const pagesOrigin = 'https://romakopeiko-cmyk.github.io';
const productionBackend = 'https://xyjbhmoeczfzxplfvjtu.supabase.co';
const stagingBackend = 'https://cnkwvrxlvvtmfiubtyks.supabase.co';

Deno.serve(async request => {
  const origin = request.headers.get('Origin') ?? '';
  const local = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
  const pages = origin === pagesOrigin;
  const headers = {
    'Access-Control-Allow-Origin': local || pages ? origin : 'null',
    'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Cache-Control': 'no-store',
    'Content-Type': 'application/json',
    'Vary': 'Origin'
  };
  const respond = (status: number, message: string, code?: string) =>
    new Response(JSON.stringify({message,code}),{status,headers});
  if (!local && !pages) return respond(403,'Адреса застосунку недоступна.');
  if (request.method === 'OPTIONS') return new Response(null,{status:204,headers});
  if (request.method !== 'POST') return respond(405,'Метод недоступний.');
  const authorization = request.headers.get('Authorization');
  if (!authorization?.startsWith('Bearer ')) return respond(401,'Потрібно увійти.');
  const base = Deno.env.get('SUPABASE_URL')?.replace(/\/$/,'');
  const anon = Deno.env.get('SUPABASE_ANON_KEY');
  const privileged = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!base || !anon || !privileged) return respond(503,'Авторизацію не налаштовано.');
  const backend = new URL(base);
  const compatibleLocal = local && backend.protocol === 'http:' &&
    (['127.0.0.1','localhost','kong'].includes(backend.hostname) || backend.hostname.startsWith('supabase_kong_'));
  const redirect = pages && backend.origin === productionBackend ? pagesOrigin+'/stage-base/'
    : pages && backend.origin === stagingBackend ? pagesOrigin+'/stage-base/staging/'
    : compatibleLocal ? origin+'/' : null;
  if (!redirect) return respond(403,'Адреса сервера не відповідає цьому застосунку.');

  try {
    const {invitation_id,email,name,phone,job,actions,shows,warehouses} = await request.json();
    const retry = invitation_id != null;
    const userHeaders = {Authorization:authorization,apikey:anon,'Content-Type':'application/json'};
    const auth = await fetch(base+'/auth/v1/user',{headers:userHeaders});
    if (!auth.ok) return respond(401,'Сесія недійсна.');
    const rpc = retry ? 'stage_v1_retry_invitation' : 'stage_v1_prepare_invitation';
    const prepared = await fetch(base+'/rest/v1/rpc/'+rpc,{
      method:'POST',headers:userHeaders,body:JSON.stringify(retry ? {p_id:invitation_id} : {
        p_email:email,p_name:name,p_phone:phone ?? null,p_job:job ?? null,
        p_actions:actions,p_shows:shows ?? null,p_warehouses:warehouses ?? null
      })
    });
    if (!prepared.ok) {
      const error = await prepared.json().catch(() => ({}));
      return error.code === '23505' ? respond(409,'Для цієї адреси вже є профіль або інше активне запрошення.')
        : respond(prepared.status === 403 ? 403 : 400,'Не вдалося підготувати запрошення. Перевірте права, дані та статус запрошення.');
    }
    const pending = retry ? await prepared.json() : {email:email.trim().toLowerCase(),name:name.trim(),confirmed:false};
    // GoTrue accepts a new invite for an unconfirmed user. A confirmed recipient without
    // a Stage Base profile can finish onboarding using a password recovery email.
    const recovery = retry && pending.confirmed === true;
    const sent = await fetch(base+'/auth/v1/'+(recovery?'recover':'invite')+'?redirect_to='+encodeURIComponent(redirect),{
      method:'POST',headers:{Authorization:'Bearer '+privileged,apikey:privileged,'Content-Type':'application/json'},
      body:JSON.stringify(recovery ? {email:pending.email} : {email:pending.email,data:{full_name:pending.name}})
    }).catch(() => null);
    if (!sent?.ok) {
      if (sent?.status === 429) return respond(429,'Запрошення збережено. Зачекайте перед повторним надсиланням.','invitation_saved');
      return respond(502,'Запрошення збережено. Поштова служба не прийняла запит.','invitation_saved');
    }
    return respond(200,recovery?'Надіслано посилання для встановлення пароля.'
      : retry?'Запрошення надіслано повторно.':'Запрошення новому працівнику надіслано.');
  } catch { return respond(500,'Не вдалося обробити запрошення.'); }
});
