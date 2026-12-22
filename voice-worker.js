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
