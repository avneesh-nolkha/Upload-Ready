// What the agent is doing, in plain words, with every call and result one click away.
const activity = (() => {
  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const chain = () => document.getElementById('chain');
  const json = (value) => JSON.stringify(value, null, 2);
  const add = (node) => {
    document.getElementById('activity').hidden = false;
    chain().append(node);
    node.scrollIntoView({ block: 'end' });
    return node;
  };

  let attached = false; // did this run put a file on the page?
  const tagOf = (id) => files.get(id)?.tag || id;
  const fieldName = (id) => fieldLabels.get(id) || id;
  const TITLES = {
    read_upload_rules: () => 'Reading the form’s rules',
    inspect_file: (a) => `Looking at your ${tagOf(a.file_id)}`,
    trim_margins: (a) => `Trimming empty margins from the ${tagOf(a.file_id)}`,
    resize_image: (a) => `Resizing to ${a.width} × ${a.height}`,
    compress_to_size: (a) => `Compressing to under ${a.max_kb} KB`,
    convert_format: (a) => `Converting your ${tagOf(a.file_id)} to ${String(a.to).toUpperCase()}`,
    check_readability: () => 'Checking it is still readable',
    attach_to_field: (a) => `Attaching to ${fieldName(a.field_id)}`,
    check_page_response: () => 'Reading what the page says',
  };

  function summary(result) {
    if (result.fields) return `Found ${result.fields.length} upload field${result.fields.length === 1 ? '' : 's'}`;
    if (result.score !== undefined) return `Readability ${result.score}/100, ${result.verdict}`;
    if (result.attached) return result.attempt > 1 ? `Attached, try ${result.attempt}` : 'Attached';
    if (result.size_kb !== undefined) {
      const shape = result.pages ? `${result.pages} page${result.pages > 1 ? 's' : ''}` : `${result.width} × ${result.height}`;
      return `${result.format.toUpperCase()} · ${shape} · ${result.size_kb} KB`;
    }
    return result.new_text || result.message || '';
  }

  function query(shown) {
    attached = false;
    add(el('div', 'bubble', shown));
  }

  function llmCall(n, model, count, sent) {
    const node = el('details', 'llm');
    node.append(el('summary', '', `Query ${n} to ${model} · ${count} message${count === 1 ? '' : 's'} sent`), el('pre', '', sent));
    add(node);
  }

  function step(name, input, reason) {
    const node = el('div', 'step running');
    const body = el('div', 'step-body');
    body.append(el('b', '', (TITLES[name] || (() => name))(input)));
    if (reason) body.append(el('p', 'why', reason));
    const line = el('p', 'result');
    const details = el('details');
    const pre = el('pre', '', `call\n${json(input)}`);
    details.append(el('summary', '', name), pre);
    body.append(line, details);
    node.append(el('span', 'dot'), body);
    add(node);
    const finish = (state, text, detail) => {
      node.className = `step ${state}`;
      line.textContent = text;
      pre.textContent += `\n\nresult\n${detail}`;
      node.scrollIntoView({ block: 'end' });
    };
    return {
      done(result) {
        attached ||= name === 'attach_to_field';
        const unwell = result.verdict === 'poor' || looksRejected(result.new_text);
        finish(unwell ? 'bad' : 'done', summary(result), json(result));
        onToolResult(name, input, result);
      },
      fail(message) {
        finish('bad', message, message);
      },
    };
  }

  // models often send markdown even when asked not to
  const plain = (text) => String(text).replace(/\*\*(.+?)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1').replace(/^#+\s*/gm, '');

  function note(kind, title, text) {
    const node = el('div', `note ${kind}`);
    node.append(el('b', '', title), el('p', '', plain(text)));
    add(node);
  }

  function approve(info, file, name, fieldId) {
    return new Promise((resolve) => {
      const after = URL.createObjectURL(file.blob);
      const card = el('div', 'approve');
      card.innerHTML = `<h3></h3>
        <div class="compare"><img class="after" alt="After"><img class="before" alt="Before"><i></i>
          <span class="tagl">Before</span><span class="tagr">After</span>
          <input type="range" min="0" max="100" value="50" aria-label="Drag to compare before and after"></div>
        <div class="chips"></div>
        <div class="actions"><button class="btn primary yes">Attach</button><button class="btn no">Not this</button><a class="linkbtn">Download</a></div>`;
      card.querySelector('h3').textContent = `Attach this to ${fieldName(fieldId)}?`;
      const chips = [info.format.toUpperCase(), info.pages ? `${info.pages} page${info.pages > 1 ? 's' : ''}` : `${info.width} × ${info.height} px`, `${info.size_kb} KB`];
      if (file.score !== undefined) chips.push(`Readability ${file.score}`);
      card.querySelector('.chips').append(...chips.map((c) => el('span', 'chip', c)));
      card.querySelector('.after').src = file.preview ? URL.createObjectURL(file.preview) : after; // a PDF shows its first page
      const before = card.querySelector('.before');
      before.src = URL.createObjectURL(file.ref || file.preview || file.blob);
      const slide = (v) => {
        before.style.clipPath = `inset(0 ${100 - v}% 0 0)`;
        card.querySelector('.compare i').style.left = `${v}%`;
      };
      slide(50);
      card.querySelector('input').oninput = (e) => slide(e.target.value);
      Object.assign(card.querySelector('a'), { href: after, download: name });
      const answer = (yes) => {
        card.className = 'approve answered';
        card.textContent = yes ? `✓ You approved attaching to ${fieldName(fieldId)}` : 'You chose not to attach this one';
        logs.add('approval', { approved: yes });
        resolve(yes);
      };
      card.querySelector('.yes').onclick = () => answer(true);
      card.querySelector('.no').onclick = () => answer(false);
      add(card);
    });
  }

  return {
    query, llmCall, step, approve,
    say: (text) => note('say', 'Agent', text),
    final: (text) => note('final', /\?\s*$/.test(plain(text)) ? 'Needs your answer' : attached ? 'Done' : 'Reply', text),
    error: (title, text) => note('error', title, text),
    info: (text) => note('say', 'Note', text),
    busy: ({ status, seconds, attempt, of }) => add(el('p', 'retry',
      `${status === 429 ? 'Rate limit' : 'Model busy'} (${status}). Trying again in ${seconds} s, retry ${attempt} of ${of}.`)),
  };
})();
