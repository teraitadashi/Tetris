// App Store Connect: 1.0 の準備（バージョン、ビルド、日本語の掲載情報、価格、配信地域、年齢制限、審査情報）
// 各ステップは失敗しても続行し、結果をログに出す。
import crypto from 'node:crypto';
import fs from 'node:fs';

const BUNDLE_ID = 'jp.teraitadashi.blockkuzushimini';
const VERSION = '1.0';
const SUPPORT_URL = 'https://teraitadashi.github.io/Tetris/support.html';
const PRIVACY_URL = 'https://teraitadashi.github.io/Tetris/privacy.html';
// app-ads.txt を置いたドメイン（AdMobの確認に必要）
const MARKETING_URL = 'https://teraitadashi.github.io/';
const COPYRIGHT = '2026 Tadashi Terai';
const NAME = 'ブロック崩しミニ';
const SUBTITLE = '懐かしいレトロ落ち物パズル';
const KEYWORDS = '落ち物パズル,ブロックパズル,レトロ,懐かしい,キーホルダー,ミニゲーム,パズル,暇つぶし,片手,小型';
const DESCRIPTION = `ブロック崩しミニは、懐かしいキーホルダーゲームを再現したレトロな落ち物パズルです。

落ちてくるブロックを左右に動かして回転させ、横一列をそろえて消していきます。レベルが上がるほど落下が速くなり、スコアを競えます。

・シンプルな操作：左右ボタンと回転ボタンだけで遊べます
・レトロな画面：昔ながらの液晶風デザイン
・いつでもどこでも：通信不要、オフラインで遊べます
・無料でプレイできます`;

const b64u = (s) => Buffer.from(s).toString('base64url');
const now = Math.floor(Date.now() / 1000);
const header = b64u(JSON.stringify({ alg: 'ES256', kid: process.env.ASC_KEY_ID, typ: 'JWT' }));
const payload = b64u(JSON.stringify({ iss: process.env.ASC_ISSUER_ID, iat: now, exp: now + 900, aud: 'appstoreconnect-v1' }));
const sig = crypto.sign('sha256', Buffer.from(`${header}.${payload}`), { key: process.env.ASC_KEY_P8, dsaEncoding: 'ieee-p1363' }).toString('base64url');
const token = `${header}.${payload}.${sig}`;
const apply = process.env.APPLY === 'true';

async function api(method, path, body, label) {
  const res = await fetch('https://api.appstoreconnect.apple.com' + path, {
    method,
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  console.log(`[${label}] ${method} ${path.split('?')[0]} -> ${res.status}`);
  if (res.status >= 400) console.log(text.slice(0, 4000));
  return { ok: res.status < 400, status: res.status, json: text ? JSON.parse(text) : null };
}
async function step(label, fn) {
  try { return await fn(); } catch (e) { console.log(`[${label}] EXCEPTION ${e.message}`); return null; }
}

const app = (await api('GET', `/v1/apps?filter[bundleId]=${BUNDLE_ID}`, null, 'app')).json?.data?.[0];
if (!app) { console.log('APP_NOT_FOUND'); process.exit(1); }
const appId = app.id;
console.log('APP', appId);

// 0. コンテンツの権利（サードパーティのコンテンツは使わない）
await step('rights', () => api('PATCH', `/v1/apps/${appId}`, { data: { type: 'apps', id: appId, attributes: { contentRightsDeclaration: 'DOES_NOT_USE_THIRD_PARTY_CONTENT' } } }, 'rights'));

// 1. バージョン（1.0）
let version = (await api('GET', `/v1/apps/${appId}/appStoreVersions?filter[platform]=IOS&limit=10`, null, 'versions')).json?.data
  ?.find((v) => v.attributes.versionString === VERSION);
if (!version && apply) {
  const r = await api('POST', '/v1/appStoreVersions', {
    data: {
      type: 'appStoreVersions',
      attributes: { platform: 'IOS', versionString: VERSION, copyright: COPYRIGHT, releaseType: 'AFTER_APPROVAL' },
      relationships: { app: { data: { type: 'apps', id: appId } } },
    },
  }, 'create-version');
  version = r.json?.data;
}
console.log('VERSION', version?.id ?? 'NONE', version?.attributes?.appStoreState ?? '');

if (version && apply) {
  // 1.5 著作権表記（既存のバージョンにも設定する）
  await api('PATCH', `/v1/appStoreVersions/${version.id}`, {
    data: { type: 'appStoreVersions', id: version.id, attributes: { copyright: COPYRIGHT } },
  }, 'version-copyright');

  // 2. ビルドの割り当て（最新の有効ビルド）
  const builds = (await api('GET', `/v1/builds?filter[app]=${appId}&sort=-uploadedDate&limit=5`, null, 'builds')).json?.data ?? [];
  const build = builds.find((b) => b.attributes.processingState === 'VALID' && !b.attributes.expired);
  if (build) {
    await api('PATCH', `/v1/appStoreVersions/${version.id}/relationships/build`, { data: { type: 'builds', id: build.id } }, 'attach-build');
    console.log('BUILD', build.attributes.version);
  } else console.log('NO_VALID_BUILD_YET');

  // 3. 日本語の掲載情報（バージョン）
  const vlocs = (await api('GET', `/v1/appStoreVersions/${version.id}/appStoreVersionLocalizations`, null, 'vloc-list')).json?.data ?? [];
  const vattrs = { description: DESCRIPTION, keywords: KEYWORDS, supportUrl: SUPPORT_URL, marketingUrl: MARKETING_URL };
  const vja = vlocs.find((l) => l.attributes.locale === 'ja');
  if (vja) await api('PATCH', `/v1/appStoreVersionLocalizations/${vja.id}`, { data: { type: 'appStoreVersionLocalizations', id: vja.id, attributes: vattrs } }, 'vloc-patch');
  else await api('POST', '/v1/appStoreVersionLocalizations', { data: { type: 'appStoreVersionLocalizations', attributes: { locale: 'ja', ...vattrs }, relationships: { appStoreVersion: { data: { type: 'appStoreVersions', id: version.id } } } } }, 'vloc-create');

  // 4. 審査情報
  const review = (await api('GET', `/v1/appStoreVersions/${version.id}/appStoreReviewDetail`, null, 'review-get')).json?.data;
  const rattrs = {
    contactFirstName: 'Tadashi', contactLastName: 'Terai', contactEmail: 'teraitadashi@gmail.com',
    contactPhone: process.env.REVIEW_PHONE || '', demoAccountRequired: false,
    notes: fs.readFileSync(new URL('./review-notes.txt', import.meta.url), 'utf8'),
  };
  if (review) await api('PATCH', `/v1/appStoreReviewDetails/${review.id}`, { data: { type: 'appStoreReviewDetails', id: review.id, attributes: rattrs } }, 'review-patch');
  else await api('POST', '/v1/appStoreReviewDetails', { data: { type: 'appStoreReviewDetails', attributes: rattrs, relationships: { appStoreVersion: { data: { type: 'appStoreVersions', id: version.id } } } } }, 'review-create');
}

// 5. アプリ情報（名前・サブタイトル・プライバシーポリシーURL）
const appInfo = (await api('GET', `/v1/apps/${appId}/appInfos`, null, 'appinfo')).json?.data?.[0];
if (appInfo && apply) {
  // 5.5 カテゴリ：ゲーム > パズル
  await api('PATCH', `/v1/appInfos/${appInfo.id}`, {
    data: {
      type: 'appInfos', id: appInfo.id,
      relationships: {
        primaryCategory: { data: { type: 'appCategories', id: 'GAMES' } },
        primarySubcategoryOne: { data: { type: 'appCategories', id: 'GAMES_PUZZLE' } },
      },
    },
  }, 'category');
  const ilocs = (await api('GET', `/v1/appInfos/${appInfo.id}/appInfoLocalizations`, null, 'iloc-list')).json?.data ?? [];
  const iattrs = { name: NAME, subtitle: SUBTITLE, privacyPolicyUrl: PRIVACY_URL };
  const ija = ilocs.find((l) => l.attributes.locale === 'ja');
  if (ija) await api('PATCH', `/v1/appInfoLocalizations/${ija.id}`, { data: { type: 'appInfoLocalizations', id: ija.id, attributes: iattrs } }, 'iloc-patch');
  else await api('POST', '/v1/appInfoLocalizations', { data: { type: 'appInfoLocalizations', attributes: { locale: 'ja', ...iattrs }, relationships: { appInfo: { data: { type: 'appInfos', id: appInfo.id } } } } }, 'iloc-create');

  // 6. 年齢制限（広告あり、その他はなし）
  const age = (await api('GET', `/v1/appInfos/${appInfo.id}/ageRatingDeclaration`, null, 'age-get')).json?.data;
  if (age) {
    const none = 'NONE';
    await api('PATCH', `/v1/ageRatingDeclarations/${age.id}`, {
      data: {
        type: 'ageRatingDeclarations', id: age.id,
        attributes: {
          alcoholTobaccoOrDrugUseOrReferences: none, contests: none, gamblingSimulated: none,
          gunsOrOtherWeapons: none, horrorOrFearThemes: none, matureOrSuggestiveThemes: none,
          medicalOrTreatmentInformation: none, profanityOrCrudeHumor: none,
          sexualContentGraphicAndNudity: none, sexualContentOrNudity: none,
          violenceCartoonOrFantasy: none, violenceRealistic: none, violenceRealisticProlongedGraphicOrSadistic: none,
          gambling: false, lootBox: false, messagingAndChat: false, unrestrictedWebAccess: false,
          userGeneratedContent: false, advertising: true, healthOrWellnessTopics: false, parentalControls: false,
          ageAssurance: false,
          socialMedia: false,
          sharedLocation: false,
          datingAndRelationships: false,
        },
      },
    }, 'age-patch');
  }
}

// 7. 価格（無料）と配信地域（日本のみ）
if (apply) {
  const existingPrice = (await api('GET', `/v1/apps/${appId}/appPriceSchedule`, null, 'price-get')).status === 200;
  if (existingPrice) console.log('PRICE_ALREADY_SET');
  else {
  const points = (await api('GET', `/v1/apps/${appId}/appPricePoints?filter[territory]=JPN&limit=200`, null, 'price-points')).json?.data ?? [];
  const free = points.find((p) => p.attributes.customerPrice === '0' || p.attributes.customerPrice === '0.0');
  if (free) {
    const tmp = '${price1}';
    await api('POST', '/v1/appPriceSchedules', {
      data: {
        type: 'appPriceSchedules',
        relationships: {
          app: { data: { type: 'apps', id: appId } },
          baseTerritory: { data: { type: 'territories', id: 'JPN' } },
          manualPrices: { data: [{ type: 'appPrices', id: tmp }] },
        },
      },
      included: [{ type: 'appPrices', id: tmp, attributes: { startDate: null }, relationships: { appPricePoint: { data: { type: 'appPricePoints', id: free.id } } } }],
    }, 'price');
  } else console.log('FREE_PRICE_POINT_NOT_FOUND');
  }
  // 全地域の一覧を取得し、日本のみ available=true にする
  const territories = (await api('GET', '/v1/territories?limit=200', null, 'territories')).json?.data ?? [];
  const tas = territories.map((t, i) => ({
    type: 'territoryAvailabilities',
    id: '${ta' + i + '}',
    attributes: { available: t.id === 'JPN' },
    relationships: { territory: { data: { type: 'territories', id: t.id } } },
  }));
  await api('POST', '/v2/appAvailabilities', {
    data: {
      type: 'appAvailabilities',
      attributes: { availableInNewTerritories: false },
      relationships: {
        app: { data: { type: 'apps', id: appId } },
        territoryAvailabilities: { data: tas.map((t) => ({ type: 'territoryAvailabilities', id: t.id })) },
      },
    },
    included: tas,
  }, 'availability');
}
console.log('DONE');
