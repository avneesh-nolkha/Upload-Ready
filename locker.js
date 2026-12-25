// Feature 4: documents kept in Chrome's local storage on this device, so you add them once.
const locker = (() => {
  const load = async () => (await chrome.storage.local.get('documents')).documents || [];
  const save = (documents) => chrome.storage.local.set({ documents });
  const read = (blob) => new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.readAsDataURL(blob);
  });

  return {
    async all() {
      return Promise.all((await load()).map(async (d) => ({
        lockerId: d.id, tag: d.tag, blob: await (await fetch(d.dataUrl)).blob(),
      })));
    },
    async add(tag, blob) {
      const id = crypto.randomUUID();
      await save([...(await load()), { id, tag, dataUrl: await read(blob) }]);
      return id;
    },
    async retag(id, tag) {
      await save((await load()).map((d) => (d.id === id ? { ...d, tag } : d)));
    },
    async remove(id) {
      await save((await load()).filter((d) => d.id !== id));
    },
    erase: () => chrome.storage.local.remove('documents'),
  };
})();
