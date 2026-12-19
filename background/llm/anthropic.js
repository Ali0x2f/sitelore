// Anthropic Claude Messages API, called directly from the extension.
export async function complete(cfg, { system, prompt, json, maxTokens = 1500, signal }) {
  const res = await fetch(cfg.baseUrl.replace(/\/$/, '') + '/messages', {
    method: 'POST',
    signal,
    headers: {
      'content-type': 'application/json',
      'x-api-key': cfg.apiKey,
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true',
    },
    body: JSON.stringify({
      model: cfg.model,
      max_tokens: maxTokens,
      // the system prompt is identical across batches, so cache it
      system: [{ type: 'text', text: system + (json ? '\nRespond with a single JSON object only.' : ''), cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: prompt }],
    }),
  });
  if (!res.ok) throw new Error(`Claude: HTTP ${res.status} ${(await res.text()).slice(0, 300)}`);
  const data = await res.json();
  const text = (data.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
  const u = data.usage || {};
  return { text, usage: { in: (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0), out: u.output_tokens ?? 0 } };
}
