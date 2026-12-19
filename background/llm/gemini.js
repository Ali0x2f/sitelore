// Google Gemini generateContent API.
export async function complete(cfg, { system, prompt, json, maxTokens = 1500, signal }) {
  const url = `${cfg.baseUrl.replace(/\/$/, '')}/models/${encodeURIComponent(cfg.model)}:generateContent`;
  const res = await fetch(url, {
    method: 'POST',
    signal,
    headers: { 'content-type': 'application/json', 'x-goog-api-key': cfg.apiKey },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: { temperature: 0.2, maxOutputTokens: maxTokens, ...(json ? { responseMimeType: 'application/json' } : {}) },
    }),
  });
  if (!res.ok) throw new Error(`Gemini: HTTP ${res.status} ${(await res.text()).slice(0, 300)}`);
  const data = await res.json();
  const text = (data.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('');
  return { text, usage: { in: data.usageMetadata?.promptTokenCount ?? 0, out: data.usageMetadata?.candidatesTokenCount ?? 0 } };
}
