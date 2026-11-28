// App Store Connect: 1.0 を審査に提出する。環境変数 CONFIRM が「提出する」のときだけ動く。
import crypto from 'node:crypto';

const BUNDLE_ID = 'jp.teraitadashi.blockkuzushimini';
const b64u = (s) => Buffer.from(s).toString('base64url');
const now = Math.floor(Date.now() / 1000);
const header = b64u(JSON.stringify({ alg: 'ES256', kid: process.env.ASC_KEY_ID, typ: 'JWT' }));
const payload = b64u(JSON.stringify({ iss: process.env.ASC_ISSUER_ID, iat: now, exp: now + 900, aud: 'appstoreconnect-v1' }));
const sig = crypto.sign('sha256', Buffer.from(`${header}.${payload}`), { key: process.env.ASC_KEY_P8, dsaEncoding: 'ieee-p1363' }).toString('base64url');
const token = `${header}.${payload}.${sig}`;

async function api(method, p, body, label) {
  const res = await fetch('https://api.appstoreconnect.apple.com' + p, {
    method, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  console.log(`[${label}] ${method} ${p.split('?')[0]} -> ${res.status}`);
  if (res.status >= 400) console.log(text.slice(0, 4000));
  return { ok: res.status < 400, status: res.status, json: text ? JSON.parse(text) : null };
}

if (process.env.CONFIRM !== '提出する') { console.log('CONFIRM_MISMATCH: 提出は行いません'); process.exit(0); }

const app = (await api('GET', `/v1/apps?filter[bundleId]=${BUNDLE_ID}`, null, 'app')).json?.data?.[0];
const version = (await api('GET', `/v1/apps/${app.id}/appStoreVersions?filter[platform]=IOS&limit=10`, null, 'version')).json?.data
  ?.find((v) => v.attributes.versionString === '1.0');
if (!version) { console.log('VERSION_NOT_FOUND'); process.exit(1); }
console.log('VERSION_STATE', version.attributes.appStoreState);

const sub = await api('POST', '/v1/reviewSubmissions', {
  data: { type: 'reviewSubmissions', attributes: { platform: 'IOS' }, relationships: { app: { data: { type: 'apps', id: app.id } } } },
}, 'review-submission');
// 広告識別子（IDFA）を使う：AdMob の広告を表示するため true
await api('PATCH', `/v1/appStoreVersions/${version.id}`, {
  data: { type: 'appStoreVersions', id: version.id, attributes: { usesIdfa: true } },
}, 'version-idfa');
if (!sub.ok) process.exit(1);
const subId = sub.json.data.id;

const item = await api('POST', '/v1/reviewSubmissionItems', {
  data: {
    type: 'reviewSubmissionItems',
    relationships: {
      reviewSubmission: { data: { type: 'reviewSubmissions', id: subId } },
      appStoreVersion: { data: { type: 'appStoreVersions', id: version.id } },
    },
  },
}, 'submission-item');
if (!item.ok) process.exit(1);

const submitted = await api('PATCH', `/v1/reviewSubmissions/${subId}`, {
  data: { type: 'reviewSubmissions', id: subId, attributes: { submitted: true } },
}, 'submit');
console.log(submitted.ok ? 'SUBMITTED' : 'SUBMIT_FAILED');
