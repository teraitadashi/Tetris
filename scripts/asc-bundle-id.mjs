// App Store Connect API: バンドルIDの確認と作成（既定は確認のみ）
// 環境変数: ASC_KEY_P8, ASC_KEY_ID, ASC_ISSUER_ID, APPLY ("true"のときだけ作成)
import crypto from 'node:crypto';

const BUNDLE_ID = 'jp.teraitadashi.blockkuzushimini';
const BUNDLE_NAME = 'BlockKuzushiMini';

const b64u = (s) => Buffer.from(s).toString('base64url');
const now = Math.floor(Date.now() / 1000);
const header = b64u(JSON.stringify({ alg: 'ES256', kid: process.env.ASC_KEY_ID, typ: 'JWT' }));
const payload = b64u(JSON.stringify({ iss: process.env.ASC_ISSUER_ID, iat: now, exp: now + 900, aud: 'appstoreconnect-v1' }));
const sig = crypto.sign('sha256', Buffer.from(`${header}.${payload}`), {
  key: process.env.ASC_KEY_P8,
  dsaEncoding: 'ieee-p1363',
}).toString('base64url');
const token = `${header}.${payload}.${sig}`;

async function api(method, path, body) {
  const res = await fetch('https://api.appstoreconnect.apple.com' + path, {
    method,
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  console.log(`${method} ${path} -> ${res.status}`);
  if (text) console.log(text.slice(0, 1000));
  return { status: res.status, json: text ? JSON.parse(text) : null };
}

const found = await api('GET', `/v1/bundleIds?filter[identifier]=${BUNDLE_ID}`);
const exists = found.status === 200 && found.json?.data?.length > 0;
console.log(exists ? 'BUNDLE_ID_EXISTS' : 'BUNDLE_ID_MISSING');

if (!exists && process.env.APPLY === 'true') {
  const created = await api('POST', '/v1/bundleIds', {
    data: { type: 'bundleIds', attributes: { identifier: BUNDLE_ID, name: BUNDLE_NAME, platform: 'IOS' } },
  });
  if (created.status !== 201) process.exitCode = 1;
}
