// Progressive enhancements; every page also works without JavaScript.
(function () {
  function parseHours(v) {
    v = String(v || '').trim().replace(',', '.');
    if (!v) return 0;
    var m = /^(\d{1,2}):([0-5]\d)$/.exec(v);
    if (m) return Number(m[1]) + Number(m[2]) / 60;
    var n = Number(v);
    return isFinite(n) && n >= 0 ? n : NaN;
  }
  function fmt(n) { return (Math.round(n * 100) / 100).toString(); }

  document.addEventListener('submit', function (e) {
    var msg = (e.submitter && e.submitter.getAttribute('data-confirm')) || e.target.getAttribute('data-confirm');
    if (msg && !window.confirm(msg)) e.preventDefault();
  });

  document.querySelectorAll('[data-autosubmit]').forEach(function (el) {
    el.addEventListener('change', function () { if (el.value) el.form.submit(); });
  });

  document.querySelectorAll('[data-print]').forEach(function (el) {
    el.addEventListener('click', function () { window.print(); });
  });

  // Weekly grid: live row, day and week totals.
  var form = document.getElementById('weekform');
  if (!form) return;
  var table = form.querySelector('table.grid');

  function recalc() {
    var dayTotals = {}, week = 0;
    table.querySelectorAll('tbody tr').forEach(function (tr) {
      var row = 0;
      tr.querySelectorAll('input[data-day]').forEach(function (inp) {
        var h = parseHours(inp.value);
        var bad = isNaN(h) || h > 24;
        inp.setAttribute('aria-invalid', bad ? 'true' : 'false');
        inp.style.borderColor = bad ? '#b3362c' : '';
        if (!bad) { row += h; dayTotals[inp.dataset.day] = (dayTotals[inp.dataset.day] || 0) + h; }
      });
      var cell = tr.querySelector('.rowtotal');
      if (cell) cell.textContent = fmt(row);
      week += row;
    });
    table.querySelectorAll('.daytotal').forEach(function (th) {
      var t = dayTotals[th.dataset.day] || 0;
      th.textContent = fmt(t);
      th.style.color = t > 24 ? '#b3362c' : '';
    });
    document.getElementById('weektotal').textContent = fmt(week);
  }
  table.addEventListener('input', recalc);
  recalc();

  // Add a project row in place, without a page reload.
  var addForm = document.querySelector('form.addrow');
  var tpl = document.getElementById('rowtpl');
  if (addForm && tpl) {
    addForm.addEventListener('submit', function (e) {
      e.preventDefault();
      var select = addForm.querySelector('select');
      var opt = select.options[select.selectedIndex];
      if (!opt || !opt.value) return;
      var tr = tpl.content.firstElementChild.cloneNode(true);
      tr.querySelector('.proj').textContent = opt.textContent.trim();
      tr.querySelectorAll('input[data-name]').forEach(function (inp) {
        inp.name = inp.dataset.name.replace('__ID__', opt.value);
        inp.setAttribute('aria-label', opt.textContent.trim() + ', ' + inp.dataset.day);
      });
      var tbody = table.querySelector('tbody');
      var empty = tbody.querySelector('td.empty');
      if (empty) empty.parentNode.remove();
      tbody.appendChild(tr);
      opt.remove();
      select.selectedIndex = 0;
      tr.querySelector('input').focus();
      recalc();
    });
  }
})();
