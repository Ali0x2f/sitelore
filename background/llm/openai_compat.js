// OpenAI-compatible chat completions: DeepSeek, OpenAI, OpenRouter, LM Studio, vLLM, Groq...
export async function complete(cfg, { system, prompt, json, maxTokens = 1500, signal }) {
  const body = {
    model: cfg.model,
    temperature: 0.2,
    max_tokens: maxTokens,
    messages: [{ role: 'system', content: system }, { role: 'user', content: prompt }],
    ...(json ? { response_format: { type: 'json_object' } } : {}),
  };
  let res;
  // Servers disagree on these parameters. When one is refused by name, change it and ask again.
  for (let attempt = 0; ; attempt++) {
    res = await fetch(cfg.baseUrl.replace(/\/$/, '') + '/chat/completions', {
      method: 'POST',
      signal,
      headers: { 'content-type': 'application/json', ...(cfg.apiKey ? { authorization: `Bearer ${cfg.apiKey}` } : {}) },
      body: JSON.stringify(body),
    });
    if (res.ok) break;
    const why = (await res.text()).slice(0, 600);
    if (attempt < 3 && res.status === 400) {
      if ('max_tokens' in body && /max_completion_tokens/.test(why)) { body.max_completion_tokens = body.max_tokens; delete body.max_tokens; continue; }
      if ('temperature' in body && /temperature/.test(why)) { delete body.temperature; continue; }
      if ('response_format' in body && /response_format/.test(why)) { delete body.response_format; continue; }
    }
    throw new Error(`${cfg.model}: HTTP ${res.status} ${why.slice(0, 300)}`);
  }
  const data = await res.json();
  return {
    text: data.choices?.[0]?.message?.content ?? '',
    usage: { in: data.usage?.prompt_tokens ?? 0, out: data.usage?.completion_tokens ?? 0 },
  };
}
