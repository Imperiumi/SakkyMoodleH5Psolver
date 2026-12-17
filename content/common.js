/* Shared helpers. Loaded first in every frame. Every helper is bound to a target window so
   the top-frame solver can drive an H5P iframe (including word-by-word DOM interaction). */
(() => {
  const NS = (window.__H5PSOLVE = window.__H5PSOLVE || {});
  if (NS.makeKit) return;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function makeKit(win) {
    let doc;
    try {
      doc = win.document;
    } catch (e) {
      doc = document;
    }

    const stripTags = (html) => {
      const s = String(html == null ? '' : html);
      if (!/[<&]/.test(s)) return s.replace(/\s+/g, ' ').trim();
      try {
        // Inert parse; avoids assigning untrusted HTML to a live element.
        const parsed = new DOMParser().parseFromString(`<div>${s}</div>`, 'text/html');
        return (parsed.body.textContent || '').replace(/\s+/g, ' ').trim();
      } catch (e) {
        return s.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
      }
    };

    const norm = (s) => stripTags(s).toLowerCase().normalize('NFC').replace(/\s+/g, ' ').trim();

    const wordKey = (s) => norm(s).replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');

    // H5P blank syntax: *answer* | *alt1/alt2* | *answer \+correct feedback \-wrong feedback*
    const parseBlanks = (text) => {
      const src = String(text == null ? '' : text);
      const out = [];
      const re = /\\(\*)|(\*)([^*]+?)\*/g;
      let m;
      while ((m = re.exec(src)) !== null) {
        if (m[1]) continue;
        const body = m[3].split(/\\[+-]/)[0];
        const alts = body
          .split('/')
          .map((s) => s.trim())
          .filter(Boolean);
        if (alts.length) out.push(alts[0]);
      }
      return out;
    };

    const toArray = (list) => {
      const out = [];
      if (!list) return out;
      let n = 0;
      try {
        n = list.length >>> 0;
      } catch (e) {
        n = 0;
      }
      for (let i = 0; i < n; i++) {
        try {
          out.push(list[i]);
        } catch (e) {
          /* skip */
        }
      }
      return out;
    };

    const visible = (el) => {
      if (!el) return false;
      try {
        return el.getClientRects().length > 0;
      } catch (e) {
        return false;
      }
    };

    const centre = (el) => {
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    };

    const makeEvent = (type, init) => {
      const pointer = type.startsWith('pointer');
      let Ctor = null;
      try {
        Ctor = pointer ? win.PointerEvent || win.MouseEvent : win.MouseEvent;
      } catch (e) {
        Ctor = null;
      }
      if (!Ctor) {
        Ctor = pointer
          ? globalThis.PointerEvent || globalThis.MouseEvent
          : globalThis.MouseEvent;
      }
      try {
        return new Ctor(type, init);
      } catch (e) {
        const Fallback = pointer
          ? globalThis.PointerEvent || globalThis.MouseEvent
          : globalThis.MouseEvent;
        return new Fallback(type, init);
      }
    };

    const fireMouse = (target, type, x, y, extra) => {
      const pointer = type.startsWith('pointer');
      const init = Object.assign(
        {
          bubbles: true,
          cancelable: true,
          composed: true,
          view: win,
          clientX: x,
          clientY: y,
          button: 0,
          buttons: type === 'mousedown' || type === 'pointerdown' ? 1 : 0,
        },
        pointer ? { pointerId: 1, isPrimary: true, pointerType: 'mouse' } : {},
        extra || {}
      );
      try {
        target.dispatchEvent(makeEvent(type, init));
      } catch (e) {
        /* element gone or event rejected */
      }
    };

    const clickEl = (el) => {
      if (!el) return false;
      const { x, y } = centre(el);
      try {
        el.focus({ preventScroll: true });
      } catch (e) {
        /* not focusable */
      }
      fireMouse(el, 'pointerover', x, y);
      fireMouse(el, 'pointerdown', x, y);
      fireMouse(el, 'mousedown', x, y);
      fireMouse(el, 'pointerup', x, y);
      fireMouse(el, 'mouseup', x, y);
      fireMouse(el, 'click', x, y);
      return true;
    };

    // Guarded toggle: never double-fire a selectable, since a second click deselects.
    const activate = async (el, isActive = () => false) => {
      if (!el) return false;
      if (isActive()) return true;
      clickEl(el);
      await sleep(80);
      try {
        if (isActive()) return true;
      } catch (e) {
        /* ignore */
      }
      try {
        if (typeof el.click === 'function') {
          el.click();
          await sleep(80);
        }
      } catch (e) {
        /* ignore */
      }
      try {
        return !!isActive();
      } catch (e) {
        return true;
      }
    };

    const simulateDrag = async (from, to) => {
      if (!from || !to) return false;
      const a = centre(from);
      const b = centre(to);
      fireMouse(from, 'pointerover', a.x, a.y);
      fireMouse(from, 'pointerdown', a.x, a.y);
      fireMouse(from, 'mousedown', a.x, a.y);
      await sleep(40);
      const steps = 10;
      for (let i = 1; i <= steps; i++) {
        const x = a.x + ((b.x - a.x) * i) / steps;
        const y = a.y + ((b.y - a.y) * i) / steps;
        fireMouse(doc, 'pointermove', x, y);
        fireMouse(doc, 'mousemove', x, y);
        await sleep(16);
      }
      fireMouse(to, 'pointerover', b.x, b.y);
      fireMouse(to, 'pointermove', b.x, b.y);
      fireMouse(to, 'pointerup', b.x, b.y);
      fireMouse(to, 'mouseup', b.x, b.y);
      await sleep(80);
      return true;
    };

    const fireSimple = (el, type) => {
      try {
        el.dispatchEvent(new win.Event(type, { bubbles: true }));
      } catch (e) {
        el.dispatchEvent(new CustomEvent(type, { bubbles: true }));
      }
    };

    const setInput = (el, value) => {
      if (!el) return false;
      try {
        el.focus({ preventScroll: true });
      } catch (e) {
        /* ignore */
      }
      try {
        el.value = value;
      } catch (e) {
        try {
          el.setAttribute('value', value);
        } catch (e2) {
          return false;
        }
      }
      fireSimple(el, 'input');
      fireSimple(el, 'change');
      try {
        const K = win.KeyboardEvent || globalThis.KeyboardEvent;
        el.dispatchEvent(new K('keyup', { bubbles: true, key: 'Unidentified' }));
      } catch (e) {
        /* ignore */
      }
      try {
        el.blur();
      } catch (e) {
        /* ignore */
      }
      return true;
    };

    const waitFor = async (predicate, timeout = 6000, interval = 120) => {
      const start = Date.now();
      while (Date.now() - start < timeout) {
        let v = false;
        try {
          v = predicate();
        } catch (e) {
          v = false;
        }
        if (v) return v;
        await sleep(interval);
      }
      return null;
    };

    const findButton = (scope, re) => {
      const s = scope || doc;
      const nodes = [
        ...s.querySelectorAll(
          '.h5p-joubelui-button, .h5p-question-buttons button, button, [role="button"]'
        ),
      ];
      return (
        nodes.find((el) => {
          if (el.tagName === 'INPUT' || !visible(el)) return false;
          const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
          return re.test(text);
        }) || null
      );
    };

    return {
      win,
      doc,
      sleep,
      stripTags,
      norm,
      wordKey,
      parseBlanks,
      toArray,
      visible,
      centre,
      makeEvent,
      fireMouse,
      clickEl,
      activate,
      simulateDrag,
      setInput,
      waitFor,
      findButton,
    };
  }

  // Sub-instances created by H5P.QuestionSet via H5P.newRunnable are never
  // pushed into H5P.instances (only top-level content init does that). Wrap
  // newRunnable as soon as H5P exists and keep every instance in a registry
  // on the page window so DragText/DragQuestion sub-questions are visible.
  const registryFor = (win) => {
    let reg = null;
    try {
      reg = win.__h5psolveRegistry;
      if (!Array.isArray(reg)) {
        reg = [];
        win.__h5psolveRegistry = reg;
      }
    } catch (e) {
      return null;
    }
    return reg;
  };

  const installRegistry = (win) => {
    let H5P;
    try {
      H5P = win.H5P;
    } catch (e) {
      return false;
    }
    if (!H5P) return false;
    let done = false;
    try {
      done = !!win.__h5psolveRegistryInstalled;
    } catch (e) {
      return false;
    }
    if (done) return true;
    const orig = H5P.newRunnable;
    if (typeof orig !== 'function') return false;
    try {
      win.__h5psolveRegistryInstalled = true;
    } catch (e) {
      return false;
    }
    const registry = registryFor(win);
    const wrapped = function (library, contentId) {
      const instance = orig.apply(this, arguments);
      try {
        if (instance && (typeof instance === 'object' || typeof instance === 'function')) {
          const lib = library && library.library ? String(library.library) : '';
          const name = lib.split(/\s+/)[0];
          if (instance.libraryInfo === undefined && name) {
            instance.libraryInfo = {
              name: lib,
              version: lib.split(' ')[1] || '',
              majorVersion: (lib.split(' ')[1] || '').split('.')[0] || '',
              minorVersion: (lib.split(' ')[1] || '').split('.')[1] || '',
              machineName: name,
            };
          }
          if (registry && registry.indexOf(instance) === -1) registry.push(instance);
        }
      } catch (e) {
        /* registration is best effort */
      }
      return instance;
    };
    wrapped.__h5psolveWrapped = true;
    try {
      H5P.newRunnable = wrapped;
    } catch (e) {
      return false;
    }
    return true;
  };

  NS.installRegistry = installRegistry;
  NS.registryFor = registryFor;

  // H5P core loads during parsing; poll briefly until it exists.
  if (!installRegistry(window)) {
    let tries = 0;
    const timer = setInterval(() => {
      if (installRegistry(window) || ++tries > 3000) clearInterval(timer);
    }, 10);
  }

  NS.makeKit = makeKit;
  NS.sleep = sleep;
})();
