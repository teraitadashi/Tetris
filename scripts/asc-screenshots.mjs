// App Store Connect: 日本語の 6.7 インチ iPhone 用スクリーンショットを登録する（既存の画像は置き換える）。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const BUNDLE_ID = 'jp.teraitadashi.blockkuzushimini';
const DISPLAY = 'APP_IPHONE_67';
const FILES = ['scripts/screenshots/1_play.png', 'scripts/screenshots/2_over.png'];
const apply = process.env.APPLY === 'true';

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
  if (res.status >= 400) console.log(text.slice(0, 500));
  return { ok: res.status < 400, status: res.status, json: text ? JSON.parse(text) : null };
}

const app = (await api('GET', `/v1/apps?filter[bundleId]=${BUNDLE_ID}`, null, 'app')).json?.data?.[0];
const version = (await api('GET', `/v1/apps/${app.id}/appStoreVersions?filter[platform]=IOS&limit=10`, null, 'version')).json?.data
  ?.find((v) => v.attributes.versionString === '1.0');
const vloc = (await api('GET', `/v1/appStoreVersions/${version.id}/appStoreVersionLocalizations`, null, 'vloc')).json?.data
  ?.find((l) => l.attributes.locale === 'ja');
if (!vloc) { console.log('NO_JA_LOCALIZATION'); process.exit(1); }

const sets = (await api('GET', `/v1/appStoreVersionLocalizations/${vloc.id}/appScreenshotSets`, null, 'sets')).json?.data ?? [];
let set = sets.find((s) => s.attributes.screenshotDisplayType === DISPLAY);
if (!set && apply) {
  set = (await api('POST', '/v1/appScreenshotSets', {
    data: {
      type: 'appScreenshotSets',
      attributes: { screenshotDisplayType: DISPLAY },
      relationships: { appStoreVersionLocalization: { data: { type: 'appStoreVersionLocalizations', id: vloc.id } } },
    },
  }, 'set-create')).json?.data;
}
console.log('SET', set?.id ?? 'NONE');

if (set && apply) {
  const existing = (await api('GET', `/v1/appScreenshotSets/${set.id}/appScreenshots`, null, 'existing')).json?.data ?? [];
  for (const e of existing) await api('DELETE', `/v1/appScreenshots/${e.id}`, null, 'delete-old');
  for (const f of FILES) {
    const bytes = fs.readFileSync(f);
    const md5 = crypto.createHash('md5').update(bytes).digest('hex');
    const reserve = await api('POST', '/v1/appScreenshots', {
      data: {
        type: 'appScreenshots',
        attributes: { fileName: path.basename(f), fileSize: bytes.length },
        relationships: { appScreenshotSet: { data: { type: 'appScreenshotSets', id: set.id } } },
      },
    }, 'reserve');
    if (!reserve.ok) continue;
    for (const op of reserve.json.data.attributes.uploadOperations) {
      const chunk = bytes.subarray(op.offset, op.offset + op.length);
      const headers = {};
      for (const h of op.requestHeaders) headers[h.name] = h.value;
      const put = await fetch(op.url, { method: op.method, headers, body: chunk });
      console.log('[upload-part]', put.status);
    }
    await api('PATCH', `/v1/appScreenshots/${reserve.json.data.id}`, {
      data: { type: 'appScreenshots', id: reserve.json.data.id, attributes: { uploaded: true, sourceFileChecksum: md5 } },
    }, 'commit');
  }
}
console.log('DONE');
