// The custom tools. Each has a schema (what the LLM sees) and a run function.
// A failing tool throws an Error whose message says what to do next.

const files = new Map(); // id -> { tag, blob, ref, preview, pages }
// ref: lossless copy with the same framing. preview, pages: only for PDFs.
let outputCount = 0;
let targetTab = null; // the tab this run is working on
const attempts = new Map(); // field_id -> attaches in this run
const MAX_ATTEMPTS = 3;

const KB = 1024;

function getFile(id) {
  const file = files.get(id);
  if (!file) {
    const known = [...files.keys()].join(', ') || 'none. Ask the user to add files in the panel';
    throw new Error(`No file with id "${id}". Available ids: ${known}.`);
  }
  return file;
}

function positive(value, name) {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`"${name}" must be a number above 0, got ${JSON.stringify(value)}.`);
  }
  return value;
}

const fileName = (id) => `${files.get(id).tag}-${id}.${formatOf(files.get(id).blob)}`; // never the user's file name

// Pixel tools work on pictures only. A PDF has to be converted first.
function getImage(id, toolName) {
  const file = getFile(id);
  if (isPdf(file.blob)) {
    throw new Error(`"${id}" is a PDF and ${toolName} only works on images. Call convert_format with to "jpg" first, then ${toolName} on the new file.`);
  }
  return file;
}

function addOutput(blob, source, ref, extra = {}) {
  const id = `out${++outputCount}`;
  files.set(id, { tag: source.tag, blob, ref, ...extra });
  return id;
}

async function describe(id) {
  const file = getFile(id);
  const { tag, blob } = file;
  const info = { file_id: id, tag, format: formatOf(blob), size_kb: Math.round((blob.size / KB) * 10) / 10 };
  if (isPdf(blob)) return { ...info, pages: (file.pages ||= await pdfPageCount(blob)) };
  const bitmap = await createImageBitmap(blob);
  return { ...info, width: bitmap.width, height: bitmap.height };
}

// Draw onto a canvas, cropping from the centre so the picture is never stretched.
// keepAll fits the whole picture inside the box and leaves white around it; otherwise it fills the box and crops.
async function draw(blob, width, height, keepAll) {
  const bitmap = await createImageBitmap(blob);
  const w = width || bitmap.width;
  const h = height || bitmap.height;
  const scale = (keepAll ? Math.min : Math.max)(w / bitmap.width, h / bitmap.height);
  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff'; // JPG has no transparency
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(bitmap, (w - bitmap.width * scale) / 2, (h - bitmap.height * scale) / 2,
    bitmap.width * scale, bitmap.height * scale);
  return canvas;
}

async function inPage(func, args = []) {
  if (!targetTab) throw new Error('No tab to work on. Ask the user to open the upload page and run again.');
  try {
    const [injection] = await chrome.scripting.executeScript({ target: { tabId: targetTab }, func, args });
    return injection.result;
  } catch (e) {
    throw new Error(`Cannot access this page (${e.message}). Ask the user to open a normal web page. ` +
      'For a local file, enable "Allow access to file URLs" for this extension.');
  }
}

// ---- functions that run inside the web page ----
function scrapeUploadFields() {
  return [...document.querySelectorAll('input[type=file]')].map((input, i) => {
    input.dataset.uploadReady = `field${i + 1}`;
    // Walk up to the largest box that still holds only this upload field.
    let box = input.parentElement;
    while (box.parentElement && box.parentElement !== document.body &&
           box.parentElement.querySelectorAll('input[type=file]').length === 1) {
      box = box.parentElement;
    }
    const heading = (box.innerText || '').split('\n').map((l) => l.trim()).find((l) => l.length > 2 && l.length <= 60);
    const label = input.labels?.[0]?.innerText || heading || input.name || input.id || `Upload ${i + 1}`;
    return {
      field_id: `field${i + 1}`,
      label: label.trim().slice(0, 100),
      accept: input.accept || 'not stated',
      rules_text: box.innerText.trim().slice(0, 400),
    };
  });
}

function setFieldFile(fieldId, name, type, base64) {
  const input = document.querySelector(`input[data-upload-ready="${fieldId}"]`);
  if (!input) return false;
  let box = input.parentElement;
  while (box.parentElement && box.parentElement !== document.body &&
         box.parentElement.querySelectorAll('input[type=file]').length === 1) box = box.parentElement;
  box.dataset.uploadReadyBox = fieldId;
  input.dataset.uploadReadyBefore = box.innerText;
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const transfer = new DataTransfer();
  transfer.items.add(new File([bytes], name, { type }));
  input.files = transfer.files;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
  return input.files.length === 1;
}

// Feature 2: what did the page say after the file went in?
async function readFeedback(fieldId) {
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const input = document.querySelector(`input[data-upload-ready="${fieldId}"]`);
  const box = document.querySelector(`[data-upload-ready-box="${fieldId}"]`);
  if (!input || !box) return null;
  const before = new Set((input.dataset.uploadReadyBefore || '').split('\n').map((l) => l.trim()));
  const lines = box.innerText.split('\n').map((l) => l.trim()).filter((l) => l && !before.has(l));
  const alerts = [...document.querySelectorAll('[role=alert]')].map((el) => el.innerText.trim()).filter(Boolean);
  return { new_text: [...lines, ...alerts].join(' | ').slice(0, 500), browser_validation: input.validationMessage };
}

// Feature 3: how much detail survived compression? SSIM over the blocks that contain detail.
async function detailScore(blob, ref) {
  const full = await createImageBitmap(ref);
  const grey = async (source) => {
    const bitmap = await createImageBitmap(source);
    const canvas = new OffscreenCanvas(full.width, full.height);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, full.width, full.height);
    ctx.drawImage(bitmap, 0, 0, full.width, full.height);
    const { data } = ctx.getImageData(0, 0, full.width, full.height);
    const out = new Float32Array(full.width * full.height);
    for (let i = 0; i < out.length; i++) out[i] = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2];
    return { out, width: full.width, height: full.height };
  };
  const a = await grey(ref);
  const b = await grey(blob);
  let total = 0, blocks = 0;
  for (let y = 0; y + 8 <= a.height; y += 8) {
    for (let x = 0; x + 8 <= a.width; x += 8) {
      let ma = 0, mb = 0, va = 0, vb = 0, cov = 0;
      const each = (fn) => { for (let j = 0; j < 8; j++) for (let i = 0; i < 8; i++) fn((y + j) * a.width + x + i); };
      each((p) => { ma += a.out[p] / 64; mb += b.out[p] / 64; });
      each((p) => { va += (a.out[p] - ma) ** 2 / 63; vb += (b.out[p] - mb) ** 2 / 63; cov += (a.out[p] - ma) * (b.out[p] - mb) / 63; });
      if (va < 100) continue; // flat area, nothing to lose
      total += ((2 * ma * mb + 6.5) * (2 * cov + 58.5)) / ((ma * ma + mb * mb + 6.5) * (va + vb + 58.5));
      blocks++;
    }
  }
  return blocks ? Math.max(0, Math.round((total / blocks) * 100)) : 100;
}

// Bounding box of everything that differs from the top-left background colour.
async function trimmed(blob) {
  const canvas = await draw(blob);
  const { width, height } = canvas;
  const { data } = canvas.getContext('2d').getImageData(0, 0, width, height);
  let left = width, top = height, right = -1, bottom = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = (y * width + x) * 4;
      if (Math.abs(data[p] - data[0]) + Math.abs(data[p + 1] - data[1]) + Math.abs(data[p + 2] - data[2]) > 90) {
        left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y);
      }
    }
  }
  if (right < 0) return null;
  const pad = Math.round(Math.max(right - left, bottom - top) * 0.04);
  left = Math.max(0, left - pad); top = Math.max(0, top - pad);
  right = Math.min(width - 1, right + pad); bottom = Math.min(height - 1, bottom + pad);
  const w = right - left + 1, h = bottom - top + 1;
  if (w * h > width * height * 0.9) return null;
  const out = new OffscreenCanvas(w, h);
  out.getContext('2d').drawImage(canvas, left, top, w, h, 0, 0, w, h);
  return out.convertToBlob({ type: 'image/png' });
}

function toBase64(blob) {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.split(',')[1]);
    reader.readAsDataURL(blob);
  });
}

// ---- tool definitions ----
const str = (description) => ({ type: 'string', description });
const int = (description) => ({ type: 'integer', description });
const num = (description) => ({ type: 'number', description });
const reason = str('One short sentence, shown to the user, saying why you are calling this tool.');

function tool(name, description, properties, required, run) {
  return {
    declaration: {
      name,
      description,
      parameters: { type: 'object', properties: { reason, ...properties }, required: ['reason', ...required] },
    },
    run,
  };
}

const TOOLS = [
  tool('read_upload_rules',
    'Read the upload fields on the web page the user has open: field id, label, accepted types and the rule text next to each. Call this first.',
    {}, [],
    async () => {
      const fields = await inPage(scrapeUploadFields);
      if (!fields.length) throw new Error('This page has no file upload fields. Ask the user to open the upload form, or to type the limits.');
      return { fields };
    }),

  tool('inspect_file',
    'Get the format, size in KB and pixel dimensions (page count for a PDF) of one of the user\'s files or of a file you created.',
    { file_id: str('For example "file1" or "out2".') }, ['file_id'],
    async ({ file_id }) => describe(file_id)),

  tool('convert_format',
    'Change a file\'s type: image to another image format (jpg, png, webp), image to a one-page PDF, or one PDF page to an image. Creates a new file and leaves the original alone. Use it whenever a field needs a different type from the file.',
    {
      file_id: str('The file to convert.'),
      to: { type: 'string', enum: ['jpg', 'png', 'webp', 'pdf'], description: 'The type you want.' },
      max_kb: num('Only when "to" is pdf: keep the PDF under this many KB.'),
      page: int('Only when the file is a PDF: which page to turn into an image. Default 1.'),
    }, ['file_id', 'to'],
    async ({ file_id, to, max_kb, page = 1 }) => {
      const source = getFile(file_id);
      if (!MIME[to]) throw new Error('"to" must be one of jpg, png, webp, pdf.');
      if (max_kb !== undefined) positive(max_kb, 'max_kb');
      if (MIME[to] === source.blob.type) {
        throw new Error(`"${file_id}" is already ${to.toUpperCase()}, so there is nothing to convert.` +
          (max_kb ? ' To make it smaller, call compress_to_size.' : ' Carry on with this file.'));
      }
      if (to === 'pdf') {
        const picture = await flatten(source.ref || source.blob);
        const { blob, preview } = await pdfWithin([await flatten(source.blob)], max_kb);
        const ref = await canvasBlob(picture, 'image/png');
        return describe(addOutput(blob, source, ref, { preview, pages: 1 }));
      }
      const canvas = isPdf(source.blob) ? await renderPage(source.blob, page) : await flatten(source.blob);
      const blob = await canvasBlob(canvas, MIME[to], 0.95);
      const ref = await canvasBlob(canvas, 'image/png');
      const result = await describe(addOutput(blob, source, ref));
      if (!isPdf(source.blob)) return result;
      const pages = (source.pages ||= await pdfPageCount(source.blob));
      return { ...result, from_page: page, pages_in_pdf: pages };
    }),

  tool('resize_image',
    'Resize an image to an exact width and height. A photo is cropped from the centre to fill it; a signature or document is never cropped, white space is added instead. Creates a new file and leaves the original alone. Call before compress_to_size.',
    {
      file_id: str('The file to resize.'),
      width: int('Target width in pixels.'),
      height: int('Target height in pixels.'),
      format: { type: 'string', enum: ['jpg', 'png', 'webp'], description: 'Output format.' },
    }, ['file_id', 'width', 'height', 'format'],
    async ({ file_id, width, height, format }) => {
      const source = getImage(file_id, 'resize_image');
      positive(width, 'width');
      positive(height, 'height');
      if (width > 6000 || height > 6000) throw new Error('Width and height must be 6000 or less.');
      if (!MIME[format] || format === 'pdf') throw new Error('"format" must be jpg, png or webp. To make a PDF, use convert_format.');
      const keepAll = source.tag !== 'photo'; // cutting off the end of a signature or a line of text would spoil it
      const canvas = await draw(source.blob, Math.round(width), Math.round(height), keepAll);
      const blob = await canvas.convertToBlob({ type: MIME[format], quality: 0.95 });
      const ref = await (await draw(source.ref || source.blob, Math.round(width), Math.round(height), keepAll)).convertToBlob({ type: 'image/png' });
      return describe(addOutput(blob, source, ref));
    }),

  tool('compress_to_size',
    'Make a file fit under max_kb. An image is saved as JPG (WebP stays WebP) at the highest quality that fits, above min_kb if given, keeping its pixel dimensions. A PDF has its pages re-made as smaller pictures. Creates a new file.',
    {
      file_id: str('The file to compress.'),
      max_kb: num('Largest allowed size in KB.'),
      min_kb: num('Smallest allowed size in KB, only if the form states one.'),
    }, ['file_id', 'max_kb'],
    async ({ file_id, max_kb, min_kb = 0 }) => {
      const source = getFile(file_id);
      positive(max_kb, 'max_kb');
      if (min_kb >= max_kb) throw new Error(`min_kb (${min_kb}) must be smaller than max_kb (${max_kb}).`);
      if (isPdf(source.blob)) {
        if (source.blob.size <= max_kb * KB) throw new Error(`"${file_id}" is already under ${max_kb} KB. Use it as it is.`);
        const count = await pdfPageCount(source.blob);
        if (count > 10) throw new Error(`This PDF has ${count} pages; only PDFs of up to 10 pages can be compressed. Tell the user.`);
        const pages = [];
        for (let n = 1; n <= count; n++) pages.push(await renderPage(source.blob, n));
        const { blob, preview } = await pdfWithin(pages, max_kb);
        const ref = await canvasBlob(await flatten(pages[0]), 'image/png');
        const result = await describe(addOutput(blob, source, ref, { preview, pages: count }));
        return { ...result, note: 'Pages are now pictures, so their text can no longer be selected. Tell the user.' };
      }
      const canvas = await draw(source.blob);
      const type = source.blob.type === 'image/webp' ? 'image/webp' : 'image/jpeg';
      const encode = (quality) => canvas.convertToBlob({ type, quality });
      let low = 0.05, high = 1, best = null;
      for (let i = 0; i < 8; i++) { // binary search on JPG quality
        const quality = i === 0 ? 1 : (low + high) / 2;
        const blob = await encode(quality);
        if (blob.size <= max_kb * KB) { best = blob; low = quality; } else { high = quality; }
        if (i === 0 && best) break;
      }
      if (!best) throw new Error(`Still over ${max_kb} KB at the lowest quality. Use resize_image with a smaller width and height, then try again.`);
      if (best.size < min_kb * KB) {
        throw new Error(`Best result is ${(best.size / KB).toFixed(1)} KB, below the ${min_kb} KB minimum. ` +
          'If the form allows, use resize_image with a larger width and height; otherwise tell the user this file cannot meet the minimum.');
      }
      return describe(addOutput(best, source, source.ref || source.blob));
    }),

  tool('trim_margins',
    'Crop the empty background around a signature or scanned document, so the content gets more pixels and compresses better. Use before resize_image. Not for photographs of people.',
    { file_id: str('The file to trim.') }, ['file_id'],
    async ({ file_id }) => {
      const source = getImage(file_id, 'trim_margins');
      const blob = await trimmed(source.ref || source.blob);
      if (!blob) throw new Error('There is no empty margin worth trimming. Carry on with resize_image.');
      return describe(addOutput(blob, source, blob));
    }),

  tool('check_readability',
    'Score 0-100 how much detail (strokes, text, faces) survived compression. Call on the final file before attach_to_field.',
    { file_id: str('A compressed file.') }, ['file_id'],
    async ({ file_id }) => {
      const file = getFile(file_id);
      if (!file.ref) throw new Error(`"${file_id}" is an original, so there is nothing to compare. Call this on an outN file.`);
      const score = await detailScore(file.preview || file.blob, file.ref);
      file.score = score;
      const verdict = score >= 88 ? 'good' : score >= 75 ? 'borderline' : 'poor';
      return {
        file_id, score, verdict,
        advice: verdict === 'good' ? 'Safe to attach.'
          : 'Try another route: trim_margins for signatures and documents, or fewer pixels if the rules allow, then compress again. If nothing helps, warn the user.',
      };
    }),

  tool('check_page_response',
    'After attach_to_field, read what the page said about the file. A rejection may reveal a rule that was not written down: fix the file to satisfy it and attach again (3 attempts per field).',
    { field_id: str('The field you attached to.') }, ['field_id'],
    async ({ field_id }) => {
      const feedback = await inPage(readFeedback, [field_id]);
      if (!feedback) throw new Error(`Nothing was attached to "${field_id}" in this page. Call attach_to_field first.`);
      if (!feedback.new_text && !feedback.browser_validation) {
        return { message: 'The page showed no message. It may only check on Submit, so tell the user that.' };
      }
      return feedback;
    }),

  tool('attach_to_field',
    'Put a finished file into an upload field on the page. The user is asked to approve first. It never presses Submit. Run inspect_file or check the previous result meets every rule before calling.',
    {
      file_id: str('The finished file.'),
      field_id: str('A field_id returned by read_upload_rules.'),
    }, ['file_id', 'field_id'],
    async ({ file_id, field_id }, ui) => {
      const file = getFile(file_id);
      const info = await describe(file_id);
      const tries = attempts.get(field_id) || 0;
      if (tries >= MAX_ATTEMPTS) throw new Error(`Already attached to "${field_id}" ${MAX_ATTEMPTS} times. Stop and explain what the page still rejects.`);
      const approved = await ui.approve(info, file, fileName(file_id), field_id);
      if (!approved) throw new Error('The user declined. Do not retry; ask what they want changed.');
      attempts.set(field_id, tries + 1);
      const ok = await inPage(setFieldFile, [field_id, fileName(file_id), file.blob.type, await toBase64(file.blob)]);
      if (!ok) throw new Error(`Could not attach to "${field_id}". Call read_upload_rules again; if it still fails, tell the user to upload the file by hand using the download link.`);
      return { attached: info, field_id, attempt: tries + 1, next: 'Call check_page_response to see whether the page accepted it.' };
    }),
];
