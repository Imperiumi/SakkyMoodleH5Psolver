/* H5P content solvers.

   Runs in every frame. The top-frame dock walks same-origin child frames itself (Moodle nests
   the content inside an about:blank iframe written with document.write, where a content script
   is not reliably injected). It reads H5PIntegration from the frame that owns the rendered
   .h5p-content and drives either the live H5P instance (DragText) or the rendered DOM. */
(() => {
  const NS = (window.__H5PSOLVE = window.__H5PSOLVE || {});
  if (!NS || !NS.makeKit || NS.solverV2) return;
  NS.solverV2 = true;

  const sleep = NS.sleep;

  // Cross-compartment NodeLists are array-like, not guaranteed iterable.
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

  /* ------------------------------------------------------------------ */
  /* Discovery inside one window                                         */
  /* ------------------------------------------------------------------ */

  const listContents = (win) => {
    let integ;
    try {
      integ = win.H5PIntegration;
    } catch (e) {
      return [];
    }
    if (!integ) return [];
    let contents;
    try {
      contents = integ.contents;
    } catch (e) {
      return [];
    }
    if (!contents) return [];

    let keys = [];
    try {
      keys = Object.keys(contents);
    } catch (e) {
      keys = [];
    }
    const out = [];
    for (const key of keys) {
      let c;
      try {
        c = contents[key];
      } catch (e) {
        continue;
      }
      if (!c) continue;
      let params = null;
      try {
        // Moodle core_h5p puts the filtered content parameters in jsonContent;
        // other H5P integrations use json. Unwrap the {library, params} envelope.
        const raw = c.jsonContent !== undefined ? c.jsonContent : c.json;
        if (raw) params = typeof raw === 'string' ? JSON.parse(raw) : raw;
        if (params && params.params && (params.library || params.mainLibrary)) {
          params = params.params;
        }
      } catch (e) {
        params = null;
      }
      let lib = '';
      try {
        lib = String(c.library || '').trim();
      } catch (e) {
        lib = '';
      }
      const parts = lib.split(/\s+/);
      out.push({
        key,
        id: String(key).replace(/^cid-/, ''),
        machineName: parts[0] || '',
        version: parts[1] || '',
        params,
        title: String(c.title || ''),
      });
    }
    return out;
  };

  const listInstances = (win, machine) => {
    const out = [];
    const seen = [];
    const consider = (inst, index) => {
      if (!inst) return;
      if (seen.indexOf(inst) !== -1) return;
      let name = '';
      try {
        const info = inst.libraryInfo;
        if (info) name = String(info.machineName || '');
      } catch (e) {
        name = '';
      }
      if (machine && name !== machine) return;
      seen.push(inst);
      out.push({ index, inst, machineName: name });
    };

    // Top-level H5P.init instances.
    let insts = null;
    try {
      insts = win.H5P && win.H5P.instances;
    } catch (e) {
      insts = null;
    }
    if (insts) {
      let n = 0;
      try {
        n = insts.length >>> 0;
      } catch (e) {
        n = 0;
      }
      for (let i = 0; i < n; i++) {
        let inst;
        try {
          inst = insts[i];
        } catch (e) {
          continue;
        }
        consider(inst, i);
      }
    }

    // Sub-instances (QuestionSet children) captured by the newRunnable hook.
    let reg = null;
    try {
      reg = win.__h5psolveRegistry;
    } catch (e) {
      reg = null;
    }
    if (reg && typeof reg.length === 'number') {
      const n = reg.length >>> 0;
      for (let i = 0; i < n; i++) {
        let inst;
        try {
          inst = reg[i];
        } catch (e) {
          continue;
        }
        consider(inst, i);
      }
    }
    return out;
  };

  const machineFor = (win, content, insts) => {
    if (content.machineName) return content.machineName;
    const wanted = Number(content.id);
    if (Number.isFinite(wanted)) {
      for (const it of insts) {
        let cid;
        try {
          cid = Number(it.inst.contentId);
        } catch (e) {
          cid = NaN;
        }
        if (cid === wanted && it.machineName) return it.machineName;
      }
    }
    if (insts.length === 1 && insts[0].machineName) return insts[0].machineName;
    return '';
  };

  const pickRoot = (doc, content) => {
    try {
      const byId = doc.querySelector(`.h5p-content[data-content-id="${content.id}"]`);
      if (byId) return byId;
      const any = doc.querySelector('.h5p-content');
      if (any) return any;
      return doc.body || doc.documentElement;
    } catch (e) {
      return doc.body || doc.documentElement;
    }
  };

  const clickCheck = async (ctx) => {
    const { kit, log, root, doc } = ctx;
    const scope = root && root.querySelector ? root : doc;
    const btn =
      kit.findButton(scope, /^(check|tarkista|vastaa|submit|answer)\b/i) ||
      kit.findButton(scope, /check|tarkista/i) ||
      kit.findButton(doc, /^(check|tarkista|vastaa)\b/i);
    if (!btn) {
      log('check button not found');
      return false;
    }
    kit.clickEl(btn);
    await sleep(700);
    try {
      const feedback = doc.querySelector(
        '.h5p-question-feedback-container, .h5p-question-feedback, .h5p-incorrect, .h5p-correct'
      );
      if (feedback) log(`feedback: ${kit.stripTags(feedback.textContent).slice(0, 200)}`);
    } catch (e) {
      /* ignore */
    }
    return true;
  };

  const clickNext = async (ctx) => {
    const { kit, root, doc } = ctx;
    const scope = root && root.querySelector ? root : doc;
    const btn =
      kit.findButton(scope, /^(next|seuraava|continue|jatka)\b/i) ||
      scope.querySelector('.h5p-question-next') ||
      doc.querySelector('.h5p-question-next');
    if (!btn) return false;
    kit.clickEl(btn);
    await sleep(650);
    return true;
  };

  const SOLVERS = {};

  /* ------------------------------------------------------------------ */
  /* H5P.MultiChoice                                                     */
  /* ------------------------------------------------------------------ */

  SOLVERS['H5P.MultiChoice'] = async (ctx) => {
    const { params, root, kit, log } = ctx;
    const answers = Array.isArray(params.answers) ? params.answers : [];
    const nodes = toArray(root.querySelectorAll('.h5p-multichoice .h5p-answer')).filter(kit.visible);
    if (!nodes.length) {
      log('MultiChoice: no answer nodes');
      return false;
    }
    if (!answers.length) {
      log('MultiChoice: params carry no answers');
      return false;
    }

    // Match by visible alternative text first: randomAnswers shuffles the DOM
    // order relative to params.answers. Fall back to index for image-only options.
    const textOfNode = (node) => {
      const inner = node.querySelector('.h5p-alternative-inner');
      return kit.norm((inner || node).textContent);
    };
    const pairs = nodes.map((node) => {
      const t = textOfNode(node);
      return { node, answer: answers.find((a) => a && kit.norm(a.text) === t) || null };
    });
    if (nodes.length === answers.length) {
      pairs.forEach((pair, i) => {
        if (!pair.answer) pair.answer = answers[i];
      });
    }

    const correct = pairs.filter((p) => p.answer && p.answer.correct);
    if (!correct.length) {
      log('MultiChoice: no correct flag exposed');
      return false;
    }

    const multi =
      correct.length > 1 || /multi/i.test(String((params.behaviour && params.behaviour.type) || ''));
    const targets = multi ? correct : [correct[0]];

    for (const t of targets) {
      await kit.activate(
        t.node,
        () =>
          t.node.getAttribute('aria-checked') === 'true' ||
          t.node.classList.contains('h5p-selected')
      );
    }
    await sleep(120);
    log(`MultiChoice: selected ${targets.length}`);
    return clickCheck(ctx);
  };

  /* ------------------------------------------------------------------ */
  /* H5P.TrueFalse                                                       */
  /* ------------------------------------------------------------------ */

  SOLVERS['H5P.TrueFalse'] = async (ctx) => {
    const { params, root, kit, log } = ctx;
    const raw = params.correct;
    if (raw !== true && raw !== false && raw !== 'true' && raw !== 'false') {
      log('TrueFalse: params.correct missing');
      return false;
    }
    const truthy = raw === true || raw === 'true';
    // AnswerGroup always renders the True button first, the False button second;
    // both share .h5p-true-false-answer with no true/false class.
    const nodes = toArray(root.querySelectorAll('.h5p-true-false-answer')).filter(kit.visible);
    if (nodes.length < 2) {
      log('TrueFalse: answer nodes missing');
      return false;
    }
    const node = nodes[truthy ? 0 : 1];
    await kit.activate(
      node,
      () => node.getAttribute('aria-checked') === 'true' || node.classList.contains('h5p-selected')
    );
    await sleep(120);
    log(`TrueFalse: selected ${truthy ? 'true' : 'false'}`);
    return clickCheck(ctx);
  };

  /* ------------------------------------------------------------------ */
  /* H5P.Blanks                                                          */
  /* ------------------------------------------------------------------ */

  SOLVERS['H5P.Blanks'] = async (ctx) => {
    const { params, root, kit, log } = ctx;
    const questions = Array.isArray(params.questions)
      ? params.questions
      : params.text
        ? [params.text]
        : [];
    const answers = [];
    for (const q of questions) answers.push(...kit.parseBlanks(q));
    const inputs = toArray(root.querySelectorAll('input.h5p-text-input')).filter(kit.visible);
    if (!answers.length) {
      log('Blanks: no *answer* markers in params');
      return false;
    }
    if (!inputs.length) {
      log('Blanks: no input fields');
      return false;
    }
    const n = Math.min(inputs.length, answers.length);
    for (let i = 0; i < n; i++) kit.setInput(inputs[i], answers[i]);
    await sleep(120);
    log(`Blanks: filled ${n}/${inputs.length}`);
    return clickCheck(ctx);
  };

  /* ------------------------------------------------------------------ */
  /* H5P.DragText — driven through the live instance                     */
  /* ------------------------------------------------------------------ */

  SOLVERS['H5P.DragText'] = async (ctx) => {
    const { win, kit, log } = ctx;
    const insts = listInstances(win, 'H5P.DragText');
    if (!insts.length) {
      log('DragText: no H5P.DragText instance (content still loading?)');
      return false;
    }

    let placed = 0;
    let total = 0;

    // Inside a QuestionSet all sub-instances exist at once; only the current
    // one is on screen. Restrict to instances whose task DOM is visible.
    const shown = insts.filter((it) => {
      try {
        const el = it.inst.$taskContainer && it.inst.$taskContainer[0];
        return el ? kit.visible(el) : true;
      } catch (e) {
        return true;
      }
    });
    const active = shown.length ? shown : insts;

    for (const it of active) {
      const inst = it.inst;
      let dzs;
      let dgs;
      try {
        dzs = inst.droppables;
        dgs = inst.draggables;
      } catch (e) {
        log(`DragText: cannot read instance lists (${e && e.message})`);
        continue;
      }
      if (!dzs || !dgs) continue;
      const nDz = dzs.length >>> 0;
      const nDg = dgs.length >>> 0;
      total += nDz;
      const used = new Array(nDg).fill(false);

      for (let i = 0; i < nDz; i++) {
        let dz;
        try {
          dz = dzs[i];
        } catch (e) {
          continue;
        }
        if (!dz) continue;
        let want = '';
        try {
          want = kit.norm(dz.text);
        } catch (e) {
          want = '';
        }
        // Already holds the right piece?
        try {
          if (dz.containedDraggable && kit.norm(dz.containedDraggable.text) === want) {
            placed++;
            continue;
          }
        } catch (e) {
          /* ignore */
        }

        let pick = -1;
        for (let j = 0; j < nDg; j++) {
          if (used[j]) continue;
          let d;
          try {
            d = dgs[j];
          } catch (e) {
            continue;
          }
          if (!d) continue;
          let have = '';
          try {
            have = kit.norm(d.text);
          } catch (e) {
            have = '';
          }
          if (have === want) {
            pick = j;
            break;
          }
        }
        if (pick < 0) {
          log(`DragText: no draggable for "${want}"`);
          continue;
        }
        used[pick] = true;
        try {
          if (typeof inst.drop !== 'function') {
            log('DragText: instance.drop missing');
            break;
          }
          inst.drop(dgs[pick], dz);
          placed++;
          await sleep(70);
        } catch (e) {
          log(`DragText: drop failed (${(e && e.message) || e})`);
        }
      }
    }

    log(`DragText: placed ${placed}/${total}`);
    const checked = await clickCheck(ctx);
    if (!checked) log('DragText: check button not found; placed pieces still need Tarkista');
    return placed > 0;
  };

  /* ------------------------------------------------------------------ */
  /* H5P.DragQuestion                                                    */
  /* ------------------------------------------------------------------ */

  SOLVERS['H5P.DragQuestion'] = async (ctx) => {
    const { win, log } = ctx;
    const insts = listInstances(win, 'H5P.DragQuestion');
    if (!insts.length) {
      log('DragQuestion: no H5P.DragQuestion instance (content still loading?)');
      return false;
    }

    // The instance keeps correctDZs[elementIndex] = [dropZoneIndex, ...] and
    // draggables[elementIndex] = Draggable with addToDropZone(index, element, zone).
    let placed = 0;
    let total = 0;

    for (const it of insts) {
      const inst = it.inst;
      let dgs;
      let cdz;
      try {
        dgs = inst.draggables;
        cdz = inst.correctDZs;
      } catch (e) {
        log(`DragQuestion: cannot read instance maps (${(e && e.message) || e})`);
        continue;
      }
      if (!dgs || !cdz) continue;

      for (let i = 0; i < cdz.length; i++) {
        const zones = cdz[i];
        if (!zones || !zones.length) continue;
        const draggable = dgs[i];
        if (!draggable || !Array.isArray(draggable.elements)) continue;
        total += zones.length;

        for (const zone of zones) {
          let pick = -1;
          for (let k = 0; k < draggable.elements.length; k++) {
            const cand = draggable.elements[k];
            if (cand && cand.dropZone === undefined && cand.$ && cand.$[0]) {
              pick = k;
              break;
            }
          }
          if (pick < 0) {
            log(`DragQuestion: no free copy of element ${i}`);
            continue;
          }
          const element = draggable.elements[pick];
          // A multiple-use draggable leaves a fresh copy behind when dragged.
          if (draggable.multiple) {
            try {
              if (typeof element.clone === 'function') element.clone();
            } catch (e) {
              /* copy optional */
            }
          }
          try {
            draggable.addToDropZone(pick, element, zone);
            placed++;
            await sleep(70);
          } catch (e) {
            log(`DragQuestion: place failed (${(e && e.message) || e})`);
          }
        }
      }
    }

    log(`DragQuestion: placed ${placed}/${total}`);
    return placed > 0 ? clickCheck(ctx) : false;
  };

  /* ------------------------------------------------------------------ */
  /* H5P.MarkTheWords                                                    */
  /* ------------------------------------------------------------------ */

  SOLVERS['H5P.MarkTheWords'] = async (ctx) => {
    const { params, root, kit, log } = ctx;
    const text = String(params.textField || params.text || '');
    const wanted = new Set(kit.parseBlanks(text).map(kit.wordKey).filter(Boolean));
    if (!wanted.size) {
      log('MarkTheWords: no *marked* words in params');
      return false;
    }
    // H5P.MarkTheWords renders each selectable word as span.h5p-word-selectable
    // inside the .h5p-word container; selection state is aria-selected.
    let spans = toArray(root.querySelectorAll('span.h5p-word-selectable'));
    if (!spans.length) {
      spans = toArray(root.querySelectorAll('.h5p-word span')).filter(
        (s) => !s.children.length && s.textContent.trim()
      );
    }
    let marked = 0;
    for (const span of spans) {
      if (!wanted.has(kit.wordKey(span.textContent))) continue;
      if (span.getAttribute('aria-selected') === 'true' || span.classList.contains('h5p-selected')) {
        marked++;
        continue;
      }
      kit.clickEl(span);
      marked++;
      await sleep(40);
    }
    log(`MarkTheWords: marked ${marked}/${spans.length}`);
    return clickCheck(ctx);
  };

  /* ------------------------------------------------------------------ */
  /* H5P.Summary                                                         */
  /* ------------------------------------------------------------------ */

  SOLVERS['H5P.Summary'] = async (ctx) => {
    const { params, root, kit, log } = ctx;
    const summaries = Array.isArray(params.summaries) ? params.summaries : [];
    if (!summaries.length) {
      log('Summary: no summaries in params');
      return false;
    }
    // One panel per statement set, rendered as ul.h5p-panel with li options.
    // The correct claim is always summary[0]; clicking it advances the panel.
    let done = 0;
    for (let i = 0; i < summaries.length; i++) {
      const s = summaries[i] || {};
      const options = Array.isArray(s.summary) ? s.summary : [];
      const target = options[0];
      if (target === undefined || target === null) {
        log(`Summary: statement ${i + 1} has no options`);
        break;
      }
      const wanted = kit.norm(String(target));
      let match = null;
      for (let attempt = 0; attempt < 40 && !match; attempt++) {
        const panels = toArray(root.querySelectorAll('ul.h5p-panel, .h5p-panel')).filter(kit.visible);
        const panel = panels[0] || root;
        const items = toArray(panel.querySelectorAll('li'));
        match =
          items.find((n) => kit.visible(n) && kit.norm(n.textContent) === wanted) ||
          items.find((n) => kit.visible(n) && kit.norm(n.textContent).includes(wanted)) ||
          null;
        if (!match) await sleep(100);
      }
      if (!match) {
        log(`Summary: no option matching statement ${i + 1}`);
        break;
      }
      kit.clickEl(match);
      done++;
      await sleep(700);
    }
    log(`Summary: answered ${done}/${summaries.length}`);
    return done === summaries.length;
  };

  /* ------------------------------------------------------------------ */
  /* H5P.SingleChoiceSet                                                 */
  /* ------------------------------------------------------------------ */

  SOLVERS['H5P.SingleChoiceSet'] = async (ctx) => {
    const { params, root, kit, log } = ctx;
    const choices = Array.isArray(params.choices) ? params.choices : [];
    if (!choices.length) {
      log('SingleChoiceSet: no choices in params');
      return false;
    }
    let done = 0;
    for (let i = 0; i < choices.length; i++) {
      const answers = Array.isArray(choices[i].answers) ? choices[i].answers : [];
      const right = answers.find((a) => a && a.correct);
      if (!right) {
        log(`SingleChoiceSet: question ${i + 1} has no correct flag`);
        break;
      }
      const wanted = kit.norm(right.text);
      const alt = await kit.waitFor(
        () =>
          toArray(root.querySelectorAll('.h5p-sc-alternative')).find(
            (n) => kit.visible(n) && kit.norm(n.textContent) === wanted
          ),
        4000,
        100
      );
      if (!alt) {
        log(`SingleChoiceSet: alternative "${wanted}" not visible at step ${i + 1}`);
        break;
      }
      kit.clickEl(alt);
      done++;
      await sleep(600);
      // autoContinue is usually on; when the author turned it off a Next
      // button appears and the next question never renders without it.
      const nextBtn = kit.findButton(root, /^(next|seuraava)\b/i);
      if (nextBtn) {
        kit.clickEl(nextBtn);
        await sleep(600);
      }
    }
    log(`SingleChoiceSet: answered ${done}/${choices.length}`);
    return done > 0;
  };

  /* ------------------------------------------------------------------ */
  /* H5P.Flashcards                                                      */
  /* ------------------------------------------------------------------ */

  // Flashcards answers use "/" for alternatives and "\/" for a literal slash.
  const splitFlashcardAnswers = (value, kit) => {
    const src = kit.stripTags(value == null ? '' : value);
    const out = [];
    let cur = '';
    for (let i = 0; i < src.length; i++) {
      const ch = src[i];
      if (ch === '\\' && src[i + 1] === '/') {
        cur += '/';
        i += 1;
      } else if (ch === '/') {
        out.push(cur);
        cur = '';
      } else {
        cur += ch;
      }
    }
    out.push(cur);
    return out.map((s) => s.trim()).filter(Boolean);
  };

  const flashcardCards = (inst, doc) => {
    let cards = [];
    try {
      cards = toArray(inst.options && inst.options.cards);
    } catch (e) {
      cards = [];
    }
    let nodes = [];
    try {
      if (inst.$inner && typeof inst.$inner.children === 'function') {
        nodes = toArray(inst.$inner.children('.h5p-card'));
      }
    } catch (e) {
      nodes = [];
    }
    if (!nodes.length) nodes = toArray(doc.querySelectorAll('.h5p-card'));
    return { cards, nodes };
  };

  SOLVERS['H5P.Flashcards'] = async (ctx) => {
    const { win, doc, kit, log } = ctx;
    const insts = listInstances(win, 'H5P.Flashcards');
    if (!insts.length) {
      log('Flashcards: no H5P.Flashcards instance (content still loading?)');
      return false;
    }

    let solved = 0;
    let total = 0;
    for (const it of insts) {
      const inst = it.inst;
      const { cards, nodes } = flashcardCards(inst, doc);
      if (!cards.length || !nodes.length) {
        log('Flashcards: cards not rendered yet');
        continue;
      }
      for (let i = 0; i < cards.length && i < nodes.length; i++) {
        const input = nodes[i].querySelector('.h5p-textinput');
        const check = nodes[i].querySelector('.h5p-theme-check');
        if (!input || !check) continue;
        if (input.disabled) continue;
        const answer = splitFlashcardAnswers(cards[i] && cards[i].answer, kit)[0];
        if (!answer) continue;
        total += 1;
        kit.setInput(input, answer);
        kit.clickEl(check);
        solved += 1;
        await sleep(80);
        // The card handler schedules an auto-advance; next() clears that timer.
        if (i < cards.length - 1) {
          try {
            if (typeof inst.next === 'function') inst.next();
          } catch (e) {
            /* navigation is cosmetic; the answers are already submitted */
          }
        }
      }
    }
    log(`Flashcards: answered ${solved}/${total} cards`);
    if (!solved) return false;
    await sleep(300);
    return true;
  };

  /* ------------------------------------------------------------------ */
  /* H5P.Crossword                                                       */
  /* ------------------------------------------------------------------ */

  SOLVERS['H5P.Crossword'] = async (ctx) => {
    const { win, log } = ctx;
    const insts = listInstances(win, 'H5P.Crossword');
    if (!insts.length) {
      log('Crossword: no H5P.Crossword instance (content still loading?)');
      return false;
    }
    let filled = 0;
    let total = 0;
    for (const it of insts) {
      const inst = it.inst;
      let table = null;
      try {
        table = inst.content && inst.content.table;
      } catch (e) {
        table = null;
      }
      if (!table || !table.cells) {
        log('Crossword: grid table missing on instance');
        continue;
      }
      const rows = toArray(table.cells);
      for (const row of rows) {
        for (const cell of toArray(row)) {
          if (!cell || typeof cell.getSolution !== 'function') continue;
          const solution = cell.getSolution();
          if (!solution) continue;
          total++;
          try {
            cell.setAnswer(solution);
            filled++;
          } catch (e) {
            log(`Crossword: cell setAnswer failed (${(e && e.message) || e})`);
          }
        }
      }
    }
    log(`Crossword: filled ${filled}/${total} cells`);
    if (!filled) return false;
    await sleep(150);
    return clickCheck(ctx);
  };

  /* ------------------------------------------------------------------ */
  /* Nested sub-instances (Column / RowColumn / InteractiveBook)         */
  /* ------------------------------------------------------------------ */

  const childInstances = (inst) => {
    const out = [];
    if (!inst) return out;
    // H5P.InteractiveBook: chapters[i].instance
    try {
      if (Array.isArray(inst.chapters)) {
        for (const ch of inst.chapters) {
          if (ch && ch.instance) out.push(ch.instance);
        }
      }
    } catch (e) {
      /* ignore */
    }
    // H5P.Column / H5P.RowColumn: getInstances()
    try {
      if (typeof inst.getInstances === 'function') {
        for (const sub of toArray(inst.getInstances())) {
          if (sub) out.push(sub);
        }
      }
    } catch (e) {
      /* ignore */
    }
    return out;
  };

  const collectDescendants = (root, maxDepth = 8) => {
    const found = [];
    const seen = [];
    const visit = (inst, depth) => {
      if (!inst || depth > maxDepth) return;
      if (seen.indexOf(inst) !== -1) return;
      seen.push(inst);
      for (const child of childInstances(inst)) {
        found.push(child);
        visit(child, depth + 1);
      }
    };
    visit(root, 0);
    return found;
  };

  const machineOf = (inst) => {
    try {
      return String((inst.libraryInfo && inst.libraryInfo.machineName) || '');
    } catch (e) {
      return '';
    }
  };

  const solveSubInstances = async (ctx, instances, label) => {
    const { kit, doc, log } = ctx;
    const CONTAINERS = { 'H5P.Column': true, 'H5P.RowColumn': true, 'H5P.InteractiveBook': true };
    const leaves = [];
    const seen = [];
    const addLeaf = (inst) => {
      if (!inst || seen.indexOf(inst) !== -1) return;
      if (CONTAINERS[machineOf(inst)]) return;
      seen.push(inst);
      leaves.push(inst);
    };
    for (const inst of instances) {
      if (!inst) continue;
      if (CONTAINERS[machineOf(inst)]) {
        for (const sub of collectDescendants(inst)) addLeaf(sub);
      } else {
        addLeaf(inst);
      }
    }

    let solved = 0;
    let attempted = 0;
    for (const inst of leaves) {
      const machine = machineOf(inst);
      const solver = SOLVERS[machine];
      if (!solver) {
        if (machine) log(`${label}: no solver for ${machine} (skipped)`);
        continue;
      }
      if (machine === 'H5P.Blanks') {
        // Inactive book pages stay in the DOM hidden; only solve the visible one.
        const visibleInputs = toArray(doc.querySelectorAll('input.h5p-text-input')).filter(kit.visible);
        if (!visibleInputs.length) continue;
      }

      // Blanks inside a book: fill only the currently visible, empty inputs.
      // Instance objects in a Column do not expose their root element, so the
      // document scope is used and already-filled inputs are left alone.
      const subCtx = { ...ctx, root: doc, params: inst.params || inst.options || {}, library: machine };
      attempted++;
      try {
        const ok = await solver(subCtx);
        if (ok) solved++;
      } catch (e) {
        log(`${label}: ${machine} error ${(e && e.message) || e}`);
      }
      await sleep(120);
    }
    log(`${label}: solved ${solved}/${attempted} sub-instances`);
    return solved > 0;
  };

  SOLVERS['H5P.Column'] = async (ctx) => {
    const { win } = ctx;
    const insts = listInstances(win, 'H5P.Column');
    return solveSubInstances(ctx, insts, 'Column');
  };

  SOLVERS['H5P.RowColumn'] = SOLVERS['H5P.Column'];

  SOLVERS['H5P.InteractiveBook'] = async (ctx) => {
    const { win } = ctx;
    const insts = listInstances(win, 'H5P.InteractiveBook');
    if (!insts.length) {
      // Book instances may not be in H5P.instances if created as subcontent.
      return solveSubInstances(ctx, ctx.instances || [], 'InteractiveBook');
    }
    return solveSubInstances(ctx, insts.map((it) => it.inst), 'InteractiveBook');
  };

  /* ------------------------------------------------------------------ */
  /* H5P.QuestionSet (compound)                                          */
  /* ------------------------------------------------------------------ */

  SOLVERS['H5P.QuestionSet'] = async (ctx) => {
    const { params, root, log } = ctx;
    const questions = Array.isArray(params.questions) ? params.questions : [];
    if (!questions.length) {
      log('QuestionSet: no sub-questions in params');
      return false;
    }
    let solved = 0;
    for (let i = 0; i < questions.length; i++) {
      const q = questions[i] || {};
      const lib = String(q.library || '').split(/\s+/)[0];
      const solver = SOLVERS[lib];
      if (!solver) {
        log(`QuestionSet ${i + 1}/${questions.length}: no solver for ${lib || 'unknown'}`);
        break;
      }
      const sub = { ...ctx, params: q.params || {}, library: lib, root };
      let ok = false;
      try {
        ok = await solver(sub);
      } catch (e) {
        log(`QuestionSet ${i + 1}: error ${(e && e.message) || e}`);
        break;
      }
      if (!ok) {
        log(`QuestionSet ${i + 1}: incomplete, stopping before next question`);
        break;
      }
      solved++;
      await sleep(300);
      if (i < questions.length - 1) {
        const advanced = await clickNext(ctx);
        if (!advanced) {
          log(`QuestionSet: could not advance past question ${i + 1}`);
          break;
        }
        await sleep(450);
      }
    }
    log(`QuestionSet: solved ${solved}/${questions.length}`);
    return solved > 0;
  };

  /* ------------------------------------------------------------------ */
  /* Solution reveal                                                     */
  /* ------------------------------------------------------------------ */

  const runSolutionInWindow = async (win, log) => {
    let doc;
    try {
      doc = win.document;
    } catch (e) {
      return false;
    }
    const kit = NS.makeKit(win);
    const contents = listContents(win);
    if (!contents.length) return false;
    const buttons = toArray(
      doc.querySelectorAll(
        '.h5p-question-show-solution, .h5p-joubelui-button, button, [role="button"]'
      )
    ).filter(
      (el) =>
        kit.visible(el) &&
        /show solution|näytä ratkaisu|solution|ratkaisu/i.test((el.textContent || '').trim())
    );
    if (!buttons.length) {
      log('no "show solution" button visible');
      return false;
    }
    for (const b of buttons) {
      kit.clickEl(b);
      await sleep(500);
    }
    const blocks = toArray(
      doc.querySelectorAll(
        '.h5p-question-solution, .h5p-question-solution-container, .h5p-question-feedback-container'
      )
    );
    const seen = new Set();
    for (const b of blocks) {
      const t = kit.stripTags(b.textContent);
      if (t && !seen.has(t)) {
        seen.add(t);
        log(`solution: ${t.slice(0, 400)}`);
      }
    }
    if (!seen.size) log('solution button clicked, no solution text exposed');
    return true;
  };

  /* ------------------------------------------------------------------ */
  /* One window                                                          */
  /* ------------------------------------------------------------------ */

  const solveOneWindow = async (win, command, log) => {
    let doc;
    try {
      doc = win.document;
    } catch (e) {
      return false;
    }
    if (!doc) return false;

    const contents = listContents(win);
    if (!contents.length) return false;

    // The embed.php wrapper also carries H5PIntegration but no rendered content.
    let rendered;
    try {
      rendered = doc.querySelector('.h5p-content') !== null;
    } catch (e) {
      rendered = false;
    }
    if (!rendered) return false;

    if (command === 'solution') {
      log('hosting frame found');
      return runSolutionInWindow(win, log);
    }

    // Instances are constructed asynchronously after the document is written.
    let insts = listInstances(win);
    if (!insts.length) {
      await waitForInstances(win, 8000, 150);
      insts = listInstances(win);
    }
    if (!insts.length) {
      log('H5P content is present but no instance initialised after 8s');
    }

    const kit = NS.makeKit(win);
    let any = false;
    for (const content of contents) {
      const machine = machineFor(win, content, insts);
      const lib = `${machine || '(unknown)'} ${content.version || ''}`.trim();
      log(`content ${content.id}: ${lib}${content.title ? ` "${content.title}"` : ''}`);
      const solver = SOLVERS[machine];
      if (!solver) {
        log(`no solver for ${machine || 'unknown'} — try "Show solution"`);
        continue;
      }
      if (!content.params) {
        log('params missing from H5PIntegration');
        continue;
      }
      const ctx = {
        win,
        doc,
        params: content.params,
        root: pickRoot(doc, content),
        kit,
        log,
        machine,
      };
      let ok = false;
      try {
        ok = await solver(ctx);
      } catch (e) {
        log(`error: ${(e && e.message) || e}`);
      }
      log(ok ? 'done' : 'incomplete');
      any = any || !!ok;
      await sleep(200);
    }
    return any;
  };

  /* ------------------------------------------------------------------ */
  /* Frame walk + public API                                             */
  /* ------------------------------------------------------------------ */

  /* ------------------------------------------------------------------ */
  /* Solution overlay: draws arrows/badges on the page, read-only         */
  /* ------------------------------------------------------------------ */

  const SVGNS = 'http://www.w3.org/2000/svg';
  const OVERLAY_ID = 'h5psolve-overlay';
  const OVERLAY_COLORS = [
    '#e11d48', '#2563eb', '#16a34a', '#d97706', '#9333ea',
    '#0891b2', '#db2777', '#65a30d', '#ea580c', '#4f46e5',
    '#0d9488', '#b91c1c',
  ];

  const asEl = (v) => {
    if (!v) return null;
    if (v.nodeType === 1) return v;
    if (v[0] && v[0].nodeType === 1) return v[0];
    return null;
  };

  const overlayRect = (el) => {
    if (!el || el.nodeType !== 1) return null;
    let r;
    try {
      r = el.getBoundingClientRect();
    } catch (e) {
      return null;
    }
    if (!r || r.width < 1 || r.height < 1) return null;
    return r;
  };

  const collectOverlayHints = (win, kit) => {
    const hints = [];
    const seenEls = new Set();
    const addHighlight = (el, label, color) => {
      const node = asEl(el);
      if (!node || seenEls.has(node) || !kit.visible(node) || !overlayRect(node)) return;
      seenEls.add(node);
      hints.push({ kind: 'highlight', el: node, label: label || '', color });
    };
    const addArrow = (fromEl, toEl, label, color) => {
      const from = asEl(fromEl);
      const to = asEl(toEl);
      if (!to || !kit.visible(to) || !overlayRect(to)) {
        addHighlight(to, label, color);
        return;
      }
      if (!from || !kit.visible(from) || !overlayRect(from)) {
        addHighlight(to, label, color);
        return;
      }
      hints.push({ kind: 'arrow', from, to, label: label || '', color });
    };
    const addLabel = (el, text, color) => {
      const node = asEl(el);
      if (!node || seenEls.has(node) || !kit.visible(node) || !overlayRect(node)) return;
      seenEls.add(node);
      hints.push({ kind: 'label', el: node, label: text || '', color });
    };

    const contents = listContents(win);
    const params = (contents[0] && contents[0].params) || {};
    const machine = contents[0] && contents[0].machineName;

    // Flatten every known instance including children inside InteractiveBook
    // pages and Column/RowColumn containers.
    const allInstances = [];
    const seenInsts = new Set();
    const addInstance = (inst) => {
      if (!inst || seenInsts.has(inst)) return;
      seenInsts.add(inst);
      allInstances.push(inst);
      for (const ch of childInstances(inst)) addInstance(ch);
    };
    for (const it of listInstances(win, '')) addInstance(it.inst);

    // Crossword: every filled cell gets its letter drawn inside the cell.
    for (const inst of allInstances) {
      if (machineOf(inst) !== 'H5P.Crossword') continue;
      let table = null;
      try {
        table = inst.content && inst.content.table;
      } catch (e) {
        table = null;
      }
      if (!table || !table.cells) continue;
      let colorIdx = 0;
      for (const row of toArray(table.cells)) {
        for (const cell of toArray(row)) {
          if (!cell || typeof cell.getSolution !== 'function') continue;
          const letter = cell.getSolution();
          if (!letter) continue;
          let el = null;
          try {
            el = asEl(typeof cell.getDOM === 'function' ? cell.getDOM() : cell.cell);
          } catch (e) {
            el = null;
          }
          if (!el || !kit.visible(el) || !overlayRect(el)) continue;
          hints.push({ kind: 'letter', el, label: String(letter), color: '#1f6feb' });
          colorIdx += 1;
        }
      }
    }

    // Flashcards: label the visible card's input with its accepted answer.
    let overlayDoc = null;
    try {
      overlayDoc = win.document;
    } catch (e) {
      overlayDoc = null;
    }
    for (const inst of allInstances) {
      if (machineOf(inst) !== 'H5P.Flashcards') continue;
      const { cards, nodes } = flashcardCards(inst, overlayDoc);
      const current = asEl(inst.$current) || nodes.find((n) => kit.visible(n)) || null;
      if (!current || !cards.length) continue;
      const idx = nodes.indexOf(current);
      const card = cards[idx >= 0 ? idx : 0];
      const answer = splitFlashcardAnswers(card && card.answer, kit)[0];
      const input = current.querySelector('.h5p-textinput');
      if (answer && input) addLabel(input, answer, '#1f6feb');
    }

    // DragText: live instance lists hold the exact draggable -> dropzone map.
    for (const inst of allInstances) {
      if (machineOf(inst) !== 'H5P.DragText') continue;
      let visibleTask = true;
      try {
        const taskEl = inst.$taskContainer && inst.$taskContainer[0];
        if (taskEl) visibleTask = kit.visible(taskEl);
      } catch (e) {
        visibleTask = true;
      }
      if (!visibleTask) continue;
      let dzs = [];
      let dgs = [];
      try {
        dzs = toArray(inst.droppables);
        dgs = toArray(inst.draggables);
      } catch (e) {
        continue;
      }
      const used = new Set();
      const normText = (v) => kit.norm(String(v == null ? '' : v));
      dzs.forEach((dz, i) => {
        if (!dz) return;
        const want = normText(dz.text);
        let draggable = null;
        try {
          if (dz.containedDraggable && normText(dz.containedDraggable.getAnswerText ? dz.containedDraggable.getAnswerText() : dz.containedDraggable.text) === want) {
            draggable = dz.containedDraggable;
          }
        } catch (e) {
          draggable = null;
        }
        if (!draggable) {
          for (const d of dgs) {
            if (!d || used.has(d)) continue;
            let txt = '';
            try {
              txt = d.getAnswerText ? d.getAnswerText() : d.text;
            } catch (e) {
              txt = d.text || '';
            }
            if (normText(txt) === want) {
              draggable = d;
              break;
            }
          }
        }
        if (!draggable) return;
        used.add(draggable);
        let fromEl = null;
        let toEl = null;
        let label = '';
        try {
          fromEl = draggable.getElement ? draggable.getElement() : asEl(draggable.$draggable);
          toEl = dz.getElement ? dz.getElement() : asEl(dz.$dropzone);
          label = draggable.getAnswerText ? draggable.getAnswerText() : (draggable.text || dz.text || '');
        } catch (e) {
          /* skip */
        }
        addArrow(fromEl, toEl, String(label || dz.text || ''), OVERLAY_COLORS[hints.length % OVERLAY_COLORS.length]);
      });
    }

    // DragQuestion: live draggables + correctDZs + dropZones maps.
    for (const inst of allInstances) {
      if (machineOf(inst) !== 'H5P.DragQuestion') continue;
      let dgs = null;
      let cdz = null;
      let dzs = null;
      try {
        dgs = inst.draggables;
        cdz = inst.correctDZs;
        dzs = inst.dropZones;
      } catch (e) {
        continue;
      }
      if (!dgs || !cdz) continue;
      const task = (inst.options && inst.options.question && inst.options.question.task) || {};
      const elements = Array.isArray(task.elements) ? task.elements : [];
      for (let i = 0; i < cdz.length; i++) {
        const zones = cdz[i];
        const d = dgs[i];
        if (!zones || !zones.length || !d) continue;
        let fromEl = null;
        try {
          const els = toArray(d.elements);
          const free = els.find((e) => e && e.$ && e.dropZone === undefined) || els.find((e) => e && e.$);
          fromEl = free ? asEl(free.$) : null;
        } catch (e) {
          fromEl = null;
        }
        const ep = (elements[i] && elements[i].type && elements[i].type.params) || {};
        const label = kit.stripTags(ep.text || ep.alt || ep.title || '');
        for (const z of zones) {
          let toEl = null;
          try {
            const zobj = dzs && dzs[z];
            if (zobj) toEl = asEl(zobj.$dropZone) || asEl(zobj.$dropzone) || null;
          } catch (e) {
            toEl = null;
          }
          addArrow(fromEl, toEl, label, OVERLAY_COLORS[hints.length % OVERLAY_COLORS.length]);
        }
      }
    }

    const visibleAll = (sel) => toArray(win.document.querySelectorAll(sel)).filter(kit.visible);

    // MultiChoice: outline every answer flagged correct, matched by text.
    if (machine === 'H5P.MultiChoice') {
      const answers = Array.isArray(params.answers) ? params.answers : [];
      for (const ans of answers) {
        if (!ans || !ans.correct) continue;
        const wanted = kit.norm(ans.text);
        const node = visibleAll('.h5p-multichoice .h5p-answer').find((n) => {
          const inner = n.querySelector('.h5p-alternative-inner') || n;
          const t = kit.norm(inner.textContent);
          return t === wanted || t.includes(wanted) || wanted.includes(t);
        });
        if (node) addHighlight(node, kit.stripTags(ans.text), OVERLAY_COLORS[hints.length % OVERLAY_COLORS.length]);
      }
    }

    // TrueFalse: first answer button is True, second is False.
    if (machine === 'H5P.TrueFalse') {
      const raw = params.correct;
      const truthy = raw === true || raw === 'true';
      const nodes = visibleAll('.h5p-true-false-answer');
      if (nodes.length >= 2) {
        addHighlight(nodes[truthy ? 0 : 1], truthy ? 'True' : 'False', OVERLAY_COLORS[2]);
      }
    }

    // Blanks: label each visible input with its accepted answer. Works both
    // for a standalone H5P.Blanks and Blanks children inside an InteractiveBook
    // (their live instance params carry the question strings).
    {
      const blanksParamsList = [];
      for (const inst of allInstances) {
        if (machineOf(inst) !== 'H5P.Blanks') continue;
        try {
          if (inst.params && Array.isArray(inst.params.questions)) blanksParamsList.push(inst.params);
        } catch (e) {
          /* ignore */
        }
      }
      if (machine === 'H5P.Blanks' && !blanksParamsList.length) blanksParamsList.push(params);
      let blanksAnswers = [];
      for (const bp of blanksParamsList) {
        for (const q of bp.questions) {
          const src = kit.stripTags(q);
          src.replace(/\*([^*]+)\*/g, (m, body) => {
            const first = body.split(/\\[+-]/)[0].split('/')[0].trim();
            if (first) blanksAnswers.push(first);
            return m;
          });
        }
      }
      const inputs = visibleAll('input.h5p-text-input');
      if (inputs.length) {
        // Scope to inputs of the visible Blanks question only.
        const active = inputs.length <= blanksAnswers.length
          ? inputs
          : inputs.slice(0, blanksAnswers.length);
        active.forEach((input, i) => {
          if (i >= blanksAnswers.length) return;
          addLabel(input, blanksAnswers[i], OVERLAY_COLORS[i % OVERLAY_COLORS.length]);
        });
      }
    }

    // MarkTheWords: outline words that should be selected.
    if (machine === 'H5P.MarkTheWords') {
      const wantedWords = new Set();
      const src = kit.stripTags(params.textField || '');
      src.replace(/\*([^*]+)\*/g, (m, body) => {
        for (const w of String(body).split(/\s+/)) {
          const k = kit.wordKey(w);
          if (k) wantedWords.add(k);
        }
        return m;
      });
      for (const span of visibleAll('.h5p-word-selectable')) {
        if (wantedWords.has(kit.wordKey(span.textContent))) {
          addHighlight(span, '', OVERLAY_COLORS[hints.length % OVERLAY_COLORS.length]);
        }
      }
    }

    // Summary: highlight the correct statement (first item) on the visible panel.
    if (machine === 'H5P.Summary') {
      const summaries = Array.isArray(params.summaries) ? params.summaries : [];
      const panels = visibleAll('ul.h5p-panel, .h5p-panel');
      if (panels.length && summaries.length) {
        const panel = panels[0];
        const idxNum = Number(panel.getAttribute('data-panel'));
        const s = summaries[Number.isFinite(idxNum) ? idxNum : 0] || summaries[0];
        const opts = Array.isArray(s && s.summary) ? s.summary : [];
        const first = opts.length ? kit.norm(opts[0]) : '';
        if (first) {
          const items = toArray(panel.querySelectorAll('li')).filter(kit.visible);
          const match = items.find((li) => kit.norm(li.textContent) === first) ||
            items.find((li) => kit.norm(li.textContent).includes(first));
          if (match) addHighlight(match, '', OVERLAY_COLORS[2]);
        }
      }
    }

    // SingleChoiceSet: outline the correct alternative for the visible question.
    if (machine === 'H5P.SingleChoiceSet') {
      const choices = Array.isArray(params.choices) ? params.choices : [];
      const rightTexts = new Set();
      for (const c of choices) {
        const ans = Array.isArray(c && c.answers) ? c.answers : [];
        const right = ans.find((a) => a && a.correct);
        if (right) rightTexts.add(kit.norm(right.text));
      }
      for (const alt of visibleAll('.h5p-sc-alternative')) {
        const t = kit.norm(alt.textContent);
        for (const want of rightTexts) {
          if (t === want || t.includes(want) || want.includes(t)) {
            addHighlight(alt, '', OVERLAY_COLORS[2]);
            break;
          }
        }
      }
    }

    return hints;
  };

  const ensureOverlaySvg = (win) => {
    const doc = win.document;
    let root = doc.getElementById(OVERLAY_ID);
    if (!root) {
      root = doc.createElement('div');
      root.id = OVERLAY_ID;
      Object.assign(root.style, {
        position: 'fixed',
        left: '0',
        top: '0',
        width: '100vw',
        height: '100vh',
        pointerEvents: 'none',
        zIndex: '2147482500',
        overflow: 'visible',
      });
      doc.documentElement.appendChild(root);
    }
    let svg = root.querySelector('svg');
    if (!svg) {
      svg = doc.createElementNS(SVGNS, 'svg');
      svg.setAttribute('width', '100%');
      svg.setAttribute('height', '100%');
      Object.assign(svg.style, {
        position: 'fixed',
        left: '0',
        top: '0',
        width: '100vw',
        height: '100vh',
        overflow: 'visible',
      });
      root.appendChild(svg);
    }
    while (svg.firstChild) svg.removeChild(svg.firstChild);
    return { root, svg, doc };
  };

  const svgEl = (doc, tag, attrs) => {
    const el = doc.createElementNS(SVGNS, tag);
    for (const k of Object.keys(attrs || {})) el.setAttribute(k, String(attrs[k]));
    return el;
  };

  const drawOverlayHints = (win, hints) => {
    const { svg, doc } = ensureOverlaySvg(win);
    const defs = svgEl(doc, 'defs', {});
    svg.appendChild(defs);

    const markerId = (color, idx) => `h5psol-arrow-${idx}`;
    const seenColors = [];
    hints.forEach((h, idx) => {
      const color = h.color || OVERLAY_COLORS[idx % OVERLAY_COLORS.length];
      if (!seenColors.includes(color)) {
        const mid = color.replace('#', '');
        const marker = svgEl(doc, 'marker', {
          id: markerId(color, seenColors.length),
          viewBox: '0 0 10 10',
          refX: '8',
          refY: '5',
          markerWidth: '7',
          markerHeight: '7',
          orient: 'auto-start-reverse',
          markerUnits: 'strokeWidth',
        });
        marker.appendChild(svgEl(doc, 'path', { d: 'M 0 0 L 10 5 L 0 10 z', fill: color }));
        defs.appendChild(marker);
        seenColors.push(color);
      }
      h.__marker = markerId(color, seenColors.indexOf(color));
      h.__idx = idx;
    });

    const rectFor = (r, color) => svgEl(doc, 'rect', {
      x: r.left - 3,
      y: r.top - 3,
      width: r.width + 6,
      height: r.height + 6,
      rx: 6,
      ry: 6,
      fill: color,
      'fill-opacity': '0.10',
      stroke: color,
      'stroke-width': '2.5',
    });

    const badge = (x, y, text, color) => {
      const g = svgEl(doc, 'g', {});
      const w = Math.max(20, 13 + String(text).length * 7.2);
      g.appendChild(svgEl(doc, 'rect', {
        x: x, y: y, width: w, height: 20, rx: 10, ry: 10,
        fill: color, stroke: '#ffffff', 'stroke-width': '1.5',
      }));
      const t = svgEl(doc, 'text', {
        x: x + w / 2, y: y + 14.2, 'text-anchor': 'middle',
        'font-family': 'system-ui, sans-serif', 'font-size': '12',
        'font-weight': '700', fill: '#ffffff',
      });
      t.textContent = String(text);
      g.appendChild(t);
      return g;
    };

    let lineNo = 0;
    for (const h of hints) {
      const color = h.color || OVERLAY_COLORS[h.__idx % OVERLAY_COLORS.length];
      if (h.kind === 'letter') {
        // Crossword cell: solid patch with the solution letter centred.
        const r = overlayRect(h.el);
        if (!r) continue;
        svg.appendChild(svgEl(doc, 'rect', {
          x: r.left + 1, y: r.top + 1, width: Math.max(0, r.width - 2), height: Math.max(0, r.height - 2),
          rx: 2, ry: 2, fill: color, 'fill-opacity': '0.88', stroke: '#ffffff', 'stroke-width': '1',
        }));
        const t = svgEl(doc, 'text', {
          x: r.left + r.width / 2, y: r.top + r.height / 2 + Math.min(6, r.height * 0.28),
          'text-anchor': 'middle',
          'font-family': 'system-ui, sans-serif',
          'font-size': String(Math.max(7, Math.min(15, r.height * 0.62))),
          'font-weight': '800',
          fill: '#ffffff',
        });
        t.textContent = String(h.label || '').toUpperCase();
        svg.appendChild(t);
      } else if (h.kind === 'highlight') {
        const r = overlayRect(h.el);
        if (!r) continue;
        svg.appendChild(rectFor(r, color));
        if (h.label) svg.appendChild(badge(r.left, Math.max(2, r.top - 24), h.label, color));
        if (h.label) {
          // keep highlighting sufficient; no line
        } else {
          const g = svgEl(doc, 'g', {});
          g.appendChild(svgEl(doc, 'circle', { cx: r.right, cy: r.top, r: 9, fill: color, stroke: '#fff', 'stroke-width': '1.5' }));
          const t = svgEl(doc, 'text', {
            x: r.right, y: r.top + 4, 'text-anchor': 'middle',
            'font-family': 'system-ui, sans-serif', 'font-size': '12',
            'font-weight': '700', fill: '#fff',
          });
          t.textContent = '✓';
          g.appendChild(t);
          svg.appendChild(g);
        }
      } else if (h.kind === 'label') {
        const r = overlayRect(h.el);
        if (!r) continue;
        svg.appendChild(rectFor(r, color));
        svg.appendChild(badge(r.left, Math.max(2, r.top - 24), h.label, color));
      } else if (h.kind === 'arrow') {
        const a = overlayRect(h.from);
        const b = overlayRect(h.to);
        if (!a || !b) continue;
        const targetLeft = (b.left + b.width / 2) < (a.left + a.width / 2);
        const sx = targetLeft ? a.left : a.right;
        const sy = a.top + a.height / 2;
        const tx = targetLeft ? b.right : b.left;
        const ty = b.top + b.height / 2;
        svg.appendChild(rectFor(a, color));
        svg.appendChild(rectFor(b, color));
        const dx = Math.max(28, Math.abs(sx - tx) * 0.45);
        const c1 = targetLeft ? sx - dx : sx + dx;
        const c2 = targetLeft ? tx + dx : tx - dx;
        const path = svgEl(doc, 'path', {
          d: `M ${sx} ${sy} C ${c1} ${sy}, ${c2} ${ty}, ${tx} ${ty}`,
          fill: 'none',
          stroke: color,
          'stroke-width': '2.5',
          'stroke-opacity': '0.9',
          'marker-end': `url(#${h.__marker})`,
        });
        svg.appendChild(path);
        lineNo += 1;
        svg.appendChild(badge(Math.min(win.innerWidth - 30, Math.max(2, b.left - 6)), Math.max(2, b.top - 24), h.label || String(lineNo), color));
      }
    }
    return hints.length;
  };

  const paintOverlayWindow = (win) => {
    let doc;
    try {
      doc = win.document;
    } catch (e) {
      return 0;
    }
    if (!doc || !doc.documentElement) return 0;
    const kit = NS.makeKit(win);
    let hints = [];
    try {
      hints = collectOverlayHints(win, kit);
    } catch (e) {
      hints = [];
    }
    if (!hints.length) {
      // No answer hints right now (other question type visible etc.):
      // leave an existing overlay in place but blank, so the toggle still clears it.
      if (doc.getElementById(OVERLAY_ID)) drawOverlayHints(win, []);
      return 0;
    }
    drawOverlayHints(win, hints);
    ensureOverlayTicker(win);
    return hints.length;
  };

  const ensureOverlayTicker = (win) => {
    let state = null;
    try {
      state = win.__h5psolveOverlayState;
    } catch (e) {
      state = null;
    }
    if (state) return;
    const schedule = () => {
      if (win.__h5psolveOverlayTimer) return;
      win.__h5psolveOverlayTimer = win.setTimeout(() => {
        win.__h5psolveOverlayTimer = 0;
        try {
          if (!win.document.getElementById(OVERLAY_ID)) {
            stopOverlayTicker(win);
            return;
          }
          paintOverlayWindow(win);
        } catch (e) {
          /* keep ticking */
        }
      }, 60);
    };
    const timer = win.setInterval(() => {
      try {
        if (!win.document.getElementById(OVERLAY_ID)) {
          stopOverlayTicker(win);
          return;
        }
        paintOverlayWindow(win);
      } catch (e) {
        /* ignore */
      }
    }, 400);
    try {
      win.addEventListener('scroll', schedule, true);
      win.addEventListener('resize', schedule);
      win.__h5psolveOverlayState = { timer, schedule };
    } catch (e) {
      /* ignore */
    }
  };

  const stopOverlayTicker = (win) => {
    let state = null;
    try {
      state = win.__h5psolveOverlayState;
    } catch (e) {
      state = null;
    }
    if (!state) return;
    try {
      win.clearInterval(state.timer);
      win.removeEventListener('scroll', state.schedule, true);
      win.removeEventListener('resize', state.schedule);
      if (win.__h5psolveOverlayTimer) {
        win.clearTimeout(win.__h5psolveOverlayTimer);
        win.__h5psolveOverlayTimer = 0;
      }
    } catch (e) {
      /* ignore */
    }
    try {
      win.__h5psolveOverlayState = null;
    } catch (e) {
      /* ignore */
    }
  };

  const clearOverlayWindow = (win) => {
    stopOverlayTicker(win);
    try {
      const root = win.document.getElementById(OVERLAY_ID);
      if (root && root.parentNode) root.parentNode.removeChild(root);
    } catch (e) {
      /* ignore */
    }
  };

  // Same-origin frame walk for the overlay; returns every reachable window.
  const reachableWindows = (rootWin) => {
    const wins = [];
    const seenDocs = [];
    const walk = (win, depth) => {
      if (depth > 5) return;
      let doc = null;
      try {
        doc = win.document;
      } catch (e) {
        return;
      }
      if (!doc) return;
      for (let i = 0; i < seenDocs.length; i++) if (seenDocs[i] === doc) return;
      seenDocs.push(doc);
      wins.push(win);
      let frames;
      try {
        frames = doc.querySelectorAll('iframe, frame');
      } catch (e) {
        frames = [];
      }
      const n = (frames && frames.length) >>> 0;
      for (let i = 0; i < n; i++) {
        let cw = null;
        try {
          cw = frames[i].contentWindow;
        } catch (e) {
          cw = null;
        }
        if (!cw) continue;
        try {
          void cw.document;
        } catch (e) {
          continue;
        }
        walk(cw, depth + 1);
      }
    };
    walk(rootWin, 0);
    return wins;
  };

  const hasOverlayTree = (rootWin) => {
    for (const win of reachableWindows(rootWin)) {
      try {
        if (win.document.getElementById(OVERLAY_ID)) return true;
      } catch (e) {
        /* skip */
      }
    }
    return false;
  };

  const clearOverlayTree = (rootWin) => {
    for (const win of reachableWindows(rootWin)) clearOverlayWindow(win);
  };

  const paintOverlayTree = (rootWin) => {
    let count = 0;
    for (const win of reachableWindows(rootWin)) {
      count += paintOverlayWindow(win);
    }
    return count;
  };

  /* ------------------------------------------------------------------ */
  /* Solution describer: prints the answers without touching the DOM     */
  /* ------------------------------------------------------------------ */

  const describeLibrary = (lib, params, kit) => {
    const lines = [];
    const p = params || {};
    const name = String(lib || '').split(/\s+/)[0];
    const clean = (v) => kit.stripTags(v);

    const addMarkedText = (text) => {
      const src = clean(text);
      const found = [];
      const marked = src.replace(/\*([^*]+)\*/g, (m, word) => {
        found.push(word.trim());
        return `[${word.trim()}]`;
      });
      if (marked && marked !== src) lines.push(marked);
      if (found.length) {
        lines.push(found.map((w, i) => `${i + 1}. ${w}`).join('   '));
      } else if (marked) {
        lines.push(marked);
      }
    };

    switch (name) {
      case 'H5P.MultiChoice': {
        const answers = Array.isArray(p.answers) ? p.answers : [];
        const right = answers.filter((a) => a && a.correct).map((a) => clean(a.text));
        if (right.length) lines.push(`Correct: ${right.join(' | ')}`);
        else lines.push('No correct answer flagged in params.');
        break;
      }
      case 'H5P.TrueFalse': {
        const raw = p.correct;
        lines.push(`Answer: ${raw === true || raw === 'true' ? 'True' : 'False'}`);
        break;
      }
      case 'H5P.Blanks': {
        const questions = Array.isArray(p.questions) ? p.questions : [];
        if (!questions.length) lines.push('No blanks in params.');
        questions.forEach((q, i) => {
          const src = clean(q);
          const found = [];
          src.replace(/\*([^*]+)\*/g, (m, body) => {
            const alts = body
              .split(/\\[+-]/)[0]
              .split('/')
              .map((s) => s.trim())
              .filter(Boolean);
            if (alts.length) found.push(alts.join(' / '));
            return m;
          });
          const shown = src.replace(/\*([^*]+)\*/g, '___');
          lines.push(`${i + 1}. ${shown}`);
          if (found.length) lines.push(`   blanks: ${found.map((f, j) => `${j + 1}) ${f}`).join('  ')}`);
        });
        break;
      }
      case 'H5P.DragText': {
        addMarkedText(p.textField || '');
        break;
      }
      case 'H5P.MarkTheWords': {
        addMarkedText(p.textField || '');
        break;
      }
      case 'H5P.DragQuestion': {
        const task = (p.question && p.question.task) || p.task || {};
        const elements = Array.isArray(task.elements) ? task.elements : [];
        const zones = Array.isArray(task.dropZones) ? task.dropZones : [];
        const elemText = (idx) => {
          const el = elements[Number(idx)];
          if (!el) return `element ${Number(idx) + 1}`;
          const ep = (el.type && el.type.params) || {};
          return clean(ep.text || ep.alt || ep.title || ep.label || `element ${Number(idx) + 1}`);
        };
        zones.forEach((z, i) => {
          const correct = Array.isArray(z.correctElements) ? z.correctElements.map(elemText).filter(Boolean) : [];
          const label = clean(z.label) || `Zone ${i + 1}`;
          lines.push(`${label}: ${correct.length ? correct.join(', ') : '(nothing)'}`);
        });
        if (!zones.length) lines.push('No drop zones in params.');
        break;
      }
      case 'H5P.Summary': {
        const summaries = Array.isArray(p.summaries) ? p.summaries : [];
        summaries.forEach((s, i) => {
          const opts = Array.isArray(s && s.summary) ? s.summary : [];
          if (opts.length) lines.push(`${i + 1}. ${clean(opts[0])}`);
        });
        if (!summaries.length) lines.push('No summaries in params.');
        break;
      }
      case 'H5P.SingleChoiceSet': {
        const choices = Array.isArray(p.choices) ? p.choices : [];
        choices.forEach((c, i) => {
          const answers = Array.isArray(c && c.answers) ? c.answers : [];
          const right = answers.find((a) => a && a.correct);
          const q = clean((c && c.question) || '');
          const a = right ? clean(right.text) : '(no correct flag)';
          lines.push(`${i + 1}. ${q ? q + ' -> ' : ''}${a}`);
        });
        if (!choices.length) lines.push('No choices in params.');
        break;
      }
      case 'H5P.QuestionSet': {
        const questions = Array.isArray(p.questions) ? p.questions : [];
        if (!questions.length) lines.push('No sub-questions in params.');
        questions.forEach((q, i) => {
          const qlib = String((q && q.library) || 'unknown');
          const sub = describeLibrary(qlib, (q && q.params) || {}, kit);
          lines.push(`Q${i + 1} (${qlib.split(/\s+/)[0]})`);
          for (const l of sub) lines.push(`  ${l}`);
        });
        break;
      }
      case 'H5P.Flashcards': {
        const cards = Array.isArray(p.cards) ? p.cards : [];
        cards.forEach((card, i) => {
          const answer = splitFlashcardAnswers(card && card.answer, kit)[0] || '(no answer)';
          lines.push(`${i + 1}. ${clean((card && card.text) || '') || '(image card)'} -> ${answer}`);
        });
        if (!cards.length) lines.push('No cards in params.');
        break;
      }
      default: {
        lines.push(`(no offline solution builder for ${name || 'unknown'})`);
        break;
      }
    }
    return lines;
  };

  const describeOneWindow = (win, log) => {
    let doc;
    try {
      doc = win.document;
    } catch (e) {
      return { ok: false, lines: [] };
    }
    const kit = NS.makeKit(win);
    const contents = listContents(win);
    if (!contents.length) return { ok: false, lines: [] };
    if (doc.querySelector('.h5p-content') === null) return { ok: false, lines: [] };

    const lines = [];
    for (const content of contents) {
      const lib = [content.machineName || '', content.version || ''].join(' ').trim();
      lines.push(`content ${content.id}: ${lib}`);
      const part = describeLibrary(lib, content.params || {}, kit);
      for (const l of part) lines.push(`  ${l}`);
      if (log) log(`solution for content ${content.id}: ${lib}`);
    }
    return { ok: lines.length > 0, lines };
  };

  const describeTree = (rootWin) => {
    const wins = [];
    const seenDocs = [];
    const walk = (win, depth) => {
      if (depth > 5) return;
      let doc = null;
      try {
        doc = win.document;
      } catch (e) {
        return;
      }
      if (!doc) return;
      for (let i = 0; i < seenDocs.length; i++) if (seenDocs[i] === doc) return;
      seenDocs.push(doc);
      wins.push(win);
      let frames;
      try {
        frames = doc.querySelectorAll('iframe, frame');
      } catch (e) {
        frames = [];
      }
      const n = (frames && frames.length) >>> 0;
      for (let i = 0; i < n; i++) {
        let cw = null;
        try {
          cw = frames[i].contentWindow;
        } catch (e) {
          cw = null;
        }
        if (!cw) continue;
        try {
          void cw.document;
        } catch (e) {
          continue;
        }
        walk(cw, depth + 1);
      }
    };
    walk(rootWin, 0);

    const lines = [];
    let ok = false;
    for (const w of wins) {
      try {
        const res = describeOneWindow(w);
        if (res.ok) {
          ok = true;
          for (const l of res.lines) lines.push(l);
        }
      } catch (e) {
        /* skip frame */
      }
    }
    if (!ok) lines.push('no rendered H5P content found in this page or its frames');
    return { ok, lines };
  };

  const solveTree = async (rootWin, command) => {
    const logs = [];
    const log = (m) => logs.push(String(m));

    const wins = [];
    const seenDocs = [];
    const walk = (win, depth) => {
      if (depth > 5) return;
      let doc = null;
      try {
        doc = win.document;
      } catch (e) {
        return;
      }
      if (!doc) return;
      for (let i = 0; i < seenDocs.length; i++) if (seenDocs[i] === doc) return;
      seenDocs.push(doc);
      wins.push(win);

      let frames;
      try {
        frames = doc.querySelectorAll('iframe, frame');
      } catch (e) {
        frames = [];
      }
      const n = (frames && frames.length) >>> 0;
      for (let i = 0; i < n; i++) {
        let cw = null;
        try {
          cw = frames[i].contentWindow;
        } catch (e) {
          cw = null;
        }
        if (!cw) continue;
        try {
          void cw.document;
        } catch (e) {
          continue; // cross-origin frame; the postMessage broadcast handles those
        }
        walk(cw, depth + 1);
      }
    };
    walk(rootWin, 0);

    let any = false;
    let anyContent = false;
    for (const w of wins) {
      const before = logs.length;
      let ok = false;
      try {
        ok = await solveOneWindow(w, command, log);
      } catch (e) {
        log(`frame error: ${(e && e.message) || e}`);
      }
      if (logs.length > before) anyContent = true;
      any = any || ok;
    }
    if (!anyContent) log('no rendered H5P content found in this page or its frames');
    return { ok: any, logs };
  };

  // Command bridge. The dock (isolated world) posts {__h5psolve:'cmd'} to this
  // window; solver scripts run in the page's MAIN world so H5PIntegration and
  // H5P.instances are visible. The top frame answers with a full tree result;
  // child frames (e.g. cross-origin embeds) answer for their own document.
  window.addEventListener('message', (ev) => {
    const d = ev.data;
    if (!d || d.__h5psolve !== 'cmd') return;
    const command = d.command || 'solve';
    (async () => {
      let isTop = false;
      try {
        isTop = window.top === window;
      } catch (e) {
        isTop = true;
      }

      let ok = false;
      let logs = [];
      let solution = null;
      if (command === 'solution') {
        // Visual overlay only: arrows/badges drawn on top of the exercise.
        // Second click clears it. No clicks, no inputs, no DOM changes to H5P.
        try {
          if (isTop) {
            if (hasOverlayTree(window)) {
              clearOverlayTree(window);
              ok = true;
              solution = ['solution overlay cleared'];
            } else {
              const count = paintOverlayTree(window);
              if (count > 0) {
                ok = true;
                solution = [`solution drawn on page (${count} marker${count === 1 ? '' : 's'}) — Show solution again to clear`];
              } else {
                const res = describeTree(window);
                ok = !!(res && res.ok);
                solution = (res && res.lines) || [];
              }
            }
          } else if (window.document.getElementById(OVERLAY_ID)) {
            clearOverlayWindow(window);
            ok = true;
            solution = ['solution overlay cleared'];
          } else {
            const count = paintOverlayWindow(window);
            if (count > 0) {
              ok = true;
              solution = [`solution drawn on page (${count} marker${count === 1 ? '' : 's'})`];
            } else {
              const res = describeOneWindow(window);
              ok = !!(res && res.ok);
              solution = (res && res.lines) || [];
            }
          }
        } catch (e) {
          logs.push(`overlay error: ${(e && e.message) || e}`);
        }
      } else if (isTop) {
        clearOverlayTree(window);
        try {
          const res = await solveTree(window, command);
          ok = !!(res && res.ok);
          logs = (res && res.logs) || [];
        } catch (e) {
          logs.push(`tree error: ${(e && e.message) || e}`);
        }
      } else {
        clearOverlayWindow(window);
        const log = (m) => logs.push(String(m));
        try {
          ok = await solveOneWindow(window, command, log);
        } catch (e) {
          log(`frame error: ${(e && e.message) || e}`);
        }
      }

      const payload = {
        __h5psolve: 'report',
        frame: isTop ? 'top' : NS.frameId || '?',
        tree: isTop,
        command,
        ok: !!ok,
        logs,
        solution,
      };
      try {
        (ev.source || window).postMessage(payload, '*');
      } catch (e) {
        /* ignore */
      }
    })();
  });

  // Local wait helper (uses content-script timers, not page timers).
  const waitForInstances = async (win, timeout, interval) => {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      if (listInstances(win).length > 0) return true;
      await sleep(interval);
    }
    return false;
  };

  NS.frameId = NS.frameId || Math.random().toString(36).slice(2, 10);
  NS.solveTree = solveTree;
  NS.solveOneWindow = solveOneWindow;
  NS.listContents = listContents;
  NS.listInstances = listInstances;
  NS.hasContentIn = (win) => {
    try {
      return listContents(win).length > 0;
    } catch (e) {
      return false;
    }
  };
  NS.solvers = Object.keys(SOLVERS);
})();
