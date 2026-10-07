// Poke UI site: the demo video's play/pause control, and a small page demo that builds Poke UI's markdown from
// elements on this page. The demo is a copy of the extension's capture and format code (content.js), not the extension.

const still = matchMedia('(prefers-reduced-motion: reduce)');

// ---------- video ----------
// Autoplay unless the visitor prefers reduced motion; then it waits on its poster behind a play button.
// Either way there is a visible way to stop it.
{
  const video = document.getElementById('demo');
  const caption = video.closest('figure').querySelector('figcaption');
  const ICON_PLAY = '<svg viewBox="0 0 14 14" aria-hidden="true"><path d="M3 1.5v11l9.5-5.5z"/></svg>';
  const ICON_PAUSE = '<svg viewBox="0 0 14 14" aria-hidden="true"><path d="M3 1.5h3v11H3zM8 1.5h3v11H8z"/></svg>';
  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'quiet';
  const sync = () => {
    toggle.innerHTML = video.paused ? ICON_PLAY + 'Play' : ICON_PAUSE + 'Pause';
  };
  toggle.addEventListener('click', () => (video.paused ? video.play() : video.pause()));
  video.addEventListener('play', sync);
  video.addEventListener('pause', sync);
  video.controls = false;

  if (still.matches) {
    const play = document.createElement('button');
    play.type = 'button';
    play.className = 'play';
    play.innerHTML = ICON_PLAY + 'Play demo';
    play.addEventListener('click', () => {
      play.remove();
      caption.append(toggle);
      video.play();
      toggle.focus();
    });
    video.after(play);
  } else {
    caption.append(toggle);
    video.play().catch(() => {}); // autoplay refused: the button offers Play
  }
  sync();
}

// ---------- page demo ----------
{
  // Same capture and markdown as content.js.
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
      el,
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

  const stage = document.getElementById('stage');
  const md = document.getElementById('md');
  const status = document.getElementById('md-status');
  const copyBtn = document.getElementById('md-copy');
  const resetBtn = document.getElementById('md-reset');
  const targets = [...document.querySelectorAll('#fields > div')];
  let editor = null; // { el, target, index }
  let fresh = -1;

  // Note 1 is the editable note on the headline; the visitor's notes follow it, as they would on a real page.
  // It is not the demo editor below: that one is transient, this one stays open until the visitor closes it.
  const h1 = document.querySelector('#mark-1 h1');
  const heroPin = document.getElementById('pin-1');
  const heroEditor = document.getElementById('note-editor-1');
  const heroInput = document.getElementById('note-1');
  const notes = [makeNote(h1, heroInput.value.trim())];
  const heroSel = heroEditor.querySelector('.sel');
  heroSel.textContent = notes[0].selector.split(' > ').pop();
  heroSel.title = notes[0].selector;
  heroInput.removeAttribute('readonly');

  function setHeroOpen(open, focus = true) {
    if (!open && heroEditor.contains(document.activeElement)) heroPin.focus(); // before it turns hidden
    heroEditor.classList.toggle('closed', !open);
    heroPin.setAttribute('aria-expanded', String(open));
    heroInput.value = notes[0].text; // unsaved text is discarded, so the closed editor never holds extra lines
    if (!open || !focus) return;
    heroInput.focus();
    heroInput.setSelectionRange(heroInput.value.length, heroInput.value.length);
  }
  heroInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      const text = heroInput.value.trim();
      if (!text) return; // like the extension: an empty note isn't saved
      notes[0] = { ...notes[0], text };
      fresh = 0;
      renderMarkdown();
      status.textContent = 'Note 1 saved. Annotation 1 is in the markdown.';
      setHeroOpen(false);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setHeroOpen(false);
      status.textContent = 'Note cancelled.';
    }
  });
  heroPin.addEventListener('click', () => setHeroOpen(heroEditor.classList.contains('closed')));

  // ---------- hero intro ----------
  // On load the hero plays a mock of the extension on the headline: a drawn cursor, the hover box, a click, the note
  // typing itself, Enter, then a click on the pin that reopens the note. It drives the same pin, box and editor the
  // visitor gets afterwards, and they stay locked until it ends. The page's inline head script sets `hero-pending` (motion
  // allowed, no #hash); the guard CSS hides the note until this runs.
  const root = document.documentElement;
  const hero = document.querySelector('.hero');
  const marked = h1.parentElement;
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  async function playHeroIntro() {
    if (!root.classList.contains('hero-pending')) return;
    const r0 = h1.getBoundingClientRect();
    if (r0.bottom <= 0 || r0.top >= innerHeight) { // not on screen (restored scroll): nobody would see it
      root.classList.remove('hero-pending');
      return;
    }

    // Start state. The editor keeps its final height throughout, so nothing below it moves.
    const text = notes[0].text;
    heroInput.style.minHeight = heroInput.offsetHeight + 'px';
    heroInput.value = '';
    heroEditor.classList.add('closed');
    heroPin.setAttribute('aria-expanded', 'false');
    heroPin.inert = heroEditor.inert = true;
    hero.classList.add('fx');
    root.classList.remove('hero-pending');

    const cursor = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    cursor.setAttribute('class', 'fx-cursor');
    cursor.setAttribute('width', '26');
    cursor.setAttribute('height', '26');
    cursor.setAttribute('viewBox', '0 0 24 24');
    cursor.setAttribute('aria-hidden', 'true');
    cursor.innerHTML = '<path d="M5 3l14 7.5-6 1.8-2.4 6.2z" fill="#2a241e" stroke="#f7f2e8" stroke-width="1.5" stroke-linejoin="round"/>';
    hero.append(cursor);

    // Points are viewport coordinates; the cursor and rings live in the hero, which scrolls with the page.
    const local = ([x, y]) => { const h = hero.getBoundingClientRect(); return [x - h.left, y - h.top]; };
    const place = (p) => { const [x, y] = local(p); return `translate(${x - 5.4}px, ${y - 3.25}px)`; }; // the arrow's tip is at (5.4, 3.25)
    let pos = [r0.right - r0.width * 0.1, r0.bottom + 180];
    cursor.style.transform = place(pos);
    const glide = (to, ms) => {
      const done = cursor.animate([{ transform: place(pos) }, { transform: place(to) }], { duration: ms, easing: 'cubic-bezier(.45, 0, .2, 1)', fill: 'forwards' }).finished;
      pos = to;
      return done;
    };
    const click = (p) => {
      const [x, y] = local(p);
      const ring = document.createElement('span');
      ring.className = 'fx-ring';
      ring.style.left = x + 'px';
      ring.style.top = y + 'px';
      ring.addEventListener('animationend', () => ring.remove());
      hero.append(ring);
    };
    const fadeIn = (el, ms = 120) => el.animate({ opacity: [0, 1] }, { duration: ms, easing: 'cubic-bezier(.2, 0, 0, 1)' });

    try {
      while (document.hidden) await new Promise((resolve) => document.addEventListener('visibilitychange', resolve, { once: true }));
      cursor.animate({ opacity: [0, 1] }, { duration: 200, fill: 'forwards' });
      await sleep(500);

      // The cursor reaches the headline and the extension's hover box appears.
      const r = h1.getBoundingClientRect();
      const over = [r.left + Math.min(r.width * 0.42, 380), r.top + r.height * 0.5];
      await glide(over, 900);
      marked.classList.add('hover');
      await sleep(450);

      // Click: the box is selected and the editor opens on an empty note.
      click(over);
      marked.classList.remove('hover');
      heroPin.setAttribute('aria-expanded', 'true');
      heroEditor.classList.remove('closed');
      heroEditor.classList.add('typing');
      fadeIn(heroEditor);
      await sleep(500);

      for (let i = 1; i <= text.length; i++) {
        heroInput.value = text.slice(0, i);
        await sleep(22 + ((i * 37) % 23));
      }
      heroEditor.classList.remove('typing');
      await sleep(350);

      // Enter: the editor closes and the pin lands on the headline.
      heroEditor.classList.add('press');
      await sleep(180);
      heroEditor.classList.remove('press');
      setHeroOpen(false);
      heroPin.classList.add('landed');
      heroPin.animate({ opacity: [0, 1], transform: ['scale(.6)', 'scale(1)'] }, { duration: 200, easing: 'cubic-bezier(.2, 0, 0, 1)' });
      await sleep(800);

      // A click on the pin reopens the note.
      const p = heroPin.getBoundingClientRect();
      const onPin = [p.left + p.width / 2, p.top + p.height / 2];
      await glide(onPin, 650);
      await sleep(120);
      click(onPin);
      setHeroOpen(true, false);
      fadeIn(heroEditor);
      await sleep(650);
      await cursor.animate({ opacity: [1, 0] }, { duration: 300, fill: 'forwards' }).finished;
    } finally {
      cursor.remove();
      for (const ring of hero.querySelectorAll('.fx-ring')) ring.remove();
      marked.classList.remove('hover');
      heroEditor.classList.remove('typing', 'press');
      heroPin.classList.remove('landed');
      hero.classList.remove('fx');
      heroInput.style.minHeight = '';
      setHeroOpen(true, false); // whatever happened, the note ends open and editable
      heroPin.inert = heroEditor.inert = false;
    }
  }

  document.documentElement.classList.add('demo-on');
  document.getElementById('try-hint').hidden = false;
  document.getElementById('output-foot').hidden = false;
  md.setAttribute('aria-label', 'Markdown for the notes on this page');
  for (const t of targets) {
    t.tabIndex = 0;
    t.setAttribute('aria-describedby', 'try-hint');
  }

  const hl = document.createElement('div');
  hl.className = 'dhl';
  hl.hidden = true;
  stage.append(hl);

  const box = (el) => {
    const s = stage.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    return { left: r.left - s.left, top: r.top - s.top, width: r.width, height: r.height, bottom: r.bottom - s.top };
  };
  function highlight(el) {
    hl.hidden = !el;
    if (!el) return;
    const b = box(el);
    Object.assign(hl.style, { left: b.left + 'px', top: b.top + 'px', width: b.width + 'px', height: b.height + 'px' });
  }

  // ---------- markdown view ----------
  function line(text) {
    const frag = document.createDocumentFragment();
    const key = text.match(/^- [^:]+:/);
    if (/^#/.test(text)) frag.append(span('h', text));
    else if (/^`{3,}/.test(text)) frag.append(span('f', text));
    else if (key) frag.append(span('k', key[0]), text.slice(key[0].length));
    else frag.append(text);
    frag.append('\n');
    return frag;
  }
  function span(cls, text) {
    const s = document.createElement('span');
    s.className = cls;
    s.textContent = text;
    return s;
  }
  function renderMarkdown() {
    const out = document.createDocumentFragment();
    out.append(line('# Annotations'), line(''));
    notes.forEach((n, i) => {
      const block = document.createElement('span');
      block.className = 'block' + (i === fresh ? ' fresh' : '');
      const lines = formatNote(n, i).split('\n');
      if (i < notes.length - 1) lines.push(''); // formatAll joins notes with a newline
      lines.pop();
      for (const l of lines) block.append(line(l));
      out.append(block);
    });
    md.replaceChildren(out);
    // formatAll() and the view must agree; the copy button uses formatAll().
    if (fresh >= 0) {
      const el = md.querySelectorAll('.block')[fresh];
      md.scrollTo({ top: el.offsetTop - 12, behavior: still.matches ? 'auto' : 'smooth' });
    }
    resetBtn.disabled = notes.length < 2;
  }

  // ---------- pins ----------
  const pins = [];
  function renderPins() {
    for (const p of pins.splice(0)) p.remove();
    notes.forEach((n, i) => {
      if (!stage.contains(n.el)) return; // note 1's pin is the headline's own
      const pin = document.createElement('button');
      pin.type = 'button';
      pin.className = 'dpin';
      pin.textContent = String(i + 1);
      pin.setAttribute('aria-label', `Note ${i + 1}`);
      pin.setAttribute('aria-expanded', String(editor?.index === i));
      pin.addEventListener('click', () => openEditor(n.el, i));
      stage.append(pin);
      pins.push(pin);
    });
    placePins();
  }
  function placePins() {
    for (const pin of pins) {
      const n = notes[Number(pin.textContent) - 1];
      const b = box(n.el);
      pin.style.left = b.left - pin.offsetWidth + 3 + 'px';
      pin.style.top = b.top - 19 + 'px';
    }
  }

  // ---------- editor ----------
  const indexOfTarget = (el) => notes.findIndex((n) => n.el === el);
  function openEditor(target, index = indexOfTarget(target)) {
    closeEditor(false);
    const existing = index >= 0 ? notes[index] : null;
    const num = existing ? index + 1 : notes.length + 1;
    const selector = existing ? existing.selector : uniqueSelector(target);

    const el = document.createElement('div');
    el.className = 'editor';
    el.setAttribute('role', 'group');
    el.setAttribute('aria-label', `Note ${num}`);
    el.innerHTML = '<div class="meta"><span class="num"></span><span class="sel"></span></div>'
      + '<div class="field"><textarea rows="1" aria-label="Note" placeholder="Note" autocomplete="off"></textarea>'
      + '<span class="enter-hint" aria-hidden="true" title="Enter to save"><svg viewBox="0 0 24 24"><path d="M9 10l-5 5 5 5M20 4v7a4 4 0 0 1-4 4H4"/></svg></span></div>';
    el.querySelector('.num').textContent = String(num);
    const sel = el.querySelector('.sel');
    sel.textContent = selector.split(' > ').pop();
    sel.title = selector;
    const input = el.querySelector('textarea');
    input.value = existing ? existing.text : '';
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        save(input.value.trim());
      } else if (e.key === 'Escape') {
        e.preventDefault();
        closeEditor(true);
        status.textContent = 'Note cancelled.';
      }
    });
    el.addEventListener('focusout', (e) => {
      if (editor?.el === el && !el.contains(e.relatedTarget) && e.relatedTarget) closeEditor(false);
    });

    editor = { el, target, index };
    stage.append(el);
    highlight(target);
    placeEditor();
    for (const p of pins) p.setAttribute('aria-expanded', String(Number(p.textContent) - 1 === index));
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }
  function placeEditor() {
    if (!editor) return;
    const b = box(editor.target);
    const w = editor.el.offsetWidth;
    editor.el.style.left = Math.max(0, Math.min(b.left, stage.clientWidth - w)) + 'px';
    editor.el.style.top = b.bottom + 8 + 'px';
  }
  function closeEditor(refocus) {
    if (!editor) return;
    const { el, target } = editor;
    editor = null;
    el.remove();
    highlight(null);
    for (const p of pins) p.setAttribute('aria-expanded', 'false');
    if (refocus) target.focus({ preventScroll: true });
  }
  function save(text) {
    if (!text) return; // like the extension: an empty note isn't saved
    const { target, index } = editor;
    if (index >= 0) {
      notes[index] = { ...notes[index], text };
      fresh = index;
    } else {
      notes.push(makeNote(target, text));
      fresh = notes.length - 1;
    }
    closeEditor(true);
    renderPins();
    renderMarkdown();
    status.textContent = `Note ${fresh + 1} saved. Annotation ${fresh + 1} is in the markdown.`;
  }

  // ---------- events ----------
  for (const t of targets) {
    t.addEventListener('click', () => openEditor(t));
    t.addEventListener('keydown', (e) => {
      if (e.target !== t || (e.key !== 'Enter' && e.key !== ' ')) return;
      e.preventDefault();
      openEditor(t);
    });
    t.addEventListener('pointerenter', () => { if (!editor) highlight(t); });
    t.addEventListener('pointerleave', () => { if (!editor) highlight(null); });
    t.addEventListener('focus', () => { if (!editor) highlight(t); });
    t.addEventListener('blur', () => { if (!editor) highlight(null); });
  }
  document.addEventListener('pointerdown', (e) => {
    if (editor && !editor.el.contains(e.target) && !targets.some((t) => t.contains(e.target)) && !pins.includes(e.target)) closeEditor(false);
  });

  copyBtn.addEventListener('click', async () => {
    let label = 'Copied';
    try { await navigator.clipboard.writeText(formatAll(notes)); } catch { label = 'Copy failed'; }
    copyBtn.textContent = label;
    status.textContent = label === 'Copied' ? 'Markdown copied.' : 'The browser blocked the clipboard.';
    setTimeout(() => { copyBtn.textContent = 'Copy markdown'; }, 1200);
  });
  resetBtn.addEventListener('click', () => {
    closeEditor(false);
    notes.splice(1);
    fresh = -1;
    renderPins();
    renderMarkdown();
    md.scrollTo({ top: 0 });
    status.textContent = 'Your notes were cleared.';
    targets[0].focus();
  });

  new ResizeObserver(() => {
    placePins();
    placeEditor();
    if (editor) highlight(editor.target);
  }).observe(stage);

  renderMarkdown();
  playHeroIntro();
}
