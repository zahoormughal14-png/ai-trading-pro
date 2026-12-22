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
      const titles = [...xml.matchAll(/<title>(?:<!\[CDATA\[)?([^<\]]+)/g)]
        .map(m => m[1].trim()).filter(t => t.length > 15).slice(1, 6);
      if (titles.length) return titles;
    } catch (e) { /* try next feed */ }
  }
  return [];
}
async function askGemini(key, prompt) {
  const r = await fetch(
    "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-lite:generateContent?key=" + key,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] }),
    }
  );
  const d = await r.json();
  if (!r.ok) throw new Error("Gemini " + r.status);
  return d?.candidates?.[0]?.content?.parts?.map(p => p.text || "").join("") || "";
}
async function askGroq(key, prompt) {
  const r = await fetch("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + key },
    body: JSON.stringify({
      model: "llama-3.3-70b-versatile",
      messages: [{ role: "user", content: prompt }],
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
      return json({ ok: true, headlines: await news() }, 200, origin);
    }
    if (url.pathname === "/chat" && request.method === "POST") {
      let body = {};
      try { body = await request.json(); } catch (e) {}
      const message = String(body.message || body.question || "").slice(0, 2000);
      if (!message) return json({ ok: false, error: "message required" }, 400, origin);
      const context = String(body.context || "").slice(0, 3000);
      const prompt =
        "You are the AI Trading Pro voice assistant. Reply in simple Urdu script unless the user wrote English. " +
        "Keep it short and clear for listening. Trading answers are educational only, never guarantee profit, " +
        "always mention stop loss and low risk. Live site context: " + context + "\nUser: " + message;
      try {
        let reply = "";
        if (env.GEMINI_API_KEY) reply = await askGemini(env.GEMINI_API_KEY, prompt);
        else if (env.GROQ_API_KEY) reply = await askGroq(env.GROQ_API_KEY, prompt);
        else return json({ ok: false, error: "AI key not set yet. Add GEMINI_API_KEY secret in Cloudflare." }, 503, origin);
        return json({ ok: true, reply }, 200, origin);
      } catch (e) {
        return json({ ok: false, error: String(e && e.message || e) }, 502, origin);
      }
    }
    return json({ ok: false, error: "not found" }, 404, origin);
  },
};
