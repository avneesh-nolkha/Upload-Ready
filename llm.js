// One small adapter per API style. The agent loop only uses these four methods:
//   user(text)                -> a user message for the history
//   send(config, history)     -> call the API with the whole history
//   read(data)                -> { message, text, calls: [{ id, name, args }] }
//   results(list)             -> history messages carrying the tool results

const notChat = /whisper|tts|guard|embed|dall|audio|image|realtime|moderation|transcribe|orpheus|sora/i;

const PROVIDERS = {
  gemini: { label: 'Google Gemini', style: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    models: ['gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'] },
  claude: { label: 'Claude (Anthropic)', style: 'claude', baseUrl: 'https://api.anthropic.com/v1',
    models: ['claude-haiku-5-5', 'claude-sonnet-5-6', 'claude-opus-5-6', 'claude-fable-5-2'] },
  grok: { label: 'Grok (xAI)', style: 'openai', baseUrl: 'https://api.x.ai/v1', models: ['grok-4.7', 'grok-4.6', 'grok-4.5', 'grok-4.3'] },
  openai: { label: 'OpenAI', style: 'openai', baseUrl: 'https://api.openai.com/v1', models: [],
    keep: (m) => /^(gpt|o\d|chat)/.test(m.id) && !notChat.test(m.id) },
  openrouter: { label: 'OpenRouter', style: 'openai', baseUrl: 'https://openrouter.ai/api/v1', models: [],
    keep: (m) => !m.supported_parameters || m.supported_parameters.includes('tools'), first: (id) => id.endsWith(':free') },
  groq: { label: 'Groq', style: 'openai', baseUrl: 'https://api.groq.com/openai/v1', models: [], keep: (m) => !notChat.test(m.id) },
  other: { label: 'Other (OpenAI-compatible)', style: 'openai', baseUrl: '', models: [] },
};

// Which service does a key belong to? Told apart by how it starts.
function detectProvider(key) {
  const rules = [[/^sk-ant-/, 'claude'], [/^sk-or-/, 'openrouter'], [/^gsk_/, 'groq'], [/^xai-/, 'grok'], [/^(AIza|AQ\.)/, 'gemini'], [/^sk-/, 'openai']];
  return rules.find(([pattern]) => pattern.test(key))?.[1] || null;
}

// Busy or rate-limited answers are usually temporary, so wait and try again.
const BUSY = [429, 500, 502, 503, 529];
const WAITS = [3, 6, 12, 24]; // seconds
let onBusy = () => {}; // set by whoever is waiting, to tell the user

function explain(status, detail) {
  if (status === 429) return `Rate limit reached (429: ${detail}). Wait a minute, or pick another model in Settings.`;
  if (BUSY.includes(status)) return `The model is busy (${status}: ${detail}). This is the provider's side, not your key. Wait a minute, or pick another model in Settings.`;
  return `The API returned ${status}: ${detail}. Check the key and model name in Settings.`;
}

async function post(url, headers, body) {
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
    const data = await response.json().catch(() => ({}));
    if (response.ok) return data;
    const detail = data.error?.message || (typeof data.error === 'string' ? data.error : response.statusText);
    // how long the service asks us to wait, if it says
    const asked = Number(response.headers.get('retry-after'))
      || parseFloat(data.error?.details?.find((d) => d.retryDelay)?.retryDelay) || 0;
    if (!BUSY.includes(response.status) || attempt >= WAITS.length || asked > 60) {
      throw new Error(explain(response.status, detail));
    }
    const seconds = Math.ceil(Math.max(WAITS[attempt], asked));
    onBusy({ status: response.status, seconds, attempt: attempt + 1, of: WAITS.length });
    await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
  }
}

async function get(url, headers) {
  const response = await fetch(url, { headers });
  if (!response.ok) throw new Error(`Could not list models (${response.status}).`);
  return response.json();
}

const claudeHeaders = (apiKey) => ({
  'x-api-key': apiKey,
  'anthropic-version': '2023-06-01',
  'anthropic-dangerous-direct-browser-access': 'true',
});

const noAnswer = (why) => new Error(`The model sent no answer (${why || 'unknown reason'}). Try again.`);

const STYLES = {
  gemini: {
    async listModels({ baseUrl, apiKey }) {
      const data = await get(`${baseUrl}/models?pageSize=1000`, { 'x-goog-api-key': apiKey });
      return data.models.filter((m) => m.supportedGenerationMethods?.includes('generateContent'))
        .map((m) => m.name.replace('models/', ''))
        .filter((id) => !notChat.test(id));
    },
    user: (text) => ({ role: 'user', parts: [{ text }] }),
    send: ({ baseUrl, apiKey, model, system, tools }, history) =>
      post(`${baseUrl}/models/${encodeURIComponent(model)}:generateContent`, { 'x-goog-api-key': apiKey }, {
        systemInstruction: { parts: [{ text: system }] },
        contents: history,
        tools: [{ functionDeclarations: tools }],
      }),
    read(data) {
      const message = data.candidates?.[0]?.content; // kept as received, so thought signatures survive
      if (!message?.parts) throw noAnswer(data.candidates?.[0]?.finishReason || data.promptFeedback?.blockReason);
      return {
        message,
        text: message.parts.filter((p) => p.text && !p.thought).map((p) => p.text).join('\n').trim(),
        calls: message.parts.filter((p) => p.functionCall).map((p) => p.functionCall),
      };
    },
    results: (list) => [{
      role: 'user',
      parts: list.map(({ call, result }) => ({
        functionResponse: { ...(call.id && { id: call.id }), name: call.name, response: result },
      })),
    }],
  },

  claude: {
    async listModels({ baseUrl, apiKey }) {
      return (await get(`${baseUrl}/models?limit=100`, claudeHeaders(apiKey))).data.map((m) => m.id);
    },
    user: (text) => ({ role: 'user', content: text }),
    send: ({ baseUrl, apiKey, model, system, tools }, history) =>
      post(`${baseUrl}/messages`, claudeHeaders(apiKey), {
        model,
        max_tokens: 4096,
        system,
        messages: history,
        tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters })),
      }),
    read(data) {
      if (!data.content?.length) throw noAnswer(data.stop_reason);
      return {
        message: { role: 'assistant', content: data.content },
        text: data.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim(),
        calls: data.content.filter((b) => b.type === 'tool_use').map((b) => ({ id: b.id, name: b.name, args: b.input })),
      };
    },
    results: (list) => [{
      role: 'user',
      content: list.map(({ call, result }) => ({
        type: 'tool_result', tool_use_id: call.id, content: JSON.stringify(result), is_error: Boolean(result.error),
      })),
    }],
  },

  openai: {
    async listModels({ baseUrl, apiKey, provider }) {
      const { keep = () => true, first = () => false } = PROVIDERS[provider] || {};
      const ids = (await get(`${baseUrl}/models`, { Authorization: `Bearer ${apiKey}` })).data.filter(keep).map((m) => m.id);
      return ids.sort((a, b) => first(b) - first(a) || a.localeCompare(b));
    },
    user: (text) => ({ role: 'user', content: text }),
    send: ({ baseUrl, apiKey, model, system, tools }, history) =>
      post(`${baseUrl}/chat/completions`, { Authorization: `Bearer ${apiKey}` }, {
        model,
        messages: [{ role: 'system', content: system }, ...history],
        tools: tools.map((t) => ({ type: 'function', function: t })),
      }),
    read(data) {
      const raw = data.choices?.[0]?.message;
      if (!raw) throw noAnswer(data.choices?.[0]?.finish_reason);
      const toolCalls = raw.tool_calls || [];
      return {
        message: { role: 'assistant', content: raw.content ?? '', ...(toolCalls.length && { tool_calls: toolCalls }) },
        text: (raw.content || '').trim(),
        calls: toolCalls.map((c) => {
          let args = {};
          try { args = JSON.parse(c.function.arguments || '{}'); } catch { args = { _badJson: c.function.arguments }; }
          return { id: c.id, name: c.function.name, args };
        }),
      };
    },
    results: (list) => list.map(({ call, result }) => ({
      role: 'tool', tool_call_id: call.id, content: JSON.stringify(result),
    })),
  },
};
