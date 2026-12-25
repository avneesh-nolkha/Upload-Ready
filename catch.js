// Notice a file that breaks a field's rules the moment it is chosen (rules.js does the reading).
// No LLM here. The agent only runs if the user clicks "Fix it".
(() => {
  const MAX_SEND = 7 * 1024 * 1024;
  const cards = new WeakMap();

  function rulesFor(input) {
    let box = input.parentElement;
    while (box.parentElement && box.parentElement !== document.body &&
           box.parentElement.querySelectorAll('input[type=file]').length === 1) box = box.parentElement;
    return parseRules(box.innerText, input.accept || '');
  }

  const LOGO = '<svg viewBox="0 0 128 128" width="30" height="30"><rect width="128" height="128" rx="30" fill="#c2552b"/><path d="M36 20h38l24 24v56a8 8 0 0 1-8 8H36a8 8 0 0 1-8-8V28a8 8 0 0 1 8-8z" fill="#fff6ea"/><path d="M63 50l22 23H72v22H54V73H41z" fill="#c2552b"/></svg>';

  function showCard(input, file, problems, fieldId) {
    const host = document.createElement('div');
    const root = host.attachShadow({ mode: 'closed' }); // the page cannot reach the button
    root.innerHTML = `<style>
      .card{font:13px/1.4 system-ui,-apple-system,"Segoe UI",sans-serif;background:#fff;color:#221f1b;border:1px solid #e6dfd1;border-radius:14px;
        box-shadow:0 8px 24px rgba(60,40,20,.16);padding:12px;margin:10px 0;display:flex;gap:11px;align-items:center;text-align:left;max-width:460px;animation:in .16s ease-out}
      .body{flex:1;min-width:0} b{display:block;font-size:13.5px}
      .chips{display:flex;flex-wrap:wrap;gap:5px;margin-top:5px} .chips span{background:#fbe6d3;color:#9a4a1d;border-radius:99px;padding:1px 8px;font-size:11.5px;font-weight:600}
      button{all:unset;cursor:pointer;border-radius:10px;font-weight:650} button:focus-visible{outline:2px solid #c2552b;outline-offset:2px}
      .fix{background:#c2552b;color:#fff;padding:8px 14px;white-space:nowrap} .no{color:#857c6e;padding:4px 6px}
      @keyframes in{from{opacity:0;transform:translateY(-4px)}to{opacity:1;transform:none}}
    </style><div class="card" role="status">${LOGO}<div class="body"><b>This file will be rejected</b><div class="chips"></div></div>
      <button class="fix">Fix it</button><button class="no" aria-label="Dismiss">✕</button></div>`;
    const chips = root.querySelector('.chips');
    for (const problem of problems) chips.append(Object.assign(document.createElement('span'), { textContent: problem }));
    const title = root.querySelector('b');
    root.querySelector('.no').onclick = () => host.remove();
    root.querySelector('.fix').onclick = (event) => {
      if (!event.isTrusted) return;
      if (file.size > MAX_SEND) return (title.textContent = 'Too big to pass over. Add it in the Upload Ready panel.');
      const reader = new FileReader();
      reader.onload = () => {
        const label = input.labels?.[0]?.innerText || input.name || input.id || '';
        chrome.runtime.sendMessage({ type: 'fix', fieldId, label: label.slice(0, 100), problems, dataUrl: reader.result });
        title.textContent = 'Fixing in the side panel. If it is closed, click the Upload Ready icon.';
        chips.remove();
        root.querySelector('.fix').remove();
      };
      reader.readAsDataURL(file);
    };
    input.insertAdjacentElement('afterend', host);
    cards.set(input, host);
  }

  document.addEventListener('change', async (event) => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || input.type !== 'file') return;
    cards.get(input)?.remove();
    const file = input.files[0];
    // untrusted events are the page's own scripts, or our own re-attach
    const known = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/bmp', 'application/pdf'];
    if (!event.isTrusted || !file || !known.includes(file.type)) return;
    const fieldId = `field${[...document.querySelectorAll('input[type=file]')].indexOf(input) + 1}`;
    const problems = await problemsWith(file, rulesFor(input));
    if (problems.length && input.files[0] === file) showCard(input, file, problems, fieldId);
  }, true);
})();
