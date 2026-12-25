// Every run is saved on this device: each query with the full history it carried, the model's reply,
// every tool call and result. Exported as Markdown for the assignment's LLM_LOGS.md.
const logs = (() => {
  const MAX_RUNS = 40;
  let current = null;
  let writing = Promise.resolve();

  const all = async () => (await chrome.storage.local.get('runs')).runs || [];
  const queue = (job) => (writing = writing.then(job).catch((e) => console.warn('Log not saved', e)));

  function save() {
    const run = current;
    return queue(async () => {
      const runs = await all();
      const i = runs.findIndex((r) => r.id === run.id);
      if (i < 0) runs.push(run);
      else runs[i] = run;
      await chrome.storage.local.set({ runs: runs.slice(-MAX_RUNS) });
    });
  }

  const start = (info) => {
    current = { id: crypto.randomUUID(), at: Date.now(), events: [], ...info };
    return save();
  };
  const add = (type, data) => {
    if (!current) return;
    current.events.push({ type, ...data });
    save();
  };
  const remove = (ids) => queue(async () => chrome.storage.local.set({ runs: (await all()).filter((r) => !ids.includes(r.id)) }));

  // ---- Markdown ----
  const when = (at) => new Date(at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
  const block = (value, lang = 'json') => `\`\`\`\`${lang}\n${typeof value === 'string' ? value : JSON.stringify(value, null, 2)}\n\`\`\`\``;
  const cell = (text) => String(text).replace(/\|/g, '\\|').replace(/\s+/g, ' ');
  const tools = (run) => run.events.filter((e) => e.type === 'tool').map((e) => e.name);
  const queries = (run) => run.events.filter((e) => e.type === 'query').length;

  const table = (runs) => [
    '| Example | What was asked | Model | Tools the agent used, in order | Queries |',
    '|---|---|---|---|---|',
    ...runs.map((r, i) => `| ${i + 1} | ${cell(r.title)} | ${cell(r.model)} | ${tools(r).map((t) => `\`${t}\``).join(' → ') || 'none'} | ${queries(r)} |`),
  ].join('\n');

  function example(run, number) {
    const out = [
      `## Example ${number}: ${run.title}`,
      `Model: \`${run.model}\` (${run.service}) · ${when(run.at)}${run.site ? ` · page: ${run.site}` : ''}`,
      `**User message**\n\n${block(run.query, 'text')}`,
    ];
    for (const e of run.events) {
      if (e.type === 'query') {
        out.push(`### Query ${e.n}`, `Sent to the model: ${e.messages.length} message(s), the whole conversation so far.`,
          `<details><summary>Everything sent with Query ${e.n}</summary>\n\n${block(e.messages)}\n\n</details>`);
      } else if (e.type === 'busy') {
        out.push(`*The provider answered ${e.status}; retried after ${e.seconds} s.*`);
      } else if (e.type === 'response') {
        const asked = e.calls.length ? `Asked to run: ${e.calls.map((c) => `\`${c}\``).join(', ')}` : '';
        out.push(`**LLM response**\n\n${[e.text && block(e.text, 'text'), asked].filter(Boolean).join('\n\n')}`);
      } else if (e.type === 'approval') {
        out.push(`*User ${e.approved ? 'approved' : 'declined'} attaching the file.*`);
      } else if (e.type === 'tool') {
        out.push(`**Tool call:** \`${e.name}\`\n\n${block(e.args)}`, `**Tool result**${e.failed ? ' (error)' : ''}\n\n${block(e.result)}`);
      } else if (e.type === 'final') {
        out.push(`### Final result\n\n${block(e.text, 'text')}`);
      } else if (e.type === 'error') {
        out.push(`### Run stopped with an error\n\n${block(e.text, 'text')}`);
      }
    }
    return out.join('\n\n');
  }

  const markdown = (runs, system, schemas) => [
    '# LLM logs: Upload Ready',
    `Exported ${when(Date.now())}. ${runs.length} example(s).`,
    '## Which tools the agent used',
    table(runs),
    ...runs.map((run, i) => example(run, i + 1)),
    '## Appendix: also sent with every query',
    `### System prompt\n\n${block(system, 'text')}`,
    `### Tool schemas\n\n<details><summary>${schemas.length} tools</summary>\n\n${block(schemas)}\n\n</details>`,
  ].join('\n\n') + '\n';

  return { start, add, all: () => writing.then(all), remove, markdown, table, tools, queries, when };
})();
