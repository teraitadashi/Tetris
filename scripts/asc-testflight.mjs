// App Store Connect API: TestFlightのビルド状態と内部テストグループを確認する。
// 既定は読み取りのみ。APPLY=true のときだけ、最新の有効ビルドを内部テストグループに追加する。
import crypto from 'node:crypto';

const BUNDLE_ID = 'jp.teraitadashi.blockkuzushimini';
const b64u = (s) => Buffer.from(s).toString('base64url');
const now = Math.floor(Date.now() / 1000);
const header = b64u(JSON.stringify({ alg: 'ES256', kid: process.env.ASC_KEY_ID, typ: 'JWT' }));
const payload = b64u(JSON.stringify({ iss: process.env.ASC_ISSUER_ID, iat: now, exp: now + 900, aud: 'appstoreconnect-v1' }));
const sig = crypto.sign('sha256', Buffer.from(`${header}.${payload}`), { key: process.env.ASC_KEY_P8, dsaEncoding: 'ieee-p1363' }).toString('base64url');
const token = `${header}.${payload}.${sig}`;

async function api(method, path, body) {
  const res = await fetch('https://api.appstoreconnect.apple.com' + path, {
    method,
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  console.log(`${method} ${path.split('?')[0]} -> ${res.status}`);
  return { status: res.status, json: text ? JSON.parse(text) : null, text };
}

const apps = await api('GET', `/v1/apps?filter[bundleId]=${BUNDLE_ID}`);
const app = apps.json?.data?.[0];
if (!app) { console.log('APP_NOT_FOUND（App Store Connectにアプリがありません）'); process.exit(0); }
console.log('APP_ID', app.id, app.attributes?.name);

const builds = await api('GET', `/v1/builds?filter[app]=${app.id}&sort=-uploadedDate&limit=5`);
for (const b of builds.json?.data ?? []) {
  console.log('BUILD', b.id, 'version', b.attributes.version, 'processing', b.attributes.processingState, 'expired', b.attributes.expired, 'uploaded', b.attributes.uploadedDate);
}

// 審査の状態（読み取りのみ）
const vers = await api('GET', `/v1/apps/${app.id}/appStoreVersions?filter[platform]=IOS&limit=10`);
for (const v of vers.json?.data ?? []) console.log('VERSION', v.attributes.versionString, v.attributes.appStoreState);
const subs = await api('GET', `/v1/reviewSubmissions?filter[app]=${app.id}&limit=10`);
for (const r of subs.json?.data ?? []) console.log('SUBMISSION', r.id, r.attributes.state, r.attributes.submittedDate ?? '');
// リジェクトの理由（解決センターのメッセージ。読み取りのみ）
for (const r of subs.json?.data ?? []) {
  if (r.attributes.state !== 'UNRESOLVED_ISSUES') continue;
  const verId = vers.json?.data?.find((v) => v.attributes.appStoreState === 'REJECTED')?.id;
  const attempts = [
    `/v1/resolutionCenterThreads?filter[appStoreVersion]=${verId}&limit=5`,
    `/v1/resolutionCenterThreads?limit=10`,
  ];
  let threads = { json: { data: [] } };
  for (const a of attempts) { threads = await api('GET', a); if ((threads.json?.data ?? []).length) break; }
  for (const t of threads.json?.data ?? []) {
    console.log('THREAD', t.id, t.attributes?.state ?? '', t.attributes?.createdDate ?? '');
    const msgs = await api('GET', `/v1/resolutionCenterMessages?filter[resolutionCenterThread]=${t.id}&limit=10`);
    for (const m of msgs.json?.data ?? []) {
      const body = (m.attributes.messageBody || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 2500);
      console.log('REJECTION_MESSAGE', m.attributes.createdDate, body);
    }
  }
}


const groups = await api('GET', `/v1/apps/${app.id}/betaGroups?limit=50`);
for (const g of groups.json?.data ?? []) {
  console.log('GROUP', g.id, g.attributes.name, 'internal', g.attributes.isInternalGroup, 'hasAccessToAll', g.attributes.hasAccessToAllBuilds);
}

const testers = await api('GET', `/v1/betaTesters?filter[apps]=${app.id}&limit=50`);
for (const t of testers.json?.data ?? []) {
  console.log('TESTER', t.id, t.attributes.email ?? '(no email)', t.attributes.inviteType, t.attributes.state);
}

if (process.env.APPLY === 'true') {
  const latest = (builds.json?.data ?? []).find((b) => b.attributes.processingState === 'VALID' && !b.attributes.expired);
  const internal = (groups.json?.data ?? []).find((g) => g.attributes.isInternalGroup);
  if (!latest) console.log('NO_VALID_BUILD');
  else if (!internal) console.log('NO_INTERNAL_GROUP');
  else {
    const r = await api('POST', `/v1/betaGroups/${internal.id}/relationships/builds`, { data: [{ type: 'builds', id: latest.id }] });
    console.log(r.status === 204 ? 'BUILD_ADDED_TO_INTERNAL_GROUP' : 'ADD_FAILED');
  }
}
