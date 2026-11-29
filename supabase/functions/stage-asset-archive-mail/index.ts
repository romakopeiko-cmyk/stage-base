import { composeStageMail, stageMailSender } from '../_shared/stage-mail.ts';

type Job = { id: string; lease: string; token: string; email: string; name: string; recipient: string };

Deno.serve(async request => {
  const worker = Deno.env.get('STAGE_ARCHIVE_MAIL_WORKER_TOKEN');
  if (request.method !== 'POST' || !worker || request.headers.get('Authorization') !== 'Bearer ' + worker) {
    return new Response(null, { status: 403 });
  }
  const base = Deno.env.get('SUPABASE_URL');
  const service = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  const sender = Deno.env.get('STAGE_MAIL_FROM');
  const provider = Deno.env.get('STAGE_MAIL_RESEND_API_KEY');
  if (!base || !service || !sender || !provider) return new Response(null, { status: 503 });
  if (new URL(base).hostname !== 'xyjbhmoeczfzxplfvjtu.supabase.co') return new Response(null, { status: 403 });

  const rpc = (name: string, args: Record<string, unknown>) => fetch(new URL('/rest/v1/rpc/'+name, base), {
    method:'POST', headers:{Authorization:'Bearer '+service,apikey:service,'Content-Type':'application/json'},
    body:JSON.stringify(args), signal:AbortSignal.timeout(8000),
  });
  try {
    const claimed = await rpc('stage_claim_asset_archive_mail', {});
    if (!claimed.ok) return new Response(null, { status: 502 });
    const entries:Job[] = await claimed.json();
    const results = await Promise.all(entries.map(async entry => {
      const url = new URL('https://romakopeiko-cmyk.github.io/stage-base/');
      url.hash = new URLSearchParams({'asset-archive':entry.id,key:entry.token}).toString();
      const content = composeStageMail({
        recipient:entry.recipient, subject:'Запит на видалення майна',
        body:'Ви отримали запит на архівування позиції «'+entry.name+'». Перегляньте причину в Stage Base.',
        action:'Відкрити запит', url,
        footer:'Посилання для призначеного погоджувача діє 48 годин. Воно стане недійсним після рішення.',
      });
      const sent = await fetch('https://api.resend.com/emails',{
        method:'POST', headers:{Authorization:'Bearer '+provider,'Content-Type':'application/json'},
        body:JSON.stringify({from:stageMailSender+' <'+sender+'>',to:[entry.email], ...content}),
        signal:AbortSignal.timeout(9000),
      }).then(response=>response.ok).catch(()=>false);
      const completed = await rpc('stage_finish_asset_archive_mail',{
        p_request:entry.id,p_lease:entry.lease,p_sent:sent,
      }).then(response=>response.ok).catch(()=>false);
      return sent&&completed;
    }));
    return Response.json({ processed:results.length,sent:results.filter(Boolean).length });
  } catch {
    return new Response(null, { status: 502 });
  }
});
