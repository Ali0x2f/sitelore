// Local models through Ollama (no key, nothing leaves the machine).
export async function complete(cfg, { system, prompt, json, maxTokens = 1500, signal }) {
  const res = await fetch(cfg.baseUrl.replace(/\/$/, '') + '/api/chat', {
    method: 'POST',
    signal,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model: cfg.model,
      stream: false,
      messages: [{ role: 'system', content: system }, { role: 'user', content: prompt }],
      ...(json ? { format: 'json' } : {}),
      options: { temperature: 0.2, num_predict: maxTokens, num_ctx: 8192 },
    }),
  });
  if (res.status === 403) throw new Error('Ollama refused the request (403). Sitelore strips the Origin header automatically; if this persists start Ollama with OLLAMA_ORIGINS="moz-extension://*"');
  if (!res.ok) throw new Error(`Ollama: HTTP ${res.status} ${(await res.text()).slice(0, 300)}`);
  const data = await res.json();
  return { text: data.message?.content ?? '', usage: { in: data.prompt_eval_count ?? 0, out: data.eval_count ?? 0 } };
}
