/* WorkDesk browser behaviour: menus, drag and drop, pickers, in-place edits. */
(function () {
  'use strict';
  const csrf = document.body.dataset.csrf;
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => Array.from(el.querySelectorAll(s));

  async function api(url, body) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
      body: JSON.stringify(body || {}),
    });
    let data = {};
    try { data = await res.json(); } catch (e) { /* not JSON */ }
    if (!res.ok) throw new Error(data.error || 'Something went wrong. Reload the page and try again.');
    return data;
  }
  function toast(msg, type) {
    const box = $('.flashes');
    const el = document.createElement('div');
    el.className = `flash ${type || 'ok'}`;
    el.textContent = msg;
    box.appendChild(el);
    setTimeout(() => el.remove(), 5000);
  }
  const fail = (e) => toast(e.message, 'error');

  // Flash messages fade out on their own.
  $$('.flash').forEach((f) => setTimeout(() => f.remove(), 6000));
  document.addEventListener('click', (e) => {
    if (e.target.closest('.flash-x')) e.target.closest('.flash').remove();
  });

  // Only one <details> menu open at a time; clicking elsewhere closes them.
  document.addEventListener('click', (e) => {
    $$('details.menu[open], details.inline-details[open]').forEach((d) => {
      if (!d.contains(e.target)) d.removeAttribute('open');
    });
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') $$('details[open]').forEach((d) => d.removeAttribute('open'));
  });

  // Confirm destructive forms.
  document.addEventListener('submit', (e) => {
    const msg = e.target.dataset && e.target.dataset.confirm;
    if (msg && !window.confirm(msg)) e.preventDefault();
  });

  // Auto-submitting controls.
  $$('[data-autosubmit]').forEach((el) => el.addEventListener('change', () => (el.form || el.closest('form')).requestSubmit()));

  // Stars: tasks (priority) and projects (favourites).
  document.addEventListener('click', async (e) => {
    const s = e.target.closest('[data-star],[data-fav]');
    if (!s) return;
    e.preventDefault();
    e.stopPropagation();
    try {
      if (s.dataset.star) {
        const r = await api(`/api/tasks/${s.dataset.star}/priority`, { priority: !s.classList.contains('on') });
        s.classList.toggle('on', r.priority);
      } else {
        const r = await api(`/api/projects/${s.dataset.fav}/favorite`);
        s.classList.toggle('on', r.favorite);
      }
    } catch (err) { fail(err); }
  });
  $$('.star-toggle input').forEach((i) => i.addEventListener('change', () => i.nextElementSibling.classList.toggle('on', i.checked)));

  // Project status from the card.
  const STATUS = { on_track: '#16a34a', at_risk: '#f59e0b', off_track: '#ef4444', on_hold: '#3b82f6', done: '#64748b' };
  document.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-status]');
    if (!b) return;
    try {
      await api(`/api/projects/${b.dataset.project}/status`, { status: b.dataset.status });
      const dot = $(`[data-status-dot="${b.dataset.project}"]`);
      if (dot) dot.style.setProperty('--c', STATUS[b.dataset.status]);
      b.closest('details').removeAttribute('open');
    } catch (err) { fail(err); }
  });

  // Task state from cards and sub-task rows.
  const STATE_SVG = {
    in_progress: ['#94a3b8', '<circle cx="12" cy="12" r="8"/>'],
    changes_requested: ['#f97316', '<circle cx="12" cy="12" r="8"/><path d="M12 8v5M12 16h.01"/>'],
    approved: ['#16a34a', '<circle cx="12" cy="12" r="8"/><path d="M8.5 12l2.5 2.5 4.5-5"/>'],
    waiting: ['#64748b', '<circle cx="12" cy="12" r="8"/><path d="M12 8v4l2.5 1.5"/>'],
    done: ['#0d9488', '<circle cx="12" cy="12" r="8" fill="currentColor"/><path d="M8.5 12l2.5 2.5 4.5-5" stroke="#fff"/>'],
    cancelled: ['#ef4444', '<circle cx="12" cy="12" r="8" fill="currentColor"/><path d="M9 9l6 6M15 9l-6 6" stroke="#fff"/>'],
  };
  const LABEL = { in_progress: 'In Progress', changes_requested: 'Changes Requested', approved: 'Approved', waiting: 'Waiting', done: 'Done', cancelled: 'Cancelled' };
  const stateSvg = (s) => `<svg class="ic state-ic" style="color:${STATE_SVG[s][0]}" viewBox="0 0 24 24" aria-hidden="true">${STATE_SVG[s][1]}</svg>`;
  document.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-set-state]');
    if (!b) return;
    e.preventDefault();
    try {
      const r = await api(`/api/tasks/${b.dataset.task}/state`, { state: b.dataset.setState });
      const ds = r.display_state;
      $$(`[data-state-ic="${b.dataset.task}"]`).forEach((sum) => {
        const label = $(`[data-state-label="${b.dataset.task}"]`, sum);
        sum.innerHTML = stateSvg(ds) + (label ? ` <span data-state-label="${b.dataset.task}">${LABEL[ds]}</span>` : '');
        sum.title = LABEL[ds];
      });
      const card = $(`.tcard[data-id="${b.dataset.task}"]`) || b.closest('tr');
      if (card) {
        card.className = card.className.replace(/state-\w+/, `state-${ds}`);
        card.classList.toggle('closed', ds === 'done' || ds === 'cancelled');
        card.dataset.state = ds;
      }
      b.closest('details').removeAttribute('open');
      if (r.state === 'done' && document.querySelector('[data-board="tasks"]')) toast(`Marked ${LABEL[ds]}.`);
    } catch (err) { fail(err); }
  });

  // ---- Kanban: tasks ----
  const taskBoard = $('[data-board="tasks"][data-project]');
  let dragCard = null;
  let dragCol = null;
  function afterElement(container, y, sel) {
    const els = $$(`${sel}:not(.dragging)`, container);
    let best = null;
    let bestOff = Number.NEGATIVE_INFINITY;
    for (const el of els) {
      const box = el.getBoundingClientRect();
      const off = y - box.top - box.height / 2;
      if (off < 0 && off > bestOff) { bestOff = off; best = el; }
    }
    return best;
  }
  function refreshCounts(board) {
    $$('.col', board).forEach((col) => {
      const c = $('.col-head .count', col);
      const body = $('.col-body', col);
      if (c && body) c.textContent = $$('.tcard, .pcard', body).length;
    });
  }
  if (taskBoard) {
    const project = taskBoard.dataset.project;
    taskBoard.addEventListener('dragstart', (e) => {
      const card = e.target.closest('.tcard[draggable]');
      const head = e.target.closest('.col-head[draggable]');
      if (card) {
        dragCard = card;
        card.classList.add('dragging');
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', card.dataset.id);
      } else if (head) {
        dragCol = head.closest('.col');
        dragCol.classList.add('drag-col');
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', 'col');
      }
    });
    taskBoard.addEventListener('dragend', () => {
      if (dragCard) dragCard.classList.remove('dragging');
      if (dragCol) dragCol.classList.remove('drag-col');
      $$('.col-body.over', taskBoard).forEach((b) => b.classList.remove('over'));
      dragCard = null;
      dragCol = null;
    });
    taskBoard.addEventListener('dragover', (e) => {
      if (dragCard) {
        const body = e.target.closest('.col-body');
        if (!body) return;
        e.preventDefault();
        $$('.col-body.over', taskBoard).forEach((b) => b !== body && b.classList.remove('over'));
        body.classList.add('over');
        const after = afterElement(body, e.clientY, '.tcard');
        if (after) body.insertBefore(dragCard, after); else body.appendChild(dragCard);
      } else if (dragCol) {
        const col = e.target.closest('.col[data-stage-drag]');
        if (!col || col === dragCol) return;
        e.preventDefault();
        const box = col.getBoundingClientRect();
        taskBoard.insertBefore(dragCol, e.clientX < box.left + box.width / 2 ? col : col.nextSibling);
      }
    });
    taskBoard.addEventListener('drop', async (e) => {
      e.preventDefault();
      if (dragCard) {
        const card = dragCard;
        const body = card.closest('.col-body');
        const col = body.closest('.col');
        body.classList.remove('over');
        refreshCounts(taskBoard);
        try {
          await api(`/api/tasks/${card.dataset.id}/move`, { stage_id: col.dataset.stage, order: $$('.tcard', body).map((c) => c.dataset.id) });
        } catch (err) { fail(err); }
      } else if (dragCol) {
        try {
          await api(`/api/projects/${project}/stages/order`, { order: $$('.col[data-stage-drag]', taskBoard).map((c) => c.dataset.stage) });
        } catch (err) { fail(err); }
      }
    });

    taskBoard.addEventListener('click', async (e) => {
      const q = e.target.closest('[data-quick]');
      if (q) {
        const form = $(`[data-quick-form="${q.dataset.quick}"]`);
        form.hidden = !form.hidden;
        if (!form.hidden) $('input[name=name]', form).focus();
        return;
      }
      const fold = e.target.closest('[data-fold],[data-unfold]');
      if (fold) {
        try {
          await api(`/api/stages/${fold.dataset.fold || fold.dataset.unfold}`, { fold: Boolean(fold.dataset.fold) });
          location.reload();
        } catch (err) { fail(err); }
        return;
      }
      const ren = e.target.closest('[data-rename-btn]');
      if (ren) { startRename($(`h3[data-rename="${ren.dataset.renameBtn}"]`)); ren.closest('details').removeAttribute('open'); return; }
      const del = e.target.closest('[data-del-stage]');
      if (del) {
        if (!window.confirm('Delete this stage?')) return;
        try {
          await api(`/api/stages/${del.dataset.delStage}/delete`);
          del.closest('.col').remove();
        } catch (err) { fail(err); }
        return;
      }
      const seg = e.target.closest('[data-filter-state]');
      if (seg) {
        const col = seg.closest('.col');
        const on = col.dataset.only === seg.dataset.filterState;
        col.dataset.only = on ? '' : seg.dataset.filterState;
        col.classList.toggle('state-filtered', !on);
        $$('.tcard', col).forEach((c) => c.classList.toggle('match', c.dataset.state === seg.dataset.filterState));
        $$('[data-filter-state]', col).forEach((s) => { s.style.opacity = on || s === seg ? '1' : '.35'; });
      }
    });
    taskBoard.addEventListener('dblclick', (e) => {
      const h = e.target.closest('h3[data-rename]');
      if (h && h.dataset.rename) startRename(h);
    });
    function startRename(h) {
      if (!h) return;
      const old = h.textContent;
      const input = document.createElement('input');
      input.value = old;
      input.maxLength = 100;
      h.replaceWith(input);
      input.focus();
      input.select();
      let done = false;
      const finish = async (save) => {
        if (done) return;
        done = true;
        const name = input.value.trim();
        if (save && name && name !== old) {
          try { await api(`/api/stages/${h.dataset.rename}`, { name }); h.textContent = name; } catch (err) { fail(err); }
        }
        input.replaceWith(h);
      };
      input.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') { ev.preventDefault(); finish(true); }
        if (ev.key === 'Escape') finish(false);
      });
      input.addEventListener('blur', () => finish(true));
    }
    const add = $('[data-add-stage]', taskBoard);
    if (add) {
      add.addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          await api(`/api/projects/${add.dataset.addStage}/stages`, { name: add.elements.name.value });
          location.reload();
        } catch (err) { fail(err); }
      });
    }
    $$('form.quick input[name=name]', taskBoard).forEach((i) => i.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') i.form.hidden = true;
    }));
  }

  // ---- Kanban: projects ----
  const projBoard = $('.board[data-board="projects"]');
  if (projBoard) {
    let dragP = null;
    projBoard.addEventListener('dragstart', (e) => {
      const c = e.target.closest('.pcard[draggable=true]');
      if (!c) return;
      dragP = c;
      c.classList.add('dragging');
      e.dataTransfer.setData('text/plain', c.dataset.id);
    });
    projBoard.addEventListener('dragend', () => { if (dragP) dragP.classList.remove('dragging'); dragP = null; $$('.over', projBoard).forEach((b) => b.classList.remove('over')); });
    projBoard.addEventListener('dragover', (e) => {
      const body = e.target.closest('.col-body');
      if (!dragP || !body) return;
      e.preventDefault();
      $$('.col-body.over', projBoard).forEach((b) => b !== body && b.classList.remove('over'));
      body.classList.add('over');
      const after = afterElement(body, e.clientY, '.pcard');
      if (after) body.insertBefore(dragP, after); else body.appendChild(dragP);
    });
    projBoard.addEventListener('drop', async (e) => {
      if (!dragP) return;
      e.preventDefault();
      const body = dragP.closest('.col-body');
      body.classList.remove('over');
      refreshCounts(projBoard);
      try {
        await api(`/api/projects/${dragP.dataset.id}/move`, { stage_id: body.closest('.col').dataset.stage, order: $$('.pcard', body).map((c) => c.dataset.id) });
      } catch (err) { fail(err); }
    });
  }

  // ---- Calendar: drag a task to another day ----
  const cal = $('.calendar');
  if (cal) {
    let dragT = null;
    cal.addEventListener('dragstart', (e) => { dragT = e.target.closest('.cal-task'); if (dragT) e.dataTransfer.setData('text/plain', dragT.dataset.id); });
    cal.addEventListener('dragover', (e) => {
      const day = e.target.closest('.cal-day');
      if (!dragT || !day) return;
      e.preventDefault();
      $$('.cal-day.over', cal).forEach((d) => d !== day && d.classList.remove('over'));
      day.classList.add('over');
    });
    cal.addEventListener('drop', async (e) => {
      const day = e.target.closest('.cal-day');
      if (!dragT || !day) return;
      e.preventDefault();
      day.classList.remove('over');
      day.appendChild(dragT);
      try { await api(`/api/tasks/${dragT.dataset.id}/deadline`, { deadline: day.dataset.day }); } catch (err) { fail(err); }
      dragT = null;
    });
  }

  // ---- List view: row click and group collapse ----
  document.addEventListener('click', (e) => {
    const g = e.target.closest('[data-toggle-group]');
    if (g) { g.closest('tbody').classList.toggle('collapsed'); return; }
    const row = e.target.closest('tr[data-href]');
    if (row && !e.target.closest('a,button,input,select,details')) location.href = row.dataset.href;
  });

  // ---- Task form ----
  $$('[data-tab]').forEach((b) => b.addEventListener('click', () => {
    $$('[data-tab]').forEach((x) => x.classList.toggle('on', x === b));
    $$('[data-panel]').forEach((p) => { p.hidden = p.dataset.panel !== b.dataset.tab; });
    const u = new URL(location.href);
    if (b.dataset.tab === 'description') u.searchParams.delete('tab'); else u.searchParams.set('tab', b.dataset.tab);
    history.replaceState(null, '', u);
  }));
  const editDesc = $('[data-edit-desc]');
  if (editDesc) {
    editDesc.addEventListener('click', () => {
      const ta = $('textarea.desc-edit');
      ta.hidden = false;
      ta.disabled = false;
      ta.focus();
      $('.desc-view').hidden = true;
      editDesc.hidden = true;
    });
  }
  const descView = $('.desc-view');
  if (descView) {
    descView.addEventListener('change', async (e) => {
      const box = e.target.closest('input[data-line]');
      if (!box) return;
      try {
        await api(`/api/tasks/${descView.dataset.task}/checklist`, { line: Number(box.dataset.line), checked: box.checked });
        box.closest('li').classList.toggle('done', box.checked);
        const ta = $('textarea.desc-edit');
        const lines = ta.value.split(/\r?\n/);
        const n = Number(box.dataset.line);
        lines[n] = lines[n].replace(/\[( |x|X)\]/, box.checked ? '[x]' : '[ ]');
        ta.value = lines.join('\n');
      } catch (err) { box.checked = !box.checked; fail(err); }
    });
  }
  $$('[data-shows]').forEach((c) => {
    const target = $(c.dataset.shows);
    c.addEventListener('change', () => { target.hidden = !c.checked; });
  });
  $$('.stagebar input').forEach((r) => r.addEventListener('change', () => {
    $$('.stagebar label').forEach((l) => l.classList.toggle('on', l.contains(r) && r.checked));
  }));
  const stateSel = $('.state-select select');
  if (stateSel) stateSel.addEventListener('change', () => { $('.state-select svg').outerHTML = stateSvg(stateSel.value); });

  // Chatter composers.
  $$('[data-composer]').forEach((b) => b.addEventListener('click', () => {
    const form = $(`[data-composer-form="${b.dataset.composer}"]`);
    const show = form.hidden;
    $$('[data-composer-form]').forEach((f) => { f.hidden = true; });
    form.hidden = !show;
    if (show) { const f = $('textarea, select', form); if (f) f.focus(); }
  }));
  const actType = $('[data-activity-type]');
  if (actType) {
    actType.addEventListener('change', () => {
      const days = Number(actType.selectedOptions[0].dataset.days || 0);
      const d = new Date();
      d.setDate(d.getDate() + days);
      const pad = (x) => String(x).padStart(2, '0');
      $('[data-due]').value = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    });
  }
  if (location.hash === '#chatter' && $('#chatter')) $('#chatter').scrollIntoView({ block: 'start' });

  // Project update progress slider label.
  $$('input[type=range][name=progress]').forEach((r) => {
    const out = $('output[data-for=progress]');
    r.addEventListener('input', () => { out.textContent = `${r.value}%`; });
  });
  $$('[data-copy-btn]').forEach((b) => b.addEventListener('click', async () => {
    const input = $('[data-copy]');
    input.select();
    try { await navigator.clipboard.writeText(input.value); b.textContent = 'Copied'; } catch (e) { document.execCommand('copy'); }
  }));

  // ---- Running timer clocks ----
  const clocks = $$('[data-elapsed]');
  if (clocks.length) {
    const tick = () => clocks.forEach((c) => {
      const s = Math.max(0, Math.floor((Date.now() - Number(c.dataset.elapsed)) / 1000));
      const p = (x) => String(x).padStart(2, '0');
      c.textContent = `${p(Math.floor(s / 3600))}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}`;
    });
    tick();
    setInterval(tick, 1000);
  }

  // ---- Stage: ask for a rating ----
  document.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-rating-stage]');
    if (!b) return;
    try {
      await api(`/api/stages/${b.dataset.ratingStage}`, { rating_request: !b.dataset.on });
      location.reload();
    } catch (err) { fail(err); }
  });

  // ---- Show fields depending on a select (automation rules) ----
  $$('[data-rule-form]').forEach((form) => {
    const sync = () => {
      const vals = {};
      $$('[data-switch]', form).forEach((s) => { vals[s.dataset.switch] = s.value; });
      $$('[data-when]', form).forEach((el) => {
        el.hidden = !el.dataset.when.split(' ').some((cond) => { const [k, v] = cond.split('='); return vals[k] === v; });
      });
    };
    form.addEventListener('change', sync);
    sync();
  });

  // ---- Select all for validation ----
  const all = $('[data-check-all]');
  if (all) {
    all.addEventListener('change', () => $$('input[name=ids], [data-check-group]').forEach((c) => { c.checked = all.checked; }));
    $$('[data-check-group]').forEach((g) => g.addEventListener('change', () => {
      $$('input[name=ids]', g.closest('table')).forEach((c) => { c.checked = g.checked; });
    }));
  }

  // ---- Picker: multi-select with chips, search and "create" ----
  $$('select[multiple][data-picker]').forEach((sel) => {
    sel.hidden = true;
    const wrap = document.createElement('div');
    wrap.className = 'picker';
    const input = document.createElement('input');
    input.placeholder = 'Add…';
    input.setAttribute('aria-label', 'Search');
    const list = document.createElement('div');
    list.className = 'picker-list';
    list.hidden = true;
    sel.after(wrap);
    let hl = 0;
    const initials = (opt) => opt.dataset.avatar;
    function render() {
      $$('.chip', wrap).forEach((c) => c.remove());
      Array.from(sel.selectedOptions).forEach((o) => {
        const chip = document.createElement('span');
        chip.className = `chip${initials(o) ? ' person' : ''}`;
        chip.style.setProperty('--c', o.dataset.color || '#64748b');
        if (initials(o)) {
          const av = document.createElement('span');
          av.className = 'avatar';
          av.style.background = o.dataset.color;
          av.textContent = initials(o);
          chip.appendChild(av);
        }
        chip.appendChild(document.createTextNode(o.textContent));
        const x = document.createElement('button');
        x.type = 'button';
        x.textContent = '×';
        x.setAttribute('aria-label', `Remove ${o.textContent}`);
        x.addEventListener('click', (e) => { e.stopPropagation(); o.selected = false; render(); });
        chip.appendChild(x);
        wrap.insertBefore(chip, input);
      });
    }
    function options() {
      const q = input.value.trim().toLowerCase();
      const items = Array.from(sel.options).filter((o) => !o.selected && o.textContent.toLowerCase().includes(q));
      list.innerHTML = '';
      items.slice(0, 50).forEach((o, i) => {
        const d = document.createElement('div');
        d.textContent = o.textContent;
        if (i === hl) d.className = 'hl';
        d.addEventListener('mousedown', (e) => { e.preventDefault(); o.selected = true; input.value = ''; render(); options(); });
        list.appendChild(d);
      });
      const exact = Array.from(sel.options).some((o) => o.textContent.toLowerCase() === q);
      if (sel.dataset.create && q && !exact) {
        const d = document.createElement('div');
        d.className = `create${items.length === 0 && hl === 0 ? ' hl' : ''}`;
        d.textContent = `Create “${input.value.trim()}”`;
        d.addEventListener('mousedown', (e) => { e.preventDefault(); create(); });
        list.appendChild(d);
      }
      list.hidden = list.children.length === 0;
    }
    function create() {
      const name = input.value.trim();
      if (!name) return;
      const o = new Option(name, `new:${name}`, true, true);
      o.dataset.color = '#0d9488';
      sel.appendChild(o);
      input.value = '';
      render();
      options();
    }
    input.addEventListener('focus', () => { hl = 0; options(); });
    input.addEventListener('blur', () => { list.hidden = true; });
    input.addEventListener('input', () => { hl = 0; options(); });
    input.addEventListener('keydown', (e) => {
      const n = list.children.length;
      if (e.key === 'ArrowDown') { e.preventDefault(); hl = Math.min(n - 1, hl + 1); options(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); hl = Math.max(0, hl - 1); options(); }
      else if (e.key === 'Enter') {
        e.preventDefault();
        const el = list.children[hl];
        if (el) el.dispatchEvent(new MouseEvent('mousedown'));
      } else if (e.key === 'Backspace' && !input.value) {
        const last = Array.from(sel.selectedOptions).pop();
        if (last) { last.selected = false; render(); options(); }
      }
    });
    wrap.addEventListener('click', () => input.focus());
    wrap.appendChild(input);
    wrap.appendChild(list);
    render();
  });
})();
