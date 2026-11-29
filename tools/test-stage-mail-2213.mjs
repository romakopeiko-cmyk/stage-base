import assert from 'node:assert/strict';
import { composeStageMail } from '../supabase/functions/_shared/stage-mail.ts';

const link=new URL('https://romakopeiko-cmyk.github.io/stage-base/#asset-archive=synthetic&key=test');
const mail=composeStageMail({
  recipient:'Тест <script>',subject:'Погодження',body:'Майно & документи',action:'Відкрити',
  url:link,footer:'Лист діє до погодження'
});
assert.match(mail.html,/&lt;script&gt;/);
assert.match(mail.html,/synthetic&amp;key=test/);
assert.match(mail.text,/synthetic&key=test/);
assert.throws(()=>composeStageMail({url:new URL('http://example.invalid')}));
console.log('PASS branded email HTML, text fallback, escaping and HTTPS');
