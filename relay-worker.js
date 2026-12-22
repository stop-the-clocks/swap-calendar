// SWAP CALENDAR 用 JFXレート中継（Cloudflare Workers）
// TradingView の非公式 scanner API から JFX フィードのレートを取得し、
// CORS 許可付き JSON で返します。ブラウザから直接 scanner を叩けないための
// 中継です。公式APIではないため、仕様変更で止まる可能性があります
// （その場合アプリは自動で Live-Rates にフォールバックします）。
//
// 使い方: GET /?pairs=CHFTRY,EURTRY,USDTRY
// 応答:   { ok:true, ts: 1234567890000,
//           rates: { CHFTRY:{close:59.5428, change:0.247}, ... } }
// エラー: { ok:false, error:"..." }

const DEFAULT_PAIRS = ['CHFTRY', 'EURTRY', 'USDTRY', 'USDJPY', 'EURUSD', 'USDCHF', 'TRYJPY'];
const CACHE_SECONDS = 60;

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'public, max-age=' + CACHE_SECONDS,
  };
}

function jsonResponse(body, status) {
  return new Response(JSON.stringify(body), { status: status || 200, headers: corsHeaders() });
}

export default {
  async fetch(request, env, ctx) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders() });
    }
    if (request.method !== 'GET') {
      return jsonResponse({ ok: false, error: 'GETのみ対応しています' }, 405);
    }

    const url = new URL(request.url);
    const rawPairs = (url.searchParams.get('pairs') || '').split(',');
    const pairs = rawPairs
      .map((p) => String(p || '').toUpperCase().replace(/[^A-Z]/g, ''))
      .filter((p) => p.length === 6)
      .slice(0, 30);
    const targets = pairs.length ? [...new Set(pairs)] : DEFAULT_PAIRS;

    // 60秒キャッシュ（同じペア指定の再アクセスは TradingView へ行かない）
    const cache = caches.default;
    const cacheKey = new Request(url.origin + '/?pairs=' + targets.join(','), { method: 'GET' });
    const cached = await cache.match(cacheKey);
    if (cached) return cached;

    let data;
    try {
      const res = await fetch('https://scanner.tradingview.com/forex/scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          symbols: { tickers: targets.map((p) => 'JFX:' + p) },
          columns: ['close', 'change'],
        }),
      });
      if (!res.ok) {
        return jsonResponse({ ok: false, error: 'TradingView scanner が応答しません（' + res.status + '）' }, 502);
      }
      data = await res.json();
    } catch (e) {
      return jsonResponse({ ok: false, error: 'TradingView scanner に接続できませんでした' }, 502);
    }

    const rates = {};
    for (const row of (data && data.data) || []) {
      const ticker = String((row && row.s) || '');
      const pair = ticker.replace(/^JFX:/, '');
      const close = Number(row && row.d && row.d[0]);
      const change = Number(row && row.d && row.d[1]);
      if (pair.length === 6 && close > 0) {
        rates[pair] = { close: close, change: Number.isFinite(change) ? change : null };
      }
    }
    if (!Object.keys(rates).length) {
      return jsonResponse({ ok: false, error: 'JFXレートを1件も取得できませんでした' }, 502);
    }

    const response = jsonResponse({ ok: true, ts: Date.now(), rates: rates });
    ctx.waitUntil(cache.put(cacheKey, response.clone()));
    return response;
  },
};
