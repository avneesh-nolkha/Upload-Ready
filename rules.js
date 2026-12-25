// Reading simple upload rules without an LLM. Shared by the panel and the on-page card.
const kbText = (kb) => (kb >= 1024 ? `${(kb / 1024).toFixed(1)} MB` : `${Math.round(kb * 10) / 10} KB`);

const FORMAT_NAMES = { 'image/jpeg': 'JPG', 'image/png': 'PNG', 'image/webp': 'WebP', 'application/pdf': 'PDF' };
const formatNames = (formats) => formats.map((f) => FORMAT_NAMES[f]).join(' or ');

// Which file types a field takes: "PDF only" in the text wins, else the input's accept list.
function formatsFrom(text, accept) {
  const mime = (word) => (/^jpe?g$/i.test(word) ? 'image/jpeg' : /^pdf$/i.test(word) ? 'application/pdf' : `image/${word.toLowerCase()}`);
  const only = text.match(/\b(jpe?g|png|pdf)\s+only\b/i) || text.match(/\bonly\s+(jpe?g|png|pdf)\b/i);
  if (only) return [mime(only[1])];
  const found = new Set();
  for (const token of accept.toLowerCase().split(',').map((t) => t.trim())) {
    if (/jpe?g/.test(token)) found.add('image/jpeg');
    else if (/png/.test(token)) found.add('image/png');
    else if (/webp/.test(token)) found.add('image/webp');
    else if (/pdf/.test(token)) found.add('application/pdf');
    else if (token === 'image/*') ['image/jpeg', 'image/png', 'image/webp'].forEach((t) => found.add(t));
  }
  return [...found];
}

function parseRules(text, accept = '') {
  const toKb = (n, unit) => Number(n) * (unit.toLowerCase() === 'mb' ? 1024 : 1);
  const rules = {};
  const range = text.match(/(\d+(?:\.\d+)?)\s*(kb|mb)?\s*(?:-|–|to|and)\s*(\d+(?:\.\d+)?)\s*(kb|mb)/i);
  const max = text.match(/(?:under|below|less than|max(?:imum)?(?: size)?(?: of)?|up to|not exceed(?:ing)?|not more than)\s*:?\s*(\d+(?:\.\d+)?)\s*(kb|mb)/i);
  if (range) {
    rules.minKb = toKb(range[1], range[2] || range[4]);
    rules.maxKb = toKb(range[3], range[4]);
  } else if (max) rules.maxKb = toKb(max[1], max[2]);
  const size = text.match(/(\d{2,4})\s*[×x]\s*(\d{2,4})\s*(?:px|pixels)/i);
  if (size) [rules.width, rules.height] = [Number(size[1]), Number(size[2])];
  const formats = formatsFrom(text, accept);
  if (formats.length) rules.formats = formats;
  return rules;
}

async function problemsWith(file, rules) {
  const problems = [];
  const kb = file.size / 1024;
  if (rules.formats && !rules.formats.includes(file.type)) problems.push(`must be ${formatNames(rules.formats)}`);
  if (rules.maxKb && kb > rules.maxKb) problems.push(`${kbText(kb)}, limit ${kbText(rules.maxKb)}`);
  if (rules.minKb && kb < rules.minKb) problems.push(`${kbText(kb)}, minimum ${kbText(rules.minKb)}`);
  if (rules.width && file.type.startsWith('image/')) {
    const image = await createImageBitmap(file);
    if (image.width !== rules.width || image.height !== rules.height) {
      problems.push(`${image.width} × ${image.height} px, needs ${rules.width} × ${rules.height}`);
    }
  }
  return problems;
}

const looksRejected = (message = '') => /reject|error|invalid|fail|too (large|big|small)|must/i.test(message);

const guessTag = (text) => (/sign/i.test(text) ? 'signature' : /photo|picture|selfie/i.test(text) ? 'photo'
  : /\bid\b|aadhaar|passport|pan\b|licen[cs]e|identity/i.test(text) ? 'id'
  : /document|certificate|proof|mark ?sheet|statement|resume|scan/i.test(text) ? 'document' : 'other');
