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
  const respond = (status: number, message: string, code?: string, invitationId?: string) =>
    new Response(JSON.stringify({message,code,invitation_id:invitationId}),{status,headers});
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
    const input = await request.json();
    const {email,name,phone,job,actions,shows,warehouses} = input;
    let invitationId: string | undefined = input.invitation_id;
    const retry = invitationId != null;
    const userHeaders = {Authorization:authorization,apikey:anon,'Content-Type':'application/json'};
    const systemHeaders = {Authorization:'Bearer '+privileged,apikey:privileged,'Content-Type':'application/json'};
    const rpc = (name:string,body:unknown,headers:Record<string,string>) =>
      fetch(base+'/rest/v1/rpc/'+name,{method:'POST',headers,body:JSON.stringify(body),signal:AbortSignal.timeout(9000)});
    const auth = await fetch(base+'/auth/v1/user',{headers:userHeaders,signal:AbortSignal.timeout(9000)});
    if (!auth.ok) return respond(401,'Сесія недійсна.');
    const user = await auth.json();
    if (!user.id) return respond(401,'Сесія недійсна.');

    if (!retry) {
      const create = await rpc('stage_v2_prepare_invitation',{
        p_email:email,p_name:name,p_phone:phone??null,p_job:job??null,p_actions:actions??[],
        p_shows:shows??null,p_warehouses:warehouses??null,p_full:input.full_access??false,p_admin:input.admin??false
      },userHeaders);
      if (!create.ok) {
        const error=await create.json().catch(()=>({}));
        return error.code==='23505' ? respond(409,'Для цієї адреси вже є профіль або активне запрошення.')
          : respond(create.status===403?403:400,'Не вдалося підготувати запрошення. Перевірте права й дані.');
      }
      invitationId = await create.json();
    }
    const prepared = await rpc('stage_v2_start_invite_delivery',{p_id:invitationId,p_actor:user.id},systemHeaders);
    if (!prepared.ok) {
      return respond(prepared.status===409?409:403,
        'Запрошення недоступне або запит на надсилання вже виконується.', 'invitation_saved',invitationId);
    }
    const pending = await prepared.json();
    const target = new URL(redirect);
    target.searchParams.set('stage_invite',pending.attempt);
    const recovery = pending.confirmed===true;
    const sent = await fetch(base+'/auth/v1/'+(recovery?'recover':'invite')+'?redirect_to='+encodeURIComponent(target.href),{
      method:'POST',headers:systemHeaders,signal:AbortSignal.timeout(15000),
      body:JSON.stringify(recovery ? {email:pending.email} : {email:pending.email,data:{full_name:pending.name}})
    }).catch(() => null);
    const diagnosis = await sent?.json().catch(() => ({}));
    const code = diagnosis?.error_code ?? diagnosis?.code;
    let type: string|null = null;
    if (!sent?.ok) {
      type = sent?.status===429 || code==='over_email_send_rate_limit' ? 'rate_limit'
        : code==='email_exists' || code==='user_already_exists' ? 'already_registered'
        : code==='email_address_not_authorized' ? 'address_restricted' : 'mail_unavailable';
    }
    const final = await rpc('stage_v2_finish_invite_delivery',{p_id:invitationId,p_attempt:pending.attempt,p_error:type},systemHeaders);
    if (!final.ok || await final.json()!==true)
      return respond(409,'Не вдалося підтвердити стан надсилання. Оновіть список запрошень.','invitation_saved',invitationId);
    if (type==='rate_limit')
      return respond(429,'Досягнуто ліміту пошти Supabase. Повторіть спробу після відновлення ліміту.','invitation_saved',invitationId);
    if (type==='already_registered')
      return respond(409,'Auth уже має акаунт для цієї адреси. Перевірте, чи працівник уже зареєстрований.','invitation_saved',invitationId);
    if (type==='address_restricted')
      return respond(403,'Поштові налаштування Supabase не дозволяють надіслати лист на цю адресу.','invitation_saved',invitationId);
    if (type==='mail_unavailable')
      return respond(502,'Пошта Supabase не прийняла запит. Перевірте налаштування SMTP й повторіть спробу.','invitation_saved',invitationId);
    return respond(200,recovery?'Надіслано посилання для встановлення пароля.'
      : retry?'Запрошення надіслано повторно.':'Запрошення новому працівнику надіслано.',undefined,invitationId);
  } catch { return respond(500,'Не вдалося обробити запрошення.'); }
});
