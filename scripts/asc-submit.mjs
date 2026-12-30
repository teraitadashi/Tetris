// App Store Connect: 1.0 を審査に提出する。環境変数 CONFIRM が「提出する」のときだけ動く。
import crypto from 'node:crypto';
import fs from 'node:fs';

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

// --- 事前チェック：1つでも不合格なら提出しない ---
const fails = [];
const locs = (await api('GET', `/v1/appStoreVersions/${version.id}/appStoreVersionLocalizations`, null, 'check-loc')).json?.data ?? [];
if (!locs.length || locs.some((l) => l.attributes.marketingUrl !== 'https://teraitadashi.github.io/')) fails.push('marketingUrl');
const ads = await fetch('https://teraitadashi.github.io/app-ads.txt');
if (!ads.ok || !(await ads.text()).includes('pub-5413494138817739')) fails.push('app-ads.txt');
const infos = (await api('GET', `/v1/apps/${app.id}/appInfos`, null, 'check-info')).json?.data ?? [];
for (const inf of infos) {
  const age = (await api('GET', `/v1/appInfos/${inf.id}/ageRatingDeclaration`, null, 'check-age')).json?.data;
  // 空欄でよい項目：上書き・子ども向け・URL、SNS機能があるアプリだけの質問、韓国の分類番号（日本のみ配信）
  const nulls = Object.entries(age?.attributes ?? { missing: null })
    .filter(([k, v]) => v === null && !/override|kidsAgeBand|url|socialMediaAgeRestricted|gracRatingClassificationNumber/i.test(k)).map(([k]) => k);
  if (nulls.length) fails.push('ageRating:' + nulls.join(','));
}
const review = (await api('GET', `/v1/appStoreVersions/${version.id}/appStoreReviewDetail`, null, 'check-review')).json?.data;
const norm = (t) => (t ?? '').replace(/\s+/g, ' ').trim();
if (norm(review?.attributes.notes) !== norm(fs.readFileSync(new URL('./review-notes.txt', import.meta.url), 'utf8'))) fails.push('reviewNotes');
// 割り当てたビルドが、アップロード済みの最新ビルドか
const attached = (await api('GET', `/v1/appStoreVersions/${version.id}/build`, null, 'check-build')).json?.data;
const newest = (await api('GET', `/v1/builds?filter[app]=${app.id}&sort=-uploadedDate&limit=1`, null, 'check-newest')).json?.data?.[0];
console.log('BUILD', attached?.attributes.version, 'NEWEST', newest?.attributes.version, newest?.attributes.processingState);
if (!attached || attached.id !== newest?.id || newest.attributes.processingState !== 'VALID') fails.push('build');
const att = review ? (await api('GET', `/v1/appStoreReviewDetails/${review.id}/appStoreReviewAttachments`, null, 'check-attachment')).json?.data ?? [] : [];
if (!att.some((a) => a.attributes.assetDeliveryState?.state === 'COMPLETE')) fails.push('recording');
// アプリ内課金「広告を消す」が提出できる状態か
const iap = (await api('GET', `/v1/apps/${app.id}/inAppPurchasesV2?filter[productId]=${BUNDLE_ID}.removeads`, null, 'check-iap')).json?.data?.[0];
console.log('IAP_STATE', iap?.attributes.state ?? 'NONE');
if (!['READY_TO_SUBMIT', 'APPROVED'].includes(iap?.attributes.state)) fails.push('iap');
console.log(fails.length ? 'PRECHECK_FAILED ' + fails.join(' / ') : 'PRECHECK_OK');
if (fails.length) process.exit(1);

await api('PATCH', `/v1/appStoreVersions/${version.id}`, {
  data: { type: 'appStoreVersions', id: version.id, attributes: { usesIdfa: true } },
}, 'version-idfa');

// --- 却下された提出があれば、それを解決済みにして再提出する。なければ新しく作る ---
const subs = (await api('GET', `/v1/reviewSubmissions?filter[app]=${app.id}&limit=20`, null, 'submissions')).json?.data ?? [];
if (subs.some((s) => ['WAITING_FOR_REVIEW', 'IN_REVIEW'].includes(s.attributes.state))) { console.log('ALREADY_SUBMITTED'); process.exit(0); }
let subId = subs.find((s) => s.attributes.state === 'UNRESOLVED_ISSUES')?.id;
if (subId) {
  const items = (await api('GET', `/v1/reviewSubmissions/${subId}/items`, null, 'items')).json?.data ?? [];
  for (const it of items.filter((x) => x.attributes.state === 'REJECTED')) {
    const r = await api('PATCH', `/v1/reviewSubmissionItems/${it.id}`, {
      data: { type: 'reviewSubmissionItems', id: it.id, attributes: { resolved: true } },
    }, 'resolve-item');
    if (!r.ok) process.exit(1);
  }
} else {
  const sub = await api('POST', '/v1/reviewSubmissions', {
    data: { type: 'reviewSubmissions', attributes: { platform: 'IOS' }, relationships: { app: { data: { type: 'apps', id: app.id } } } },
  }, 'review-submission');
  if (!sub.ok) process.exit(1);
  subId = sub.json.data.id;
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
}
// 初回のアプリ内課金は、アプリと同じ提出に入れる
if (iap.attributes.state === 'READY_TO_SUBMIT') {
  const iapVer = (await api('GET', `/v2/inAppPurchases/${iap.id}/versions`, null, 'iap-version')).json?.data?.[0];
  if (!iapVer) { console.log('IAP_VERSION_NOT_FOUND'); process.exit(1); }
  const r = await api('POST', '/v1/reviewSubmissionItems', {
    data: {
      type: 'reviewSubmissionItems',
      relationships: {
        reviewSubmission: { data: { type: 'reviewSubmissions', id: subId } },
        inAppPurchaseVersion: { data: { type: iapVer.type, id: iapVer.id } },
      },
    },
  }, 'iap-item');
  if (!r.ok) process.exit(1);
}
const inside = (await api('GET', `/v1/reviewSubmissions/${subId}/items`, null, 'items-final')).json?.data ?? [];
console.log('ITEMS', inside.length);
const submitted = await api('PATCH', `/v1/reviewSubmissions/${subId}`, {
  data: { type: 'reviewSubmissions', id: subId, attributes: { submitted: true } },
}, 'submit');
console.log(submitted.ok ? 'SUBMITTED' : 'SUBMIT_FAILED');
if (!submitted.ok) process.exit(1);
