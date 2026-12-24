// AI Trading Pro voice assistant backend (Cloudflare Worker)
// Secrets (set in Cloudflare dashboard, never in code):
//   GEMINI_API_KEY  (preferred)  or  GROQ_API_KEY
const ALLOWED = [
  "https://zahoormughal14-png.github.io",
  "http://localhost:8000",
  "http://127.0.0.1:8000",
];
function cors(origin) {
  const ok = ALLOWED.includes(origin) || /\.workers\.dev$/.test(new URL(origin || "https://x.invalid").hostname);
  return {
    "Access-Control-Allow-Origin": ok ? origin : ALLOWED[0],
    "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Vary": "Origin",
  };
}
function json(data, status, origin) {
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: { "Content-Type": "application/json; charset=utf-8", ...cors(origin) },
  });
}
async function news() {
  const feeds = [
    "https://cointelegraph.com/rss",
    "https://www.coindesk.com/arc/outboundfeeds/rss/",
  ];
  for (const url of feeds) {
    try {
      const r = await fetch(url, { headers: { "User-Agent": "ai-trading-pro" } });
      if (!r.ok) continue;
      const xml = await r.text();
      const decode = x => x.replace(/&amp;/g, "&").replace(/&quot;/g, '"')
        .replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
      const titles = [...xml.matchAll(/<item[\s>][\s\S]*?<\/item>/g)]
        .map(item => {
          const m = item[0].match(/<title>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>/);
          return m ? decode(m[1].trim()) : "";
        })
        .filter(x => x.length > 15 && !/^(cointelegraph|coindesk)(\.com)?( news)?$/i.test(x))
        .slice(0, 5);
      if (titles.length) return titles;
    } catch (e) { /* try next feed */ }
  }
  return [];
}

// Gold / Silver / Oil / FX via Yahoo Finance chart API (free, no key), proxied for CORS.
const MARKETS = {
  XAUUSD: "GC=F", XAGUSD: "SI=F", WTIUSD: "CL=F", BRENTUSD: "BZ=F",
  EURUSD: "EURUSD=X", GBPUSD: "GBPUSD=X", USDJPY: "JPY=X",
  USDCHF: "CHF=X", AUDUSD: "AUDUSD=X", USDCAD: "CAD=X",
};
const TF_MAP = {
  "1m": ["1m", "1d", 1], "3m": ["1m", "5d", 3], "5m": ["5m", "5d", 1],
  "15m": ["15m", "1mo", 1], "1h": ["60m", "3mo", 1], "4h": ["60m", "6mo", 4],
  "1d": ["1d", "2y", 1], "1w": ["1wk", "5y", 1], "1M": ["1mo", "10y", 1],
};
async function yahooChart(ySym, interval, range) {
  const u = "https://query1.finance.yahoo.com/v8/finance/chart/" +
    encodeURIComponent(ySym) + "?interval=" + interval + "&range=" + range;
  const r = await fetch(u, { headers: { "User-Agent": "Mozilla/5.0" } });
  if (!r.ok) throw new Error("market HTTP " + r.status);
  const d = await r.json();
  const res = d?.chart?.result?.[0];
  if (!res) throw new Error("market empty");
  return res;
}
function aggregate(candles, n) {
  if (n <= 1) return candles;
  const out = [];
  for (let i = 0; i < candles.length; i += n) {
    const g = candles.slice(i, i + n);
    out.push({ time: g[0].time, open: g[0].open,
      high: Math.max(...g.map(x => x.high)), low: Math.min(...g.map(x => x.low)),
      close: g[g.length - 1].close, volume: g.reduce((a, x) => a + x.volume, 0) });
  }
  return out;
}
async function marketData(code, tf) {
  const ySym = MARKETS[code];
  if (!ySym) throw new Error("unknown symbol");
  const [interval, range, agg] = TF_MAP[tf] || TF_MAP["15m"];
  const res = await yahooChart(ySym, interval, range);
  const ts = res.timestamp || [], q = res.indicators?.quote?.[0] || {};
  let candles = ts.map((t, i) => ({ time: t, open: q.open?.[i], high: q.high?.[i],
    low: q.low?.[i], close: q.close?.[i], volume: q.volume?.[i] || 0 }))
    .filter(c => [c.open, c.high, c.low, c.close].every(v => Number.isFinite(v) && v > 0));
  candles = aggregate(candles, agg);
  if (!candles.length) throw new Error("market empty");
  const m = res.meta || {};
  const last = m.regularMarketPrice || candles[candles.length - 1].close;
  // 24h change must use the previous trading day's close, the same on every
  // timeframe. chartPreviousClose is the close before the chart RANGE starts
  // (1mo/3mo/2y ago), so it must never be used for the daily change.
  let prev = m.previousClose || null;
  if (!prev) {
    try { prev = (await yahooChart(ySym, "60m", "5d")).meta?.previousClose || null; } catch (e) {}
  }
  if (!prev) {
    const cutoff = candles[candles.length - 1].time - 86400;
    const before = [...candles].reverse().find(c => c.time <= cutoff);
    prev = before ? before.close : last;
  }
  // Gold: GC=F futures trades above spot XAUUSD (TradingView). Measure the
  // live premium against free spot quotes and shift candles to spot levels.
  let spot = null, offset = 0;
  if (code === "XAUUSD") {
    try {
      const r = await fetch("https://forex-data-feed.swissquote.com/public-quotes/bboquotes/instrument/XAU/USD", { headers: { "User-Agent": "Mozilla/5.0" } });
      const d = await r.json();
      const q = d?.[0]?.spreadProfilePrices?.[0];
      if (q?.bid > 0 && q?.ask > 0) spot = (q.bid + q.ask) / 2;
    } catch (e) {}
    if (!spot) {
      try {
        const r = await fetch("https://api.gold-api.com/price/XAU");
        const d = await r.json();
        if (d?.price > 0) spot = d.price;
      } catch (e) {}
    }
    if (spot) {
      const off = last - spot;
      if (Number.isFinite(off) && Math.abs(off) >= 2 && Math.abs(off) <= 60) {
        offset = off;
        const sh = v => +(v - off).toFixed(2);
        candles = candles.map(c => ({ ...c, open: sh(c.open), high: sh(c.high), low: sh(c.low), close: sh(c.close) }));
      } else spot = null;
    }
  }
  const dayCutoff = candles[candles.length - 1].time - 86400;
  const day = candles.filter(c => c.time >= dayCutoff);
  const dayCandles = day.length ? day : candles.slice(-96);
  const shT = v => offset ? +(v - offset).toFixed(2) : v;
  return { candles: candles.slice(-600), spot, offset: +offset.toFixed(2), ticker: { last: spot || last,
    change: prev ? (last / prev - 1) * 100 : 0,
    high: shT(m.regularMarketDayHigh || Math.max(...dayCandles.map(c => c.high))),
    low: shT(m.regularMarketDayLow || Math.min(...dayCandles.map(c => c.low))),
    volume: dayCandles.reduce((a, c) => a + c.volume, 0) } };
}

const GEMINI_MODELS = ["gemini-3.5-flash-lite", "gemini-3.8-flash", "gemini-2.5-flash"];
async function askGemini(key, prompt) {
  let lastStatus = 0;
  for (const model of GEMINI_MODELS) {
    const r = await fetch(
      "https://generativelanguage.googleapis.com/v1beta/models/" + model + ":generateContent",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": key },
        body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { temperature: 0.4, maxOutputTokens: 1400 } }),
      }
    );
    const d = await r.json().catch(() => ({}));
    if (r.ok) {
      const text = d?.candidates?.[0]?.content?.parts?.map(p => p.text || "").join("") || "";
      if (text) return { text, model };
    }
    lastStatus = r.status;
    if (r.status !== 404) break;
  }
  throw new Error("Gemini " + lastStatus);
}
async function askGroq(key, prompt) {
  const r = await fetch("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + key },
    body: JSON.stringify({
      model: "llama-3.3-70b-versatile",
      messages: [{ role: "user", content: prompt }], temperature: 0.4, max_tokens: 1400,
    }),
  });
  const d = await r.json();
  if (!r.ok) throw new Error("Groq " + r.status);
  return d?.choices?.[0]?.message?.content || "";
}
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin") || "";
    if (request.method === "OPTIONS") return new Response(null, { headers: cors(origin) });
    if (url.pathname === "/" || url.pathname === "/health") {
      return json({ ok: true, service: "ai-trading-pro voice", ai: !!(env.GEMINI_API_KEY || env.GROQ_API_KEY) }, 200, origin);
    }

    if (url.pathname === "/market") {
      try {
        const code = (url.searchParams.get("symbol") || "").toUpperCase();
        const tf = url.searchParams.get("tf") || "15m";
        const d = await marketData(code, tf);
        return json({ ok: true, symbol: code, tf, candles: d.candles, ticker: d.ticker, spot: d.spot || null, offset: d.offset || 0 }, 200, origin);
      } catch (e) { return json({ ok: false, error: String(e && e.message || e) }, 502, origin); }
    }
    if (url.pathname === "/markets") {
      const rows = await Promise.all(Object.keys(MARKETS).map(async code => {
        try { const d = await marketData(code, "15m");
          return { symbol: code, last: d.ticker.last, change: d.ticker.change };
        } catch (e) { return null; }
      }));
      return json({ ok: true, rows: rows.filter(Boolean) }, 200, origin);
    }
    if (url.pathname === "/news") {
      const headlines = await news();
      return json({ ok: true, headlines, items: headlines.map(title => ({ title, source: "Crypto news" })) }, 200, origin);
    }
    if (url.pathname === "/chat" && request.method === "POST") {
      let body = {};
      try { body = await request.json(); } catch (e) {}
      const message = String(body.message || body.question || "").slice(0, 2000);
      if (!message) return json({ ok: false, error: "message required" }, 400, origin);
      const context = (typeof body.context === "string" ? body.context : JSON.stringify(body.context || {})).slice(0, 7000);
      const history = (Array.isArray(body.history) ? body.history : []).slice(-8)
        .map(h => (h && h.role === "assistant" ? "Assistant: " : "User: ") +
          String((h && h.content) || "").slice(0, 500))
        .filter(x => x.length > 8).join("\n").slice(0, 4000);
      const wantsAnalysis = /kyun|kyon|reverse|report|analysis|why|wajah|news|khabar|plan|trap|signal|support|resistance|level|क्यों|रिपोर्ट|विश्लेषण|खबर|ट्रैप|सिग्नल|प्लान/i.test(message) ||
        /[\u0600-\u06FF]/.test(message);
      let headlines = [];
      if (wantsAnalysis) { try { headlines = await news(); } catch (e) {} }
      const prompt =
        "You are the AI Trading Pro voice assistant. Never address the user by any personal name; use a neutral greeting only. Reply language: if the request language starts with hi or the user wrote Hindi/Devanagari, reply in simple Hindi (Devanagari script); if the user clearly wrote English, reply in English; otherwise reply in simple Urdu script. Request language: " + (body.language || "ur-PK") + ". " +
        "Give a COMPLETE, structured analysis, not a one-line answer: about 8-14 short sentences, easy to listen to, no markdown tables. " +
        "Use this order when relevant: (1) price now, 24h change, high/low; (2) why the move or reversal likely happened: liquidity sweep below/above a level, support/resistance holding, RSI oversold/overbought, short covering or long closing, EMA20/EMA50 trend and structure; " +
        "(3) key levels above (resistance/BSL) and below (support/SSL); (4) trap state, score out of 10, pinpoint Entry, Stop Loss, TP1/Target if present; (5) simple plan: wait for confirmation, do not chase price; " +
        "(6) risk caution: maximum 5x leverage, only 1% risk per trade, educational only, no profit guarantee. " +
        "Write every price/level as digits with commas like 44,908, never spelled out in Urdu or Hindi words, so numbers stay exact. " +
        "ALWAYS use the numbers in the live context below. NEVER say you do not know, unknown, or that there is some issue when the context contains price/levels/trap data; instead explain the most likely reason from that data and clearly say it is an estimate, not certainty. " +
        "If a number is missing, skip it and use the other numbers. Mention a news headline only if it is truly relevant; do not invent news, ETF flows or events. " +
        "Live site context JSON: " + context +
        (headlines.length ? "\nLatest crypto headlines: " + headlines.join(" | ") : "") +
        (history ? "\nRecent conversation:\n" + history : "") + "\nUser: " + message;
      try {
        let reply = "", model = "";
        if (env.GEMINI_API_KEY) { const g = await askGemini(env.GEMINI_API_KEY, prompt); reply = g.text; model = g.model; }
        else if (env.GROQ_API_KEY) reply = await askGroq(env.GROQ_API_KEY, prompt);
        else return json({ ok: false, error: "AI key not set yet. Add GEMINI_API_KEY secret in Cloudflare." }, 503, origin);
        return json({ ok: true, reply, model }, 200, origin);
      } catch (e) {
        return json({ ok: false, error: String(e && e.message || e) }, 502, origin);
      }
    }
    return json({ ok: false, error: "not found" }, 404, origin);
  },
};
