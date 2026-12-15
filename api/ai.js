// Vercel Serverless Function: Backend Groq API Proxy
// Keeps GROQ_API_KEY strictly on the server (Environment Variable).

const ALLOWED_ORIGINS = [
  "https://manish-10275.github.io",
  "http://localhost:8787",
  "http://127.0.0.1:8787"
];

function setCors(req, res) {
  const origin = req.headers.origin || "";
  if (ALLOWED_ORIGINS.includes(origin) || origin.endsWith(".vercel.app")) {
    res.setHeader("Access-Control-Allow-Origin", origin);
  } else {
    res.setHeader("Access-Control-Allow-Origin", "*");
  }
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
}

export default async function handler(req, res) {
  setCors(req, res);

  if (req.method === "OPTIONS") {
    return res.status(204).end();
  }

  const apiKey = process.env.GROQ_API_KEY;
  const model = process.env.GROQ_MODEL || "llama-3.3-70b-versatile";

  if (req.method === "GET") {
    return res.status(200).json({
      ok: true,
      provider: "groq",
      model,
      configured: Boolean(apiKey)
    });
  }

  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  if (!apiKey) {
    return res.status(503).json({ error: "GROQ_API_KEY is not configured on the backend." });
  }

  try {
    const body = typeof req.body === "string" ? JSON.parse(req.body) : (req.body || {});
    const prompt = String(body.prompt || "").slice(0, 8000);
    const wantJson = Boolean(body.wantJson);
    const systemPrompt = String(
      body.systemPrompt ||
      (wantJson
        ? "You are BharatTrip B2B Refund Operations AI. Respond strictly with a valid JSON object matching the requested keys. Never invent rupee amounts or ticket IDs."
        : "You are BharatTrip B2B Refund Operations AI. Be concise, accurate, human, and strictly preserve every verified rupee figure, ticket ID, and date.")
    );

    if (!prompt.trim()) {
      return res.status(400).json({ error: "Prompt is required." });
    }

    const payload = {
      model,
      temperature: 0.2,
      max_tokens: 700,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: prompt }
      ]
    };
    if (wantJson) {
      payload.response_format = { type: "json_object" };
    }

    const groqRes = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${apiKey}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(payload)
    });

    const data = await groqRes.json();
    if (!groqRes.ok) {
      return res.status(groqRes.status).json({
        error: data?.error?.message || "Groq API request failed"
      });
    }

    const content = data?.choices?.[0]?.message?.content || "";
    return res.status(200).json({
      ok: true,
      provider: "groq",
      model,
      content
    });
  } catch (err) {
    return res.status(500).json({ error: err?.message || "Internal server error" });
  }
}
