/* Top-frame dock (isolated world). Talks to the MAIN-world solver over
   postMessage and prints the reports it gets back. */
(() => {
  if (window !== window.top) return;
  if (window.__h5psolvePanelLoaded) return;
  window.__h5psolvePanelLoaded = true;

  const api = globalThis.browser || globalThis.chrome;

  const looksLikeH5PPage = () => {
    if (/\/mod\/h5pactivity\//.test(location.pathname)) return true;
    if (/\/mod\/hvp\//.test(location.pathname)) return true;
    if (/\/h5p\/embed\.php/.test(location.pathname)) return true;
    if (/\/mod\/h5pactivity/.test(location.search)) return true;
    if (document.querySelector('.h5p-content')) return true;
    return [...document.querySelectorAll('iframe')].some((f) =>
      /h5p|embed\.php|mod\/h5pactivity|mod\/hvp/i.test(f.getAttribute('src') || '')
    );
  };

  if (!looksLikeH5PPage()) return;

  const state = { logLines: [], busy: false, autoSolve: false };
  const ui = {};

  const setStatus = (text) => {
    if (ui.status) ui.status.textContent = text;
  };

  const appendLog = (line) => {
    state.logLines.push(`${new Date().toLocaleTimeString()}  ${line}`);
    if (state.logLines.length > 300) state.logLines.shift();
    if (ui.log) ui.log.textContent = state.logLines.join('\n');
    if (ui.log) ui.log.scrollTop = ui.log.scrollHeight;
  };

  // Cross-origin frames only; same-origin frames are already handled by solveTree.
  const broadcastToOpaqueFrames = (command) => {
    for (const iframe of document.querySelectorAll('iframe')) {
      let reachable = false;
      try {
        void iframe.contentWindow.document;
        reachable = true;
      } catch (e) {
        reachable = false;
      }
      if (reachable) continue;
      try {
        iframe.contentWindow.postMessage({ __h5psolve: 'cmd', command }, '*');
      } catch (e) {
        /* frame gone */
      }
    }
  };

  window.addEventListener('message', (ev) => {
    const d = ev.data;
    if (!d || d.__h5psolve !== 'report') return;
    // The top-frame tree report resolves the pending run; child-frame reports
    // (opaque embeds) just append to the log.
    if (d.tree && state.pending) {
      const finish = state.pending;
      state.pending = null;
      finish(d);
      return;
    }
    if (d.tree) return;
    for (const l of d.solution || []) appendLog(`  ${l}`);
    for (const l of d.logs || []) appendLog(`  ${l}`);
    if (d.solution || d.logs) {
      appendLog(`frame ${d.frame || '?'}: ${d.ok ? 'done' : 'incomplete'}`);
    }
  });

  const waitForTreeReport = (timeoutMs) => new Promise((resolve) => {
    let done = false;
    const finish = (report) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (state.pending === finish) state.pending = null;
      resolve(report);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    state.pending = finish;
  });

  const run = async (command) => {
    if (state.busy) return;
    state.busy = true;
    setStatus('working...');
    appendLog(`-- ${command} --`);
    try {
      const reportPromise = waitForTreeReport(25000);
      window.postMessage({ __h5psolve: 'cmd', command }, '*');
      broadcastToOpaqueFrames(command);
      const report = await reportPromise;
      if (!report) {
        appendLog('solver did not answer (reload the page after installing or reloading the add-on)');
        setStatus('no answer from solver');
      } else {
        if (command === 'solution') {
          const sol = report.solution || [];
          if (sol.length) {
            for (const l of sol) appendLog(l);
          } else {
            appendLog('(no solution text available)');
          }
          for (const l of report.logs || []) appendLog(l);
          setStatus(report.ok ? 'solution shown' : 'solution unavailable');
        } else {
          for (const l of report.logs || []) appendLog(l);
          setStatus(report.ok ? 'done' : 'finished, see log');
        }
      }
    } catch (e) {
      appendLog(`panel error: ${(e && e.message) || e}`);
      setStatus('error');
    }
    state.busy = false;
  };

  const build = () => {
    if (document.getElementById('h5psolve-dock')) return;

    const dock = document.createElement('div');
    dock.id = 'h5psolve-dock';
    dock.className = 'h5psolve-dock';

    const head = document.createElement('div');
    head.className = 'h5psolve-head';

    const title = document.createElement('span');
    title.className = 'h5psolve-title';
    title.textContent = 'H5P autosolver';

    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'h5psolve-icon-btn';
    toggle.textContent = '-';
    toggle.title = 'Collapse';
    toggle.addEventListener('click', () => {
      dock.classList.toggle('collapsed');
      toggle.textContent = dock.classList.contains('collapsed') ? '+' : '-';
    });

    head.append(title, toggle);

    const body = document.createElement('div');
    body.className = 'h5psolve-body';

    const status = document.createElement('div');
    status.className = 'h5psolve-status';
    status.textContent = 'idle';

    const row = document.createElement('div');
    row.className = 'h5psolve-row';

    const mkBtn = (label, cls, onClick) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `h5psolve-btn ${cls || ''}`;
      b.textContent = label;
      b.addEventListener('click', onClick);
      return b;
    };

    const solveBtn = mkBtn('Solve', 'primary', () => run('solve'));
    const solBtn = mkBtn('Show solution', '', () => run('solution'));
    const clearBtn = mkBtn('Clear log', '', () => {
      state.logLines = [];
      if (ui.log) ui.log.textContent = '';
    });

    row.append(solveBtn, solBtn, clearBtn);

    const autoWrap = document.createElement('label');
    autoWrap.className = 'h5psolve-auto';
    const autoCb = document.createElement('input');
    autoCb.type = 'checkbox';
    autoCb.addEventListener('change', () => {
      state.autoSolve = autoCb.checked;
      api.storage.local.set({ autoSolve: state.autoSolve });
    });
    autoWrap.append(autoCb, document.createTextNode(' auto-solve on load'));

    const log = document.createElement('pre');
    log.className = 'h5psolve-log';
    log.textContent = '';

    body.append(status, row, autoWrap, log);
    dock.append(head, body);
    document.documentElement.appendChild(dock);

    ui.dock = dock;
    ui.status = status;
    ui.log = log;
    ui.autoCb = autoCb;

    api.storage.local.get({ autoSolve: false }).then(({ autoSolve }) => {
      state.autoSolve = !!autoSolve;
      autoCb.checked = state.autoSolve;
      if (state.autoSolve) setTimeout(() => run('solve'), 1500);
    });

    api.runtime.onMessage.addListener((msg) => {
      if (!msg || msg.type !== 'h5p:command') return;
      if (msg.command === 'status') {
        return Promise.resolve({ hasContent: looksLikeH5PPage(), busy: state.busy });
      }
      run(msg.command || 'solve');
      return Promise.resolve({ started: true });
    });
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', build, { once: true });
  } else {
    build();
  }

  window.addEventListener('keydown', (ev) => {
    if (ev.altKey && ev.shiftKey && (ev.key === 'S' || ev.key === 's')) {
      ev.preventDefault();
      run('solve');
    }
  });
})();
