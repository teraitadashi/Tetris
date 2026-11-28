// TestFlight: 外部テストグループを用意し、テスターを招待し、最新の有効ビルドを追加する。
// 環境変数: ASC_KEY_P8, ASC_KEY_ID, ASC_ISSUER_ID, TESTER_EMAIL, APPLY ("true"のときだけ変更)
import crypto from 'node:crypto';

const BUNDLE_ID = 'jp.teraitadashi.blockkuzushimini';
const GROUP_NAME = '社内テスト';
const b64u = (s) => Buffer.from(s).toString('base64url');
const now = Math.floor(Date.now() / 1000);
const header = b64u(JSON.stringify({ alg: 'ES256', kid: process.env.ASC_KEY_ID, typ: 'JWT' }));
const payload = b64u(JSON.stringify({ iss: process.env.ASC_ISSUER_ID, iat: now, exp: now + 900, aud: 'appstoreconnect-v1' }));
const sig = crypto.sign('sha256', Buffer.from(`${header}.${payload}`), { key: process.env.ASC_KEY_P8, dsaEncoding: 'ieee-p1363' }).toString('base64url');
const token = `${header}.${payload}.${sig}`;
const apply = process.env.APPLY === 'true';
const email = process.env.TESTER_EMAIL;

async function api(method, path, body) {
  const res = await fetch('https://api.appstoreconnect.apple.com' + path, {
    method,
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  console.log(`${method} ${path.split('?')[0]} -> ${res.status}`);
  if (res.status >= 400) console.log(text.slice(0, 800));
  return { status: res.status, json: text ? JSON.parse(text) : null };
}

const app = (await api('GET', `/v1/apps?filter[bundleId]=${BUNDLE_ID}`)).json?.data?.[0];
if (!app) { console.log('APP_NOT_FOUND'); process.exit(1); }

const builds = (await api('GET', `/v1/builds?filter[app]=${app.id}&sort=-uploadedDate&limit=5`)).json?.data ?? [];
const latest = builds.find((b) => b.attributes.processingState === 'VALID' && !b.attributes.expired);
if (!latest) { console.log('NO_VALID_BUILD'); process.exit(1); }
console.log('LATEST_BUILD', latest.id, 'version', latest.attributes.version);

const groups = (await api('GET', `/v1/apps/${app.id}/betaGroups?limit=50`)).json?.data ?? [];
let group = groups.find((g) => g.attributes.name === GROUP_NAME);
if (!group && apply) {
  console.log('CREATING_INTERNAL_GROUP', GROUP_NAME);
  const created = await api('POST', '/v1/betaGroups', {
    data: {
      type: 'betaGroups',
      attributes: { name: GROUP_NAME, isInternalGroup: true, hasAccessToAllBuilds: true },
      relationships: { app: { data: { type: 'apps', id: app.id } } },
    },
  });
  group = created.json?.data;
}
if (!group) { console.log('GROUP_NOT_CREATED（APPLY=trueで作成します）'); process.exit(apply ? 1 : 0); }
console.log('GROUP', group.id, group.attributes.name, 'internal', group.attributes.isInternalGroup);

const testers = (await api('GET', `/v1/betaTesters?filter[email]=${encodeURIComponent(email)}&limit=5`)).json?.data ?? [];
let tester = testers[0];
if (!tester && apply) {
  const created = await api('POST', '/v1/betaTesters', {
    data: {
      type: 'betaTesters',
      attributes: { email },
      relationships: { betaGroups: { data: [{ type: 'betaGroups', id: group.id }] } },
    },
  });
  tester = created.json?.data;
} else if (tester && apply) {
  // 既存のテスター記録（外部として作られた可能性）を一度削除し、内部グループ向けに作り直す
  const del = await api('DELETE', `/v1/betaTesters/${tester.id}`);
  if (del.status === 202 || del.status === 204) {
    // 削除は非同期。作り直しができるまで最大8回、15秒ごとに再試行する
    tester = null;
    for (let i = 0; i < 8 && !tester; i++) {
      await new Promise((r) => setTimeout(r, 15000));
      const created = await api('POST', '/v1/betaTesters', {
        data: {
          type: 'betaTesters',
          attributes: { email },
          relationships: { betaGroups: { data: [{ type: 'betaGroups', id: group.id }] } },
        },
      });
      if (created.status === 201) tester = created.json?.data ?? null;
    }
  }
}
console.log('TESTER', tester ? tester.id : 'NOT_ADDED');

if (apply) {
  const r = await api('POST', `/v1/betaGroups/${group.id}/relationships/builds`, { data: [{ type: 'builds', id: latest.id }] });
  console.log(r.status === 204 ? 'BUILD_ADDED' : 'BUILD_ADD_SKIPPED（内部グループは全ビルドにアクセス可のため不要）');
}
