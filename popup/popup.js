const api = globalThis.browser || globalThis.chrome;

const statusEl = document.getElementById('status');
const autoEl = document.getElementById('auto');

const setStatus = (t) => {
  statusEl.textContent = t;
};

const activeTab = async () => {
  const [tab] = await api.tabs.query({ active: true, currentWindow: true });
  return tab || null;
};

const send = async (command) => {
  const tab = await activeTab();
  if (!tab || !tab.id) {
    setStatus('no active tab');
    return;
  }
  try {
    const res = await api.tabs.sendMessage(tab.id, { type: 'h5p:command', command });
    if (res && res.started) setStatus('working... check the dock');
    else if (res && typeof res.hasContent === 'boolean') setStatus('ready');
    else setStatus('command sent');
  } catch (e) {
    setStatus('open an H5P activity first');
  }
};

document.getElementById('solve').addEventListener('click', () => send('solve'));
document.getElementById('solution').addEventListener('click', () => send('solution'));

autoEl.addEventListener('change', () => {
  api.storage.local.set({ autoSolve: autoEl.checked });
});

api.storage.local.get({ autoSolve: false }).then(({ autoSolve }) => {
  autoEl.checked = !!autoSolve;
});

(async () => {
  const tab = await activeTab();
  if (!tab || !tab.id || !/^https?:\/\//.test(tab.url || '')) {
    setStatus('not an http(s) H5P page');
    return;
  }
  try {
    const res = await api.tabs.sendMessage(tab.id, { type: 'h5p:command', command: 'status' });
    setStatus(res && res.hasContent ? 'H5P content detected' : 'no H5P content in top frame');
  } catch (e) {
    setStatus('reload the page so the dock attaches');
  }
})();
