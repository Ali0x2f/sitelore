# AI in SiteLore

[← Back to the README](../README.md)

## AI providers

AI is **optional and off by default**. Configure a provider in **Settings** (keys stay in `browser.storage.local` and are never exported).

| Provider | Key | Default model | Notes |
|---|---|---|---|
| **None** (default) | none | — | 100% local mode: everything except explanations and chat |
| **Ollama** (local) | none | `llama3.1:8b` | 100% offline. SiteLore strips the `Origin` header for localhost, so **no `OLLAMA_ORIGINS` setup** is needed |
| **DeepSeek** | ✅ | `deepseek-chat` | OpenAI-compatible endpoint, very cheap for bulk passes |
| **Google Gemini** | ✅ | `gemini-2.5-flash` | JSON mode via `responseMimeType` |
| **OpenAI-compatible** | optional | `gpt-4o-mini` | Works with OpenAI, OpenRouter, LM Studio, vLLM, Groq, Together… (just change the base URL) |
| **Anthropic Claude** | ✅ | `claude-sonnet-5-6` | Great for the synthesis tier |

Every provider has a **Test** button. Models are just text fields, so use whatever your account offers.

## Built to save tokens

Most "AI + traffic" tools paste raw JSON into a prompt and burn thousands of tokens per request. SiteLore does the heavy lifting **locally** and sends the model only a distilled view:

| Technique | Effect |
|---|---|
| **Local first** | Classification, templating, fingerprinting, dedupe and hidden-field detection run in plain JS with no AI |
| **Static roll-up** | 300 images become one line: `image:300/4.2 MB` |
| **Dedupe by template** | 500 calls to `/api/items/{id}` become **1** line with a hit count |
| **Schema, not samples** | `{id:int,title:str,owner:{email*:email},tags:[str]}` instead of 40 KB of JSON |
| **Compact notation** | `GET /api/items/{id} api 200×12 json auth:bearer \| res:{…}` |
| **Incremental** | Each endpoint stores a hash of its schema; unchanged endpoints are **never** re-sent |
| **Response cache** | Identical prompts are answered from IndexedDB at 0 tokens |
| **Batching** | Many endpoints per call, packed up to a token budget |
| **Hierarchical summaries** | Endpoints roll up into groups, groups into the site summary, so big sites stay small |
| **Model tiers** | A cheap or local model handles bulk passes; an optional strong model writes the synthesis |
| **Retrieval for chat** | BM25 picks only the ~12 most relevant endpoints for each question |
| **Guardrails** | Token and cost estimate before every run, plus a hard per-run token cap |
