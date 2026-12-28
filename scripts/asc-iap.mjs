// App Store Connect: アプリ内課金「広告を消す」（買い切り・100円・日本のみ）を登録する。
// 登録済みの項目は飛ばす。APPLY=true のときだけ変更する。
import crypto from 'node:crypto';
import fs from 'node:fs';

const BUNDLE_ID = 'jp.teraitadashi.blockkuzushimini';
const PRODUCT_ID = `${BUNDLE_ID}.removeads`;
const PRICE = 100;
const SHOT = 'scripts/screenshots/iap_review.png';
const apply = process.env.APPLY === 'true';

const b64u = (s) => Buffer.from(s).toString('base64url');
const now = Math.floor(Date.now() / 1000);
const head = b64u(JSON.stringify({ alg: 'ES256', kid: process.env.ASC_KEY_ID, typ: 'JWT' }));
const body64 = b64u(JSON.stringify({ iss: process.env.ASC_ISSUER_ID, iat: now, exp: now + 900, aud: 'appstoreconnect-v1' }));
const sig = crypto.sign('sha256', Buffer.from(`${head}.${body64}`), { key: process.env.ASC_KEY_P8, dsaEncoding: 'ieee-p1363' }).toString('base64url');
const token = `${head}.${body64}.${sig}`;

async function api(method, p, body, label, optional = false) {
  const res = await fetch('https://api.appstoreconnect.apple.com' + p, {
    method, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  console.log(`[${label}] ${method} ${p.split('?')[0]} -> ${res.status}`);
  if (res.status >= 400 && !optional) { console.log(text.slice(0, 3000)); process.exitCode = 1; }
  return { ok: res.status < 400, status: res.status, json: text ? JSON.parse(text) : null };
}
const rel = (type, id) => ({ data: { type, id } });

const app = (await api('GET', `/v1/apps?filter[bundleId]=${BUNDLE_ID}`, null, 'app')).json.data[0];
const find = async () => (await api('GET', `/v1/apps/${app.id}/inAppPurchasesV2?filter[productId]=${PRODUCT_ID}`, null, 'find')).json?.data?.[0];
let iap = await find();
if (!iap && apply) {
  iap = (await api('POST', '/v2/inAppPurchases', {
    data: {
      type: 'inAppPurchases',
      attributes: { name: '広告を消す', productId: PRODUCT_ID, inAppPurchaseType: 'NON_CONSUMABLE', reviewNote: 'Removes the full-screen ads shown after game over. Tap "広告を消す" at the bottom of the console.' },
      relationships: { app: rel('apps', app.id) },
    },
  }, 'create')).json?.data;
}
if (!iap) { console.log('IAP_NOT_FOUND'); process.exit(); }

if (apply) {
  const locs = (await api('GET', `/v2/inAppPurchases/${iap.id}/inAppPurchaseLocalizations`, null, 'loc-list')).json?.data ?? [];
  if (!locs.some((l) => l.attributes.locale === 'ja')) {
    await api('POST', '/v1/inAppPurchaseLocalizations', {
      data: { type: 'inAppPurchaseLocalizations', attributes: { locale: 'ja', name: '広告を消す', description: 'ゲームオーバー後の広告が出なくなります' }, relationships: { inAppPurchaseV2: rel('inAppPurchases', iap.id) } },
    }, 'loc-create');
  }

  const prices = await api('GET', `/v1/inAppPurchasePriceSchedules/${iap.id}/manualPrices?limit=5`, null, 'price-get', true);
  if (!prices.json?.data?.length) {
    const pts = (await api('GET', `/v2/inAppPurchases/${iap.id}/pricePoints?filter[territory]=JPN&limit=1000`, null, 'price-points')).json?.data ?? [];
    const pt = pts.find((x) => Number(x.attributes.customerPrice) === PRICE);
    if (!pt) { console.log('PRICE_POINT_NOT_FOUND', PRICE); process.exitCode = 1; } else {
      console.log('PRICE', pt.attributes.customerPrice, 'PROCEEDS', pt.attributes.proceeds);
      await api('POST', '/v1/inAppPurchasePriceSchedules', {
        data: {
          type: 'inAppPurchasePriceSchedules',
          relationships: { inAppPurchase: rel('inAppPurchases', iap.id), baseTerritory: rel('territories', 'JPN'), manualPrices: { data: [{ type: 'inAppPurchasePrices', id: '${p1}' }] } },
        },
        included: [{ type: 'inAppPurchasePrices', id: '${p1}', attributes: { startDate: null }, relationships: { inAppPurchaseV2: rel('inAppPurchases', iap.id), inAppPurchasePricePoint: rel('inAppPurchasePricePoints', pt.id) } }],
      }, 'price-create');
    }
  }

  const av = await api('GET', `/v2/inAppPurchases/${iap.id}/inAppPurchaseAvailability`, null, 'availability-get', true);
  if (!av.json?.data) {
    await api('POST', '/v1/inAppPurchaseAvailabilities', {
      data: { type: 'inAppPurchaseAvailabilities', attributes: { availableInNewTerritories: false }, relationships: { inAppPurchase: rel('inAppPurchases', iap.id), availableTerritories: { data: [{ type: 'territories', id: 'JPN' }] } } },
    }, 'availability-create');
  }

  const shot = await api('GET', `/v2/inAppPurchases/${iap.id}/appStoreReviewScreenshot`, null, 'shot-get', true);
  if (!shot.json?.data) {
    const bytes = fs.readFileSync(SHOT);
    const r = await api('POST', '/v1/inAppPurchaseAppStoreReviewScreenshots', {
      data: { type: 'inAppPurchaseAppStoreReviewScreenshots', attributes: { fileName: 'iap_review.png', fileSize: bytes.length }, relationships: { inAppPurchaseV2: rel('inAppPurchases', iap.id) } },
    }, 'shot-reserve');
    if (r.ok) {
      for (const op of r.json.data.attributes.uploadOperations) {
        const put = await fetch(op.url, { method: op.method, headers: Object.fromEntries(op.requestHeaders.map((h) => [h.name, h.value])), body: bytes.subarray(op.offset, op.offset + op.length) });
        console.log('[shot-upload]', put.status);
      }
      await api('PATCH', `/v1/inAppPurchaseAppStoreReviewScreenshots/${r.json.data.id}`, {
        data: { type: 'inAppPurchaseAppStoreReviewScreenshots', id: r.json.data.id, attributes: { uploaded: true, sourceFileChecksum: crypto.createHash('md5').update(bytes).digest('hex') } },
      }, 'shot-commit');
    }
  }
}
iap = await find();
console.log('IAP', iap.attributes.productId, iap.attributes.inAppPurchaseType, iap.attributes.state);
