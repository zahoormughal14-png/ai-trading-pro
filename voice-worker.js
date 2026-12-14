/**
 * AI Trading Pro - secure conversational assistant backend.
 * Deploy as a Cloudflare Worker (or adapt to another serverless runtime).
 * Configure secrets/settings in the Worker dashboard:
 *   OPENAI_API_KEY (secret)
 *   OPENAI_MODEL (text model enabled for your API project)
 *   ALLOWED_ORIGIN (exact HTTPS GitHub Pages origin)
 *
 * Never put OPENAI_API_KEY in index.html or browser storage.
 */
const corsHeaders = (origin, allowed) => ({
  "Access-Control-Allow-Origin": origin === allowed ? allowed : "null",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Vary": "Origin"
});
export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    const allowed = env.ALLOWED_ORIGIN || "";
    const cors = corsHeaders(origin, allowed);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    if (origin !== allowed || !allowed) return Response.json({ error: "Origin not allowed." }, { status: 403, headers: cors });
    const url = new URL(request.url);
    if (url.pathname !== "/chat" || request.method !== "POST") return Response.json({ error: "Not found." }, { status: 404, headers: cors });
    if (!env.OPENAI_API_KEY || !env.OPENAI_MODEL) return Response.json({ error: "Backend is missing its API key or model configuration." }, { status: 503, headers: cors });
    let body;
    try { body = await request.json(); } catch { return Response.json({ error: "Invalid JSON." }, { status: 400, headers: cors }); }
    const messages = Array.isArray(body.messages) ? body.messages.slice(-12) : [];
    if (!messages.length || messages.some(m => !["user","assistant"].includes(m.role) || typeof m.content !== "string" || m.content.length > 1600)) {
      return Response.json({ error: "A valid conversation is required." }, { status: 400, headers: cors });
    }
    const language = ["ur-PK","hi-IN","en-US"].includes(body.language) ? body.language : "ur-PK";
    const market = body.market && typeof body.market === "object" ? body.market : {};
    const instructions = [
      "You are AI Trading Pro's friendly educational market and chart assistant.",
      "Speak naturally and conversationally. Reply in the user's selected language: " + language + ". If the user speaks another of Urdu, Hindi, or English, understand them and prefer the selected language.",
      "Explain chart concepts such as BSL, SSL, EQH/EQL, liquidity sweeps, SFP, Turtle Soup, FVG, order blocks, BOS and CHoCH in simple terms.",
      "Use the supplied market snapshot only as limited context. Say when data is missing, delayed, approximate, or unavailable. Never invent live prices or claim access to data not supplied.",
      "Educational explanations only. Do not give personalized financial advice, direct buy/sell instructions, entry/stop-loss/take-profit levels, or guaranteed forecasts. Do not place or execute orders.",
      "Be concise unless the user asks for detail. Ask one clarifying question only when needed."
    ].join("\n");
    const input = [
      ...messages.map(m => ({ role: m.role, content: [{ type: "input_text", text: m.content }] })),
      { role: "user", content: [{ type: "input_text", text: "Current website market context (data may be incomplete): " + JSON.stringify(market) }] }
    ];
    try {
      const upstream = await fetch("https://api.openai.com/v1/responses", {
        method: "POST",
        headers: { "Authorization": "Bearer " + env.OPENAI_API_KEY, "Content-Type": "application/json" },
        body: JSON.stringify({ model: env.OPENAI_MODEL, instructions: instructions + "\\n" + safeContext, input, max_output_tokens: 500 })
      });
      const result = await upstream.json();
      if (!upstream.ok) return Response.json({ error: result.error?.message || "AI provider request failed." }, { status: 502, headers: cors });
      const reply = (result.output || []).flatMap(item => item.content || []).filter(part => part.type === "output_text").map(part => part.text).join("\n").trim();
      if (!reply) return Response.json({ error: "No text reply was returned." }, { status: 502, headers: cors });
      return Response.json({ reply }, { headers: { ...cors, "Content-Type": "application/json" } });
    } catch {
      return Response.json({ error: "AI provider is temporarily unavailable." }, { status: 502, headers: cors });
    }
  }
};
