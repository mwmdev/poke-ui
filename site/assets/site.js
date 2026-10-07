// Poke UI site: the home page plays its own demo. Two notes go on this page's headline and button, the panel's Copy all
// copies them, a simulated assistant gets the paste and edits the stylesheet, and the page changes to match.
// The notes and the pasted markdown are built from the page's real elements with a copy of the extension's capture and
// format code (content.js). The assistant is scripted. Nothing is stored and the real clipboard is never touched.
// The head script sets html.story-on (unless the visitor prefers reduced motion); without it the page is its finished frame.

const root = document.documentElement;

if (root.classList.contains('story-on')) {
  window.pokeStory = true;
  try {
    startStory();
  } catch (error) {
    console.error(error);
    root.classList.remove('story-on');
  }
}

function startStory() {
  // ---------- capture and format: the same as content.js ----------
  const SNIPPET_MAX = 400;
  const STYLE_PROPS = [
    'color', 'background-color', 'font-family', 'font-size', 'font-weight', 'line-height',
    'margin', 'padding', 'border', 'border-radius', 'display', 'position', 'width', 'height',
  ];
  const isOnly = (selector, el) => {
    try {
      const all = document.querySelectorAll(selector);
      return all.length === 1 && all[0] === el;
    } catch { return false; }
  };
  function segment(el) {
    let s = el.localName;
    for (const c of [...el.classList].slice(0, 3)) s += '.' + CSS.escape(c);
    const parent = el.parentElement;
    if (parent && parent.querySelectorAll(':scope > ' + s).length > 1) {
      const sameTag = [...parent.children].filter((c) => c.localName === el.localName);
      s += `:nth-of-type(${sameTag.indexOf(el) + 1})`;
    }
    return s;
  }
  function uniqueSelector(el) {
    if (el === document.documentElement) return 'html';
    const parts = [];
    for (let cur = el; cur && cur !== document.documentElement; cur = cur.parentElement) {
      if (cur.id && isOnly('#' + CSS.escape(cur.id), cur)) {
        parts.unshift('#' + CSS.escape(cur.id));
        break;
      }
      parts.unshift(segment(cur));
      const sel = parts.join(' > ');
      if (isOnly(sel, el)) return sel;
    }
    return parts.join(' > ');
  }
  function makeNote(el, text) {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    const html = el.outerHTML;
    return {
      text,
      url: location.href,
      selector: uniqueSelector(el),
      html: html.length > SNIPPET_MAX ? html.slice(0, SNIPPET_MAX) + '…' : html,
      styles: Object.fromEntries(STYLE_PROPS.map((p) => [p, cs.getPropertyValue(p)])),
      rect: { x: Math.round(r.left + scrollX), y: Math.round(r.top + scrollY), width: Math.round(r.width), height: Math.round(r.height) },
    };
  }
  function fence(code) {
    const longest = Math.max(0, ...(code.match(/`+/g) || []).map((s) => s.length));
    return '`'.repeat(Math.max(3, longest + 1));
  }
  function formatNote(n, i) {
    const styles = Object.entries(n.styles).map(([k, v]) => `${k}: ${v}`).join('; ');
    const f = fence(n.html);
    return [
      `### Annotation ${i + 1}`, '', n.text, '',
      `- URL: ${n.url}`,
      `- Selector: \`${n.selector}\``,
      `- Box (document px): x=${n.rect.x} y=${n.rect.y} width=${n.rect.width} height=${n.rect.height}`,
      `- Styles: \`${styles}\``,
      '', f + 'html', n.html, f, '',
    ].join('\n');
  }
  const formatAll = (notes) => '# Annotations\n\n' + notes.map(formatNote).join('\n');

  // ---------- the page ----------
  const $ = (id) => document.getElementById(id);
  const story = $('story');
  const panel = $('panel');
  const rows = [...panel.querySelectorAll('.p-row')];
  const copyBtn = $('p-copy');
  const term = $('term');
  const input = $('t-input');
  const paste = $('t-paste');
  const outBlocks = [...$('t-out').children]; // Read, Edit (gap), Edit (button), Done
  const pauseBtn = $('story-pause');
  const replayBtn = $('story-replay');
  const button = document.querySelector('#mark-2 .button');
  const targets = [
    { el: document.querySelector('#mark-1 h1'), mark: $('mark-1'), pin: $('pin-1'), editor: $('note-editor-1'), field: $('note-1') },
    { el: button, mark: $('mark-2'), pin: $('pin-2'), editor: $('note-editor-2'), field: $('note-2') },
  ];
  const texts = rows.map((r) => r.querySelector('.p-text').textContent.trim());
  const readHtml = outBlocks[0].innerHTML;
  const copyHtml = copyBtn.innerHTML;
  const ICON_PLAY = '<svg viewBox="0 0 14 14" aria-hidden="true"><path d="M3 1.5v11l9.5-5.5z"/></svg>';
  const ICON_PAUSE = '<svg viewBox="0 0 14 14" aria-hidden="true"><path d="M3 1.5h3v11H3zM8 1.5h3v11H8z"/></svg>';
  const ICON_CHECK = '<svg viewBox="0 0 24 24"><path d="M5 12l5 5L20 7"/></svg>';
  const SPINNER = '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏';
  const EASE = 'cubic-bezier(.2, 0, 0, 1)';
  const notes = [];

  // ---------- a clock that can pause, and parts that wait until they are on screen ----------
  class Cancel extends Error {}
  const timers = new Set();
  const waiters = new Set();
  let paused = false;
  let finished = false;
  let held = []; // animations frozen by Pause

  const arm = (t) => {
    t.at = performance.now();
    t.id = setTimeout(() => { timers.delete(t); t.resolve(); }, Math.max(0, t.left));
  };
  const sleep = (ms) => new Promise((resolve, reject) => {
    const t = { left: ms, resolve, reject, id: 0, at: 0 };
    timers.add(t);
    if (!paused) arm(t);
  });
  function whenInView(region) {
    return new Promise((resolve, reject) => {
      const w = {
        reject,
        check() {
          if (paused || document.hidden) return;
          const { top, bottom } = region();
          const visible = Math.min(bottom, innerHeight) - Math.max(top, 0);
          if (visible >= Math.min(bottom - top, innerHeight) * 0.85) { waiters.delete(w); resolve(); }
        },
      };
      waiters.add(w);
      w.check();
    });
  }
  const checkWaiters = () => { for (const w of [...waiters]) w.check(); };
  addEventListener('scroll', checkWaiters, { passive: true });
  addEventListener('resize', checkWaiters);
  document.addEventListener('visibilitychange', checkWaiters);
  const regionOf = (...els) => () => {
    const rects = els.map((e) => e.getBoundingClientRect());
    return { top: Math.min(...rects.map((r) => r.top)), bottom: Math.max(...rects.map((r) => r.bottom)) };
  };

  function setPaused(value) {
    if (value === paused) return;
    paused = value;
    if (paused) {
      for (const t of timers) { clearTimeout(t.id); t.left -= performance.now() - t.at; }
      held = story.getAnimations({ subtree: true }).filter((a) => a.playState === 'running');
      held.forEach((a) => a.pause());
    } else {
      for (const t of timers) arm(t);
      held.forEach((a) => a.play());
      held = [];
      checkWaiters();
    }
    syncControls();
  }
  function cancelAll() {
    const stop = new Cancel();
    for (const t of timers) { clearTimeout(t.id); t.reject(stop); }
    timers.clear();
    for (const w of waiters) w.reject(stop);
    waiters.clear();
    story.getAnimations({ subtree: true }).forEach((a) => a.cancel());
    held = [];
  }
  function syncControls() {
    pauseBtn.innerHTML = paused ? ICON_PLAY + 'Resume' : ICON_PAUSE + 'Pause';
    if (finished && document.activeElement === pauseBtn) replayBtn.focus({ preventScroll: true }); // a disabled button would drop focus to the page
    pauseBtn.disabled = finished;
  }

  // ---------- the drawn cursor ----------
  const cursor = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  cursor.setAttribute('class', 'fx-cursor');
  cursor.setAttribute('width', '26');
  cursor.setAttribute('height', '26');
  cursor.setAttribute('viewBox', '0 0 24 24');
  cursor.setAttribute('aria-hidden', 'true');
  cursor.innerHTML = '<path d="M5 3l14 7.5-6 1.8-2.4 6.2z" fill="#2a241e" stroke="#f7f2e8" stroke-width="1.5" stroke-linejoin="round"/>';
  story.append(cursor);
  // Points are story-local: the cursor and the rings live in the story, which scrolls with the page, so scrolling never moves them.
  let pos = [0, 0];
  const spot = (el, fx = 0.5, fy = 0.5) => {
    const s = story.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    return [r.left - s.left + r.width * fx, r.top - s.top + r.height * fy];
  };
  const place = ([x, y]) => `translate(${x - 5.4}px, ${y - 3.25}px)`; // the arrow's tip is at (5.4, 3.25)
  const glide = (to, ms) => {
    const done = cursor.animate([{ transform: place(pos) }, { transform: place(to) }], { duration: ms, easing: 'cubic-bezier(.45, 0, .2, 1)', fill: 'forwards' }).finished;
    pos = to;
    return done;
  };
  const cursorFade = (from, to, ms) => cursor.animate({ opacity: [from, to] }, { duration: ms, fill: 'forwards' });
  const ring = ([x, y]) => {
    const r = document.createElement('span');
    r.className = 'fx-ring';
    r.style.left = x + 'px';
    r.style.top = y + 'px';
    r.addEventListener('animationend', () => r.remove());
    story.append(r);
  };
  const fadeIn = (el, ms = 120) => el.animate({ opacity: [0, 1] }, { duration: ms, easing: EASE });

  // ---------- the terminal ----------
  const span = (cls, text) => {
    const s = document.createElement('span');
    s.className = cls;
    s.textContent = text;
    return s;
  };
  function markdownNodes(markdown) {
    const frag = document.createDocumentFragment();
    for (const text of markdown.split('\n')) {
      const key = text.match(/^- [^:]+:/);
      if (/^#/.test(text)) frag.append(span('t-h', text));
      else if (/^`{3,}/.test(text)) frag.append(span('t-f', text));
      else if (key) frag.append(span('t-k', key[0]), text.slice(key[0].length));
      else frag.append(text);
      frag.append('\n');
    }
    return frag;
  }
  async function scrollTo(el, to, ms) {
    const from = el.scrollTop;
    const steps = Math.max(1, Math.round(ms / 16));
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      el.scrollTop = from + (to - from) * (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);
      await sleep(16);
    }
  }
  async function think(line, ms) {
    line.classList.add('shown');
    for (let t = 0, i = 0; t < ms; t += 90, i++) {
      line.innerHTML = `<span class="t-dim">${SPINNER[i % SPINNER.length]}</span> Thinking…`;
      await sleep(90);
    }
    line.innerHTML = readHtml;
  }
  function setCopy(done) {
    copyBtn.innerHTML = done ? ICON_CHECK + 'Copied' : copyHtml;
  }

  // ---------- the story ----------
  async function type(field, text) {
    for (let i = 1; i <= text.length; i++) {
      field.textContent = text.slice(0, i);
      await sleep(22 + ((i * 37) % 23));
    }
  }
  // One note, as in the extension: hover box, click, the editor opens, type, Enter, the pin lands and the panel lists it.
  async function annotate(i, over) {
    const t = targets[i];
    await glide(over, i === 0 ? 900 : 800);
    t.mark.classList.add('hover');
    await sleep(450);
    ring(over);
    t.mark.classList.remove('hover');
    t.mark.classList.add('selected');
    const selector = uniqueSelector(t.el);
    const sel = t.editor.querySelector('.sel');
    sel.textContent = selector.split(' > ').pop();
    sel.title = selector;
    t.editor.classList.remove('closed');
    t.editor.classList.add('typing');
    fadeIn(t.editor);
    await sleep(500);
    await type(t.field, texts[i]);
    t.editor.classList.remove('typing');
    await sleep(350);
    t.editor.classList.add('press');
    await sleep(180);
    t.editor.classList.remove('press');
    notes[i] = makeNote(t.el, texts[i]); // captured now, on the page as it is before the edits
    t.editor.classList.add('closed');
    t.mark.classList.remove('selected');
    t.pin.classList.add('landed');
    t.pin.animate({ opacity: [0, 1], transform: ['scale(.6)', 'scale(1)'] }, { duration: 200, easing: EASE });
    rows[i].classList.add('shown');
    fadeIn(rows[i], 200);
    panel.classList.add('has-notes');
    panel.dataset.n = String(i + 1);
    await sleep(600);
  }

  async function part1() {
    await whenInView(regionOf(targets[0].mark)); // the headline; its note opens below it
    panel.classList.add('on');
    await sleep(450);
    const s = story.getBoundingClientRect();
    const r = targets[0].el.getBoundingClientRect();
    const [x, y] = [r.left - s.left, r.top - s.top];
    pos = [x + r.width * 0.9, y + r.height + 180];
    cursor.style.transform = place(pos);
    cursorFade(0, 1, 200);
    await sleep(350);
    await annotate(0, [x + Math.min(r.width * 0.42, 380), y + r.height * 0.5]);
  }

  async function part2() {
    await whenInView(regionOf(targets[1].mark)); // the button; its note opens above it
    await annotate(1, spot(button));
    await sleep(200);
    await glide(spot(copyBtn), 900);
    await sleep(250);
    ring(pos);
    setCopy(true);
    await sleep(1100);
    setCopy(false);
  }

  async function part3() {
    await whenInView(regionOf(term));
    const [x, y] = spot(input, 0, 0);
    await glide([x + 30, y + 12], 1000);
    await sleep(250);
    ring(pos);
    await sleep(300);
    // Paste: the markdown is the extension's own format, built from the two live elements.
    paste.replaceChildren(markdownNodes(formatAll(notes)));
    input.classList.add('pasted');
    cursorFade(1, 0, 300);
    await sleep(700);
    await scrollTo(paste, paste.scrollHeight - paste.clientHeight, 2400);
    await sleep(400);
    // Enter: the message is sent and the assistant starts.
    input.classList.add('sent');
    await scrollTo(paste, 0, 300);
    await sleep(500);
    await think(outBlocks[0], 1400);
    await sleep(700);
    // Each edit appears in the terminal and, with it, on the page.
    outBlocks[1].classList.add('shown');
    await sleep(450);
    root.classList.add('st-gap');
    await sleep(1300);
    outBlocks[2].classList.add('shown');
    await sleep(450);
    root.classList.add('st-btn');
    await sleep(1300);
    outBlocks[3].classList.add('shown');
    await sleep(900);
  }

  // The finished frame, reached by playing through or after any failure.
  function showFinished() {
    root.classList.add('st-gap', 'st-btn');
    targets.forEach((t, i) => {
      t.mark.classList.remove('hover', 'selected');
      t.editor.classList.add('closed');
      t.editor.classList.remove('typing', 'press');
      t.pin.classList.add('landed');
      rows[i].classList.add('shown');
      if (!notes[i]) notes[i] = makeNote(t.el, texts[i]);
    });
    panel.classList.add('on', 'has-notes');
    panel.dataset.n = '2';
    setCopy(false);
    if (!paste.childNodes.length) paste.replaceChildren(markdownNodes(formatAll(notes)));
    paste.scrollTop = 0;
    input.classList.add('pasted', 'sent');
    outBlocks[0].innerHTML = readHtml;
    outBlocks.forEach((b) => b.classList.add('shown'));
    cursor.style.opacity = 0;
    finished = true;
    syncControls();
  }

  function reset() {
    cancelAll();
    paused = false;
    finished = false;
    root.classList.remove('st-gap', 'st-btn');
    notes.length = 0;
    for (const t of targets) {
      t.mark.classList.remove('hover', 'selected');
      t.pin.classList.remove('landed');
      t.editor.classList.add('closed');
      t.editor.classList.remove('typing', 'press');
      t.field.textContent = '';
    }
    panel.classList.remove('on', 'has-notes');
    delete panel.dataset.n;
    rows.forEach((r) => r.classList.remove('shown'));
    setCopy(false);
    input.classList.remove('pasted', 'sent');
    paste.replaceChildren();
    paste.scrollTop = 0;
    outBlocks.forEach((b) => b.classList.remove('shown'));
    outBlocks[0].innerHTML = readHtml;
    for (const r of story.querySelectorAll('.fx-ring')) r.remove();
    cursor.style.opacity = 0;
    syncControls();
  }

  async function play() {
    try {
      await part1();
      await part2();
      await part3();
    } catch (error) {
      if (error instanceof Cancel || error?.name === 'AbortError') return; // Replay took over
      console.error(error);
    }
    showFinished();
  }

  pauseBtn.addEventListener('click', () => setPaused(!paused));
  replayBtn.addEventListener('click', () => {
    reset();
    targets[0].el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    play();
  });

  // The static page holds the finished frame; start from the beginning.
  for (const t of targets) t.field.textContent = '';
  paste.replaceChildren();
  pauseBtn.hidden = false;
  replayBtn.hidden = false;
  syncControls();
  play();
}
