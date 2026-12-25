// The panel: this page's upload fields, your documents, and running the agent.
const fieldLabels = new Map(); // field_id -> label, for plain-language steps
const TAGS = ['photo', 'signature', 'id', 'document', 'other'];
const TAG_NAMES = { photo: 'Photo', signature: 'Signature', id: 'ID', document: 'Document', other: 'Other' };
const ACCEPTED = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/bmp', 'application/pdf'];
let fields = [];
let fieldState = new Map(); // field_id -> { attached, message }
let chosen = new Map(); // field_id -> file id picked by the user
let pageUrl = '';
let fileCount = 0;
let running = false;

const originals = () => [...files.entries()].filter(([id]) => id.startsWith('file'));
const node = (tag, className, text) => {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text !== undefined) n.textContent = text;
  return n;
};
const thumb = (file) => (file.url ||= URL.createObjectURL(file.preview || file.blob));
const sizeOf = (file) => `${isPdf(file.blob) ? 'PDF · ' : ''}${kbText(file.blob.size / 1024)}`;

// A PDF has no picture of its own, so draw its first page for the tiles and previews.
async function addPreview(file) {
  try {
    file.pages = await pdfPageCount(file.blob);
    file.preview = await canvasBlob(await renderPage(file.blob, 1, 96), 'image/png');
    file.url = null;
    renderDocs();
    renderFields();
  } catch (e) {
    activity.error('Cannot open this PDF', e.message);
  }
}

// ---- documents ----
function addFile(blob, tag, lockerId) {
  const id = `file${++fileCount}`;
  const file = { tag, blob, lockerId };
  files.set(id, file);
  if (isPdf(blob)) addPreview(file);
  renderDocs();
  renderFields();
  return id;
}

function addPicked(list) {
  for (const file of list) {
    if (!ACCEPTED.includes(file.type)) {
      activity.error('File skipped', 'Add a JPG, PNG, WebP, GIF, BMP or PDF file. iPhone HEIC photos need saving as JPG first.');
    }
    else addFile(file, guessTag(file.name));
  }
}

function renderDocs() {
  const tiles = originals().map(([id, file]) => {
    const tile = node('figure', 'doc');
    const image = node('img');
    if (!isPdf(file.blob) || file.preview) image.src = thumb(file);
    image.alt = TAG_NAMES[file.tag];

    const keep = node('button', `pin${file.lockerId ? ' on' : ''}`, file.lockerId ? '★' : '☆');
    keep.title = file.lockerId ? 'Saved on this device. Click to forget.' : 'Keep for next time';
    keep.setAttribute('aria-label', keep.title);
    keep.onclick = async () => {
      try {
        if (file.lockerId) { await locker.remove(file.lockerId); file.lockerId = null; toast('Forgotten'); }
        else { file.lockerId = await locker.add(file.tag, file.blob); toast('Kept for next time'); }
        renderDocs();
        countSaved();
      } catch (e) { activity.error('Could not save', e.message); }
    };

    const select = node('select');
    select.setAttribute('aria-label', 'What is this document?');
    select.append(...TAGS.map((t) => new Option(TAG_NAMES[t], t)));
    select.value = file.tag;
    select.onchange = async () => {
      file.tag = select.value;
      if (file.lockerId) await locker.retag(file.lockerId, file.tag);
      renderFields();
    };
    tile.append(image, keep, select, node('figcaption', '', sizeOf(file)));
    return tile;
  });

  const drop = node('button', 'drop');
  drop.append(node('b', '', '+'), node('span', '', tiles.length ? 'Add' : 'Add or drop images or PDFs'));
  drop.onclick = () => $('picker').click();
  $('docs').replaceChildren(...tiles, drop);
  $('docs').classList.toggle('empty', !tiles.length);
}

// ---- this page ----
async function scanPage() {
  if (running) return;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  let found = [];
  let message = 'No upload fields on this page. Open a form, then rescan.';
  try {
    const [injection] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: scrapeUploadFields });
    found = injection.result;
  } catch (e) {
    message = 'Upload Ready cannot read this tab. Open a web form. For a local file, allow access to file URLs in the extension’s details.';
  }
  if (tab?.url !== pageUrl) { fieldState = new Map(); chosen = new Map(); pageUrl = tab?.url; }
  fields = found.map((f) => ({ ...f, rules: parseRules(f.rules_text, f.accept) }));
  fieldLabels.clear();
  for (const f of fields) fieldLabels.set(f.field_id, f.label);
  $('nofields').textContent = message;
  renderFields();
}

const docFor = (field) => {
  const picked = chosen.get(field.field_id);
  if (picked === '') return null;
  if (picked && files.has(picked)) return picked;
  const tag = guessTag(field.label);
  return originals().find(([, f]) => f.tag === tag)?.[0] || null;
};

const ruleChips = ({ formats, width, height, minKb, maxKb }) => [
  formats && formatNames(formats),
  width && `${width} × ${height} px`,
  minKb ? `${kbText(minKb)} – ${kbText(maxKb)}` : maxKb && `under ${kbText(maxKb)}`,
].filter(Boolean);

let renderTurn = 0;
async function renderFields() {
  const turn = ++renderTurn;
  const cards = await Promise.all(fields.map(async (field) => {
    const id = docFor(field);
    const file = id && files.get(id);
    const state = fieldState.get(field.field_id) || {};
    const problems = file && !state.attached ? await problemsWith(file.blob, field.rules) : [];

    const card = node('article', 'field');
    const head = node('div', 'field-head');
    let badge = ['wait', 'Needs a document'];
    if (state.attached) badge = looksRejected(state.message) ? ['bad', 'Rejected'] : ['ok', state.message ? 'Accepted' : 'Attached'];
    else if (file) badge = problems.length ? ['fix', `${problems.length} to fix`] : ['ok', 'Ready'];
    head.append(node('h3', '', field.label), node('span', `badge ${badge[0]}`, badge[1]));

    const chips = node('div', 'chips');
    const rules = ruleChips(field.rules);
    chips.append(...(rules.length ? rules : ['Rules not clear yet']).map((r) => node('span', 'chip', r)));
    card.append(head, chips);

    const row = node('div', 'field-doc');
    const preview = node(file ? 'img' : 'span', 'mini');
    if (file) { if (!isPdf(file.blob) || file.preview) preview.src = thumb(file); preview.alt = ''; }
    const select = node('select');
    select.setAttribute('aria-label', `Document for ${field.label}`);
    select.append(new Option('No document', ''), ...originals().map(([fid, f]) => new Option(`${TAG_NAMES[f.tag]} · ${sizeOf(f)}`, fid)));
    select.value = id || '';
    select.onchange = () => { chosen.set(field.field_id, select.value); fieldState.delete(field.field_id); renderFields(); };
    row.append(preview, select);
    card.append(row);

    if (problems.length) card.append(node('p', 'problems', `Will fix: ${problems.join(' · ')}`));
    if (state.message) card.append(node('p', 'says', `Page says: ${state.message}`));
    return card;
  }));
  if (turn !== renderTurn) return; // a newer render is on its way

  const home = $('v-home');
  const atBottom = home.scrollHeight - home.scrollTop - home.clientHeight < 40;
  $('fields').replaceChildren(...cards);
  $('nofields').hidden = fields.length > 0;
  const todo = plan();
  $('fixall').hidden = !fields.length;
  $('fixall').disabled = running || !todo.length;
  $('fixall').textContent = running ? 'Working…' : todo.length ? `Fix and attach ${todo.length} file${todo.length > 1 ? 's' : ''}`
    : originals().length ? 'Nothing left to do' : 'Add a document to start';
  // redrawing the cards above must not push the newest step out of view
  if (atBottom && !$('activity').hidden) home.scrollTop = home.scrollHeight;
}

const plan = () => fields.filter((f) => docFor(f) && !fieldState.get(f.field_id)?.attached)
  .map((f) => ({ field: f, id: docFor(f) }));

// Called by activity.js after each tool succeeds, so the cards stay current.
function onToolResult(name, input, result) {
  if (name === 'attach_to_field') fieldState.set(input.field_id, { attached: true });
  if (name === 'check_page_response' && result.new_text) fieldState.set(input.field_id, { attached: true, message: result.new_text });
  renderFields();
}

// ---- running the agent ----
function busy(value) {
  running = value;
  for (const id of ['send', 'query', 'gear', 'logsbtn', 'reset', 'rescan', 'savelogs']) $(id).disabled = value;
  document.body.classList.toggle('busy', value);
  renderFields();
}

async function run(query, tabId, shownAs) {
  if (running) return;
  const before = history.length;
  showView('home');
  busy(true);
  try {
    targetTab = tabId ?? (await chrome.tabs.query({ active: true, currentWindow: true }))[0]?.id;
    await agent(query, shownAs);
    $('query').value = '';
  } catch (e) {
    history.length = before; // drop the half-finished turn so the next run is valid
    activity.error('Something went wrong', e.message);
  }
  busy(false);
  takePendingFix(); // one may have arrived while we were busy
}

function fixAll() {
  const todo = plan();
  const list = todo.map(({ field, id }) => `${id} into ${field.field_id} (${field.label})`).join('; ');
  run(`Make these fit their field's rules and attach them: ${list}.`, undefined,
    `Fix and attach: ${todo.map((t) => t.field.label).join(', ')}`);
}

// A file caught at a field on the page (catch.js -> background.js -> here).
let taking = false;
async function takePendingFix() {
  if (taking || running) return;
  taking = true;
  const { pendingFix } = await chrome.storage.session.get('pendingFix');
  const mine = pendingFix && pendingFix.windowId === (await chrome.windows.getCurrent()).id;
  if (mine) await chrome.storage.session.remove('pendingFix');
  taking = false;
  if (!mine) return;
  await settings.ready;
  await restored; // saved documents take the first file ids
  const blob = await (await fetch(pendingFix.dataUrl)).blob();
  await scanPage();
  const id = addFile(blob, guessTag(pendingFix.label));
  chosen.set(pendingFix.fieldId, id);
  fieldState.delete(pendingFix.fieldId);
  await run(`The user chose ${id} for upload field ${pendingFix.fieldId} and it breaks the rules (${pendingFix.problems.join('; ')}). Fix only that field and attach it.`,
    pendingFix.tabId, `Fix the file I chose for ${pendingFix.label || pendingFix.fieldId}`);
}

// ---- screens and controls ----
function showView(name) {
  $('v-home').hidden = name !== 'home';
  $('v-settings').hidden = name !== 'settings';
  $('v-logs').hidden = name !== 'logs';
  $('composer').hidden = name !== 'home';
  $('gear').classList.toggle('on', name === 'settings');
  $('logsbtn').classList.toggle('on', name === 'logs');
  if (name === 'home') renderFields();
  else if (name === 'logs') logsView.paint();
  else countSaved();
}

async function countSaved() {
  const n = (await locker.all()).length;
  $('savedCount').textContent = n ? `${n} document${n > 1 ? 's' : ''} kept on this device.` : 'Nothing saved yet.';
  $('erase').disabled = !n;
}

const restored = locker.all().then((documents) => {
  for (const d of documents) addFile(d.blob, d.tag, d.lockerId);
});

$('gear').onclick = () => showView($('v-settings').hidden ? 'settings' : 'home');
$('back').onclick = () => showView('home');
$('logs-back').onclick = () => showView('home');
$('logsbtn').onclick = () => showView($('v-logs').hidden ? 'logs' : 'home');
$('savelogs').onclick = () => showView('logs');
$('welcome-btn').onclick = () => { showView('settings'); $('apiKey').focus(); };
$('modelchip').onclick = () => { if (!running) showView('settings'); };
$('theme').onclick = () => setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
$('rescan').onclick = scanPage;
$('fixall').onclick = fixAll;
$('reset').onclick = () => location.reload();
$('composer-form').onsubmit = (event) => {
  event.preventDefault();
  const query = $('query').value.trim();
  if (query) run(query);
  else if (plan().length) fixAll();
};
$('picker').onchange = (event) => { addPicked(event.target.files); event.target.value = ''; };
document.addEventListener('dragover', (e) => { e.preventDefault(); $('docs').classList.add('over'); });
document.addEventListener('dragleave', (e) => { if (!e.relatedTarget) $('docs').classList.remove('over'); });
document.addEventListener('drop', (e) => { e.preventDefault(); $('docs').classList.remove('over'); addPicked(e.dataTransfer.files); });
$('erase').onclick = async () => {
  if (!confirm('Delete every saved document? This cannot be undone.')) return;
  await locker.erase();
  location.reload();
};

chrome.storage.session.onChanged.addListener((changes) => { if (changes.pendingFix?.newValue) takePendingFix(); });
chrome.tabs.onActivated.addListener(scanPage);
chrome.tabs.onUpdated.addListener((id, info, tab) => { if (info.status === 'complete' && tab.active) scanPage(); });
chrome.storage.local.get('theme').then(({ theme }) => applyTheme(theme || document.documentElement.dataset.theme));

renderDocs();
Promise.all([settings.ready, restored]).then(scanPage);
takePendingFix();
