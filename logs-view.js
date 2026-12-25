// The Logs screen: choose runs, then download or copy them.
const logsView = (() => {
  const skipped = new Set(); // unticked runs
  let runs = [];

  const chosen = () => runs.filter((r) => !skipped.has(r.id));
  const text = () => logs.markdown(chosen(), SYSTEM, TOOLS.map((t) => t.declaration));

  function card(run) {
    const item = node('article', 'run');
    const tick = node('input');
    tick.type = 'checkbox';
    tick.checked = !skipped.has(run.id);
    tick.setAttribute('aria-label', `Include ${run.title}`);
    tick.onchange = () => { if (tick.checked) skipped.delete(run.id); else skipped.add(run.id); buttons(); };
    const body = node('div', 'run-body');
    const n = logs.queries(run);
    body.append(node('b', '', run.title), node('p', 'small', `${logs.when(run.at)} · ${run.model} · ${n} quer${n === 1 ? 'y' : 'ies'}`));
    const used = new Map();
    for (const name of logs.tools(run)) used.set(name, (used.get(name) || 0) + 1);
    const chips = node('div', 'chips');
    chips.append(...[...used].map(([name, count]) => node('span', 'chip tool', count > 1 ? `${name} ×${count}` : name)));
    if (run.events.some((e) => e.type === 'error')) chips.append(node('span', 'badge bad', 'Stopped by an error'));
    body.append(chips);
    const drop = node('button', 'x', '✕');
    drop.setAttribute('aria-label', `Delete ${run.title}`);
    drop.onclick = async () => {
      if (!confirm('Delete this run from the logs? This cannot be undone.')) return;
      await logs.remove([run.id]);
      paint();
    };
    item.append(tick, body, drop);
    return item;
  }

  function buttons() {
    const n = chosen().length;
    for (const id of ['dlLogs', 'copyLogs', 'copyTable']) $(id).disabled = !n;
    $('dlLogs').textContent = n ? `Download LLM_LOGS.md (${n} example${n > 1 ? 's' : ''})` : 'Nothing selected';
    $('clearLogs').disabled = !runs.length;
  }

  async function paint() {
    runs = await logs.all();
    $('runs').replaceChildren(...runs.map(card));
    $('noruns').hidden = runs.length > 0;
    buttons();
  }

  const copy = async (value, done) => {
    try { await navigator.clipboard.writeText(value); toast(done); } catch (e) { toast('Could not copy. Use Download.'); }
  };

  $('dlLogs').onclick = () => {
    const link = node('a');
    link.href = URL.createObjectURL(new Blob([text()], { type: 'text/markdown' }));
    link.download = 'LLM_LOGS.md';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10000);
  };
  $('copyLogs').onclick = () => copy(text(), 'Logs copied');
  $('copyTable').onclick = () => copy(logs.table(chosen()), 'Table copied. Paste it into README.md');
  $('clearLogs').onclick = async () => {
    if (!confirm('Delete every saved run? This cannot be undone.')) return;
    await logs.remove(runs.map((r) => r.id));
    paint();
  };

  return { paint };
})();
