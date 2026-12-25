// The Settings screen: key, service, model and a Test button, like Lamp in Nook.
const CUSTOM = '__custom__';

function toast(text) {
  const node = $('toast');
  node.textContent = text;
  node.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (node.hidden = true), 1600);
}

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  try { localStorage.setItem('urTheme', theme); } catch (e) { /* preview only */ }
  for (const b of document.querySelectorAll('#theme-seg button')) b.classList.toggle('on', b.dataset.theme === theme);
}

async function setTheme(theme) {
  applyTheme(theme);
  await chrome.storage.local.set({ theme });
}

const settings = (() => {
  let started = {}; // provider, model and URL the current conversation uses

  const status = (text, kind = '') => {
    $('keyStatus').textContent = text;
    $('keyStatus').className = `status ${kind}`;
  };

  function showModels(models, selected) {
    const names = [...new Set([selected, ...models].filter(Boolean))];
    $('model').replaceChildren(
      ...(selected ? [] : [new Option($('apiKey').value ? 'Pick a model' : 'Add a key first', '')]),
      ...names.map((name) => new Option(name, name)),
      new Option('Other… (type a name)', CUSTOM),
    );
    $('model').value = selected || '';
    $('customModel').hidden = true;
  }

  async function store(provider, patch) {
    const { saved = {} } = await chrome.storage.local.get('saved');
    saved[provider] = { ...saved[provider], ...patch };
    await chrome.storage.local.set({ provider, saved });
  }

  // Changing service or model starts a new conversation: message formats differ.
  async function changed() {
    const config = await loadConfig();
    if (history.length && ['provider', 'model', 'baseUrl'].some((k) => config[k] !== started[k])) {
      history = [];
      activity.info('Model changed, so the next message starts a new conversation.');
    }
    started = config;
    $('modelchip').textContent = config.apiKey ? config.model || 'Pick a model' : 'Add an API key';
    $('welcome').hidden = Boolean(config.apiKey);
  }

  async function paint() {
    const config = await loadConfig();
    $('apiKey').value = config.apiKey;
    $('provider').value = config.provider;
    $('baseUrl').value = config.baseUrl;
    $('baseUrlRow').hidden = config.provider !== 'other';
    status(config.apiKey ? 'Saved' : 'No key');
    showModels(PROVIDERS[config.provider].models, config.model);
    await changed();
    await refreshModels();
  }

  // Ask the service which models this key can use; fall back to a built-in list.
  async function refreshModels() {
    const config = await loadConfig();
    if (!config.apiKey || !config.baseUrl) return;
    try {
      const listed = await STYLES[config.style].listModels(config);
      const latest = await loadConfig(); // the user may have switched meanwhile
      if (latest.provider !== config.provider || latest.apiKey !== config.apiKey) return;
      if (!latest.model && listed.length) await store(latest.provider, { model: listed[0] });
      showModels(listed, latest.model || listed[0]);
      await changed();
    } catch (e) {
      status(e.message, 'bad');
    }
  }

  async function saveKey() {
    const apiKey = $('apiKey').value.trim();
    const detected = detectProvider(apiKey);
    if (detected) $('provider').value = detected;
    $('detected').textContent = detected ? `Looks like a ${PROVIDERS[detected].label} key.` : apiKey ? 'Unrecognised key. Pick the service below.' : '';
    const provider = $('provider').value;
    await store(provider, { apiKey });
    await paint();
    toast('Saved');
  }

  async function saveModel(model) {
    const { provider } = await loadConfig();
    await store(provider, { model });
    await changed();
    toast('Model saved');
  }

  async function test() {
    const config = await loadConfig();
    if (!config.apiKey || !config.model) return status('Add a key and pick a model first', 'bad');
    status('Testing…');
    $('test').disabled = true;
    const started = performance.now();
    onBusy = ({ status: code, seconds }) => status(`Busy (${code}). Trying again in ${seconds} s…`);
    try {
      const api = STYLES[config.style];
      const data = await api.send({ ...config, system: 'Reply briefly.', tools: [TOOLS[1].declaration] }, [api.user('Reply with the word OK.')]);
      api.read(data);
      status(`Works · ${((performance.now() - started) / 1000).toFixed(1)} s`, 'ok');
    } catch (e) {
      status(e.message, 'bad');
    }
    $('test').disabled = false;
  }

  for (const [id, { label }] of Object.entries(PROVIDERS)) $('provider').append(new Option(label, id));
  $('apiKey').onchange = saveKey;
  $('provider').onchange = async () => {
    const provider = $('provider').value;
    await chrome.storage.local.set({ provider });
    $('detected').textContent = '';
    await paint();
  };
  $('baseUrl').onchange = async () => {
    await store('other', { baseUrl: $('baseUrl').value.trim().replace(/\/+$/, '') });
    await paint();
  };
  $('model').onchange = async () => {
    if ($('model').value !== CUSTOM) return saveModel($('model').value);
    $('customModel').hidden = false;
    $('customModel').focus();
  };
  $('customModel').onchange = async () => {
    const name = $('customModel').value.trim();
    if (!name) return;
    await saveModel(name);
    $('customModel').value = '';
    showModels(PROVIDERS[(await loadConfig()).provider].models, name);
  };
  $('show').onclick = () => {
    const hidden = $('apiKey').type === 'password';
    $('apiKey').type = hidden ? 'text' : 'password';
    $('show').textContent = hidden ? 'Hide' : 'Show';
  };
  $('test').onclick = test;
  for (const b of document.querySelectorAll('#theme-seg button')) b.onclick = () => setTheme(b.dataset.theme);

  return { ready: paint() };
})();
