const logo = 'https://romakopeiko-cmyk.github.io/stage-base/icons/stage-wordmark.png';
export const stageMailSender = 'Stage Base by Stage Show Company';

const escapeHtml = (value: string) => value.replace(/[&<>"']/g,
  character => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[character] ?? character));

export function composeStageMail(message: {
  recipient: string; subject: string; body: string; action: string; url: URL; footer: string;
}) {
  if (message.url.protocol !== 'https:') throw new Error('HTTPS is required for email actions');
  const { recipient, subject, body, action, url, footer } = message;
  return {
    subject,
    text: `Вітаємо, ${recipient}!

${body}

${action}
${url.href}

${footer}

${stageMailSender}`,
    html: `<!doctype html><html lang="uk"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;background:#090909;color:#f7f7f5;font-family:Arial,sans-serif">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#090909"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="width:100%;max-width:540px;background:#101010;border:1px solid #303030;border-radius:16px">
<tr><td style="padding:24px 16px 12px" align="center"><img src="${logo}" alt="${stageMailSender}" width="135" height="38" style="display:block;border:0"></td></tr>
<tr><td style="padding:8px 24px 22px;font-size:15px;line-height:1.5">
<h1 style="font-size:24px;line-height:1.25;color:#fff">${escapeHtml(subject)}</h1>
<p>Вітаємо, ${escapeHtml(recipient)}!</p><p>${escapeHtml(body)}</p>
<p><a href="${escapeHtml(url.href)}" style="display:inline-block;background:#ffd719;color:#131100;font-weight:bold;text-decoration:none;border-radius:24px;padding:12px 24px">${escapeHtml(action)}</a></p>
<p style="color:#b5b5b5;font-size:13px">${escapeHtml(footer)}</p></td></tr></table></td></tr></table></body></html>`,
  };
}
