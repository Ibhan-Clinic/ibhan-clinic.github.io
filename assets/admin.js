/* Admin view: shown only when the server says the signed-in account is an admin.
   The server checks the admin list on every call; hiding or showing this UI is only cosmetic. */
(function () {
  'use strict';
  var app = window.IbhanApp;
  if (!app) return;
  var t = app.t, h = app.h, clear = app.clear;
  // pending = which button/slot was clicked, so it can show a spinner until the server answers.
  // page: which 3 working days the Slots tab shows (0 = the booking window, -1 older, 1 newer).
  var st = { data: null, tab: 'slots', page: 0, busy: false, pending: '', polling: false, filter: 'all', from: '', to: '' };
  var detail = null; // the booked / on-hold slot whose details box is open: { date, time, opener }
  // Prescription chosen in the details box but not sent yet: { id, name, mimeType, data, size, preview, preparing, error, sendError }
  var rx = null;
  var rxSentFor = ''; // booking that just got its prescription (shows the success line)
  var RX_MAX = 5 * 1024 * 1024;
  // "Ask extra payment" form open in the details box: { id: bookingId, amount, reason, error }
  var xForm = null;
  var XBADGE = { REQUESTED: 's-HOLD', CHECKING: 's-PENDING', PAID: 's-CONFIRMED' };

  function $(id) { return document.getElementById(id); }
  function section() { return $('admin'); }
  function root() { return $('adminApp'); }

  // Returns the first data load, so the page's loading screen can wait for it.
  app.startAdmin = function () {
    section().hidden = !!app.state.patientView;
    var first = load();
    if (location.hash === '#admin') setTimeout(function () { section().scrollIntoView({ behavior: 'smooth' }); }, 300);
    return first;
  };
  app.onSignOut = function () { st.data = null; st.page = 0; closeDetail(); section().hidden = true; };
  app.renderAdmin = render;

  function load() {
    st.busy = true; st.pending = ''; render();
    return app.api('admin', { page: st.page }, true).then(function (d) { st.busy = false; st.data = d; render(); },
      function (e) { st.busy = false; app.toast(app.errText(e)); render(); });
  }

  // "Older slots" / "Newer slots": the server sends the slot grid for that page.
  // quiet: leave the keyboard focus where it is (the hero button, which also scrolls the page itself).
  // Returns a promise that resolves to true once the page is drawn (null when another action is running).
  function goPage(delta, key, quiet) {
    if (st.busy) return null;
    var page = st.page + delta;
    st.busy = true; st.pending = 'page:' + key; render();
    return app.api('admin', { page: page }, true).then(function (d) {
      st.busy = false; st.pending = ''; st.page = page; st.data = d; render();
      if (quiet) return true;
      // Keep keyboard focus on the pager (on the other button once this end is reached).
      var b = root() && (root().querySelector('[data-pager="' + key + '"]:not(:disabled)') || root().querySelector('[data-pager]:not(:disabled)'));
      if (b) b.focus();
      return true;
    }, function (e) { st.busy = false; st.pending = ''; app.toast(app.errText(e)); render(); return false; });
  }
  // Hero button "Check today's slots": the Slots tab on the booking window (today and the next 2 working
  // days). Resolves to true when that page had to be fetched first.
  app.showTodaySlots = function () {
    st.tab = 'slots';
    var fetching = st.page !== 0 ? goPage(-st.page, 'aToday', true) : null;
    if (fetching) return fetching;
    render();
    return Promise.resolve(false);
  };

  // Called every few seconds by app.js while the admin view is on screen. The server answers
  // "unchanged" unless something happened, so this is cheap. Skipped while the admin is typing
  // in a field or pressing a button, and tried again on the next check.
  app.pollAdmin = function () {
    if (!st.data || st.busy || st.polling || rx || xForm || section().hidden) return;
    st.polling = true;
    var page = st.page;
    app.api('admin', { since: st.data.version, page: page }, true).then(function (d) {
      st.polling = false;
      if (d.unchanged || page !== st.page || st.busy || typingInAdmin() || app.isPointerDown()) return;
      st.data = d;
      render();
    }, function () { st.polling = false; });
  };
  function typingInAdmin() {
    var ae = document.activeElement, el = root(), dlg = $('slotDetail');
    if (!ae || !/^(INPUT|SELECT|TEXTAREA)$/.test(ae.tagName)) return false;
    return !!((el && el.contains(ae)) || (dlg && dlg.contains(ae)));
  }

  // opts: { ok: message shown instead of "Done.", done: function run after success }
  function act(action, payload, ask, key, opts) {
    if (st.busy) return;
    if (ask && !window.confirm(ask)) return;
    st.busy = true; st.pending = key || action; render();
    var body = { page: st.page }; // the answer then carries the slot grid of the page on screen
    Object.keys(payload || {}).forEach(function (k) { body[k] = payload[k]; });
    app.api(action, body, true).then(function (d) {
      st.busy = false; st.pending = ''; st.data = d;
      var w = d.warnings || [];
      app.toast(w.length ? w.map(function (c) { return t('aWarn' + c); }).join(' ') : (opts && opts.ok) || t('aDone'));
      if (opts && opts.done) opts.done(d);
      render(); app.loadSlots();
    }, function (e) { st.busy = false; st.pending = ''; app.toast(app.errText(e)); load(); });
  }
  function isPending(key) { return st.busy && st.pending === key; }

  function genderText(g) { return g === 'female' ? t('gFemale') : g === 'male' ? t('gMale') : g; }
  function sortByStart(a, b) { return (a.date + a.time) < (b.date + b.time) ? -1 : 1; }
  function stamp(iso) { return iso ? app.fmtClock(iso) + ', ' + app.fmtDay(String(iso).slice(0, 10), { weekday: undefined }) : ''; }

  // Patient details shared by the cards and the slot details box (full adds who confirmed and the ID).
  function details(b, full) {
    return h('dl', { class: 'kv' },
      h('dt', { text: t('aMobile') }), h('dd', {}, h('a', { href: 'tel:+91' + b.mobile, text: b.mobile })),
      h('dt', { text: t('aEmail') }), h('dd', { text: b.email }),
      b.reason ? [h('dt', { text: t('aReason') }), h('dd', { text: b.reason })] : null,
      b.utr ? [h('dt', { text: t('aUtr') }), h('dd', {}, h('span', { class: 'utr-big', text: b.utr }), ' ',
        h('button', { class: 'btn btn-light btn-sm', type: 'button', text: t('copy'), onclick: function (e) { app.copyText(b.utr, e.target); } }))] : null,
      h('dt', { text: t('aRequested') }), h('dd', { text: stamp(b.utrAt || b.createdAt) }),
      full && b.confirmedBy ? [h('dt', { text: t('aConfirmedBy') }), h('dd', { text: b.confirmedBy + ', ' + stamp(b.confirmedAt) })] : null,
      b.meetLink ? [h('dt', { text: 'Meet' }), h('dd', {}, h('a', { href: b.meetLink, target: '_blank', rel: 'noopener', text: b.meetLink }))] : null,
      b.notes ? [h('dt', { text: '!' }), h('dd', { text: b.notes })] : null,
      full && b.rxAt ? [h('dt', { text: t('aRxLabel') }), h('dd', { text: t('aRxSentAt', { time: stamp(b.rxAt) }) })] : null,
      full ? [h('dt', { text: t('aBookingId') }), h('dd', { text: b.id })] : null);
  }

  function card(b, buttons) {
    return h('li', { class: 'item' },
      h('div', { class: 'item-head' },
        h('b', { text: app.when(b) + ' · ' + app.modeLabel(b.mode) }),
        h('span', { class: 'badge s-' + b.status, text: t('s' + b.status) })),
      h('p', { text: b.name + ', ' + b.age + ', ' + genderText(b.gender) }),
      details(b, false),
      buttons && buttons.length ? h('div', { class: 'actions' }, buttons) : null);
  }

  // pendingKey: when this button's action is running, it shows a spinner and "Saving…".
  function btn(cls, key, onclick, pendingKey, label) {
    var mine = pendingKey && isPending(pendingKey);
    return h('button', { class: 'btn btn-sm ' + cls, type: 'button', disabled: st.busy, 'aria-busy': mine ? 'true' : null, onclick: onclick },
      mine ? app.spinner() : null, mine ? ' ' + t('saving') : label || t(key));
  }

  // ---------- details box for a booked or on-hold slot ----------
  function bookingAt(date, time) {
    var active = ['CONFIRMED', 'PENDING', 'HOLD'];
    // pageBookings: appointments on an older page that are not in the 60-day lists.
    return ((st.data && st.data.bookings) || []).concat((st.data && st.data.pageBookings) || []).filter(function (b) {
      return b.date === date && b.time === time && active.indexOf(b.status) >= 0;
    })[0] || null;
  }
  function openDetail(date, time) {
    detail = { date: date, time: time, opener: document.activeElement };
    renderDetail();
  }
  function closeDetail() {
    var m = $('slotDetail');
    if (m) m.remove();
    rx = null; rxSentFor = ''; xForm = null;
    document.removeEventListener('keydown', onKey, true);
    var opener = detail && detail.opener;
    detail = null;
    if (opener && opener.isConnected) opener.focus();
  }
  function onKey(e) { if (e.key === 'Escape') { e.preventDefault(); closeDetail(); } }
  function renderDetail() {
    if (!detail) return;
    var b = bookingAt(detail.date, detail.time);
    var old = $('slotDetail');
    var hadFocus = !!(old && old.contains(document.activeElement));
    var closeBtn = h('button', { class: 'modal-x', type: 'button', 'aria-label': t('aClose'), title: t('aClose'), onclick: closeDetail }, '✕');
    var body = b ? h('div', {},
      h('div', { class: 'item-head' }, h('b', { text: app.modeLabel(b.mode) }), h('span', { class: 'badge s-' + b.status, text: t('s' + b.status) })),
      b.status === 'HOLD' ? h('p', { class: 'small muted', text: t('aHolding', { time: app.fmtClock(b.holdExpiresAt) }) }) : null,
      h('p', { text: b.name + ', ' + b.age + ', ' + genderText(b.gender) }),
      details(b, true),
      detailActions(b),
      rxPanel(b),
      extraPanel(b))
      : h('p', { class: 'muted', text: t('aNoBookingHere') });
    var overlay = h('div', { class: 'modal-backdrop', id: 'slotDetail' },
      h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'slotDetailTitle' },
        h('div', { class: 'modal-head' }, h('h3', { id: 'slotDetailTitle', text: app.fmtDay(detail.date) + ', ' + app.fmtTime(detail.time) }), closeBtn),
        body));
    overlay.addEventListener('click', function (e) { if (e.target === overlay) closeDetail(); }); // click outside closes
    if (old) {
      old.replaceWith(overlay);
      if (hadFocus) closeBtn.focus();
    } else {
      document.body.appendChild(overlay);
      document.addEventListener('keydown', onKey, true);
      closeBtn.focus();
    }
  }

  // ---------- prescriptions (details box of a confirmed appointment) ----------
  // Buttons: Open Google Meet, then View prescription / Upload (new) prescription.
  function detailActions(b) {
    var acts = [];
    if (b.meetLink) acts.push(h('a', { class: 'btn btn-green btn-sm', href: b.meetLink, target: '_blank', rel: 'noopener', text: t('aOpenMeet') }));
    // A request waiting for confirmation (UTR sent) can be confirmed or released here too, not only in the Requests tab.
    if (b.status === 'PENDING') {
      var vars = { name: b.name, fee: (st.data && st.data.payment && st.data.payment.fee) || 500, utr: b.utr };
      acts.push(btn('btn-green', 'aConfirm', function () { act('confirm', { id: b.id }, t('aConfirmAsk', vars), 'confirm:' + b.id); }, 'confirm:' + b.id));
      acts.push(btn('btn-danger', 'aRelease', function () {
        act('release', { id: b.id }, t('aReleaseAsk', vars), 'release:' + b.id, { done: closeDetail });
      }, 'release:' + b.id));
    }
    if (b.status === 'CONFIRMED') {
      if (b.rxLink) acts.push(h('a', { class: 'btn btn-outline btn-sm', href: b.rxLink, target: '_blank', rel: 'noopener', text: t('aRxView') }));
      if (!rx || rx.id !== b.id) acts.push(rxPicker(b));
      if (!openExtraFor(b.id) && !(xForm && xForm.id === b.id)) {
        acts.push(h('button', { class: 'btn btn-sm btn-outline', type: 'button', disabled: st.busy, text: t('aXAskBtn'), onclick: function () {
          xForm = { id: b.id, amount: '', reason: '', error: '' };
          renderDetail();
          var a = $('x-amount');
          if (a) { a.focus(); a.scrollIntoView({ block: 'nearest' }); }
        } }));
      }
    }
    return acts.length ? h('div', { class: 'actions' }, acts) : null;
  }

  // ---------- extra payments ----------
  function extrasOf(bookingId) {
    return ((st.data && st.data.extras) || []).filter(function (x) { return x.bookingId === bookingId; })
      .sort(function (a, b) { return a.requestedAt < b.requestedAt ? 1 : -1; });
  }
  function isOpenX(x) { return x.status === 'REQUESTED' || x.status === 'CHECKING'; }
  function openExtraFor(bookingId) { return extrasOf(bookingId).filter(isOpenX)[0] || null; }
  function extraStatusText(x) {
    return x.status === 'PAID' ? t('aXStPAID', { amount: x.amount, time: stamp(x.paidAt) })
      : x.status === 'CHECKING' ? t('aXStCHECKING', { amount: x.amount, utr: x.utr, time: stamp(x.utrAt) })
        : t('aXStREQUESTED', { amount: x.amount, time: stamp(x.requestedAt) });
  }
  // One extra payment: amount, reason, where it stands, and while it is open "Confirm ₹X received"
  // (with an optional UTR box when the patient has not sent one). card: shown in the Requests tab.
  function extraItem(x, card) {
    var key = 'xpaid:' + x.id;
    var utrIn = x.status === 'REQUESTED' ? h('input', { class: 'x-utr', type: 'text', inputmode: 'numeric', maxlength: '12', pattern: '[0-9]*',
      placeholder: t('aXUtrOptional'), 'aria-label': t('aXUtrOptional'),
      oninput: function (e) { e.target.value = e.target.value.replace(/\D/g, '').slice(0, 12); } }) : null;
    return h('li', { class: card ? 'item' : 'x-item' },
      h('div', { class: 'item-head' },
        h('b', { text: '₹' + x.amount + (card ? ' · ' + x.name : ' · ' + x.reason) }),
        h('span', { class: 'badge ' + XBADGE[x.status], text: t('xs' + x.status) })),
      card ? h('p', { text: x.reason }) : null,
      card && x.date ? h('p', { class: 'small muted', text: t('aXForBooking', { when: app.when(x) + ' · ' + app.modeLabel(x.mode) }) }) : null,
      h('p', { class: 'small muted', text: extraStatusText(x) }),
      isOpenX(x) ? h('div', { class: 'actions' }, utrIn,
        btn('btn-green', null, function () {
          act('extraPaid', { id: x.id, utr: utrIn ? utrIn.value : '' }, t('aXConfirmAsk', { amount: x.amount, name: x.name }), key,
            { ok: t('aXPaidDone', { amount: x.amount, name: x.name }) });
        }, key, t('aXConfirmBtn', { amount: x.amount }))) : null);
  }
  function extraPanel(b) {
    var list = extrasOf(b.id), form = xForm && xForm.id === b.id;
    if (!list.length && !form) return null;
    return h('div', { class: 'x-box' },
      h('h4', { text: t('aXLabel') }),
      list.length ? h('ul', { class: 'x-list' }, list.map(function (x) { return extraItem(x, false); })) : null,
      form ? extraForm(b) : null);
  }
  function extraForm(b) {
    var key = 'xask:' + b.id;
    var amountIn = h('input', { id: 'x-amount', type: 'text', inputmode: 'numeric', pattern: '[0-9]*', maxlength: '5', autocomplete: 'off', value: xForm.amount,
      oninput: function (e) { e.target.value = e.target.value.replace(/\D/g, '').slice(0, 5); xForm.amount = e.target.value; } });
    var reasonIn = h('textarea', { id: 'x-reason', maxlength: '200', placeholder: t('aXReasonPh'),
      oninput: function (e) { xForm.reason = e.target.value; } }, xForm.reason);
    return h('div', { class: 'x-form' },
      h('h4', { text: t('aXFormTitle') }),
      h('div', { class: 'field' }, h('label', { for: 'x-amount', text: t('aXAmount') }), amountIn),
      h('div', { class: 'field' }, h('label', { for: 'x-reason', text: t('aXReason') }), reasonIn),
      xForm.error ? h('p', { class: 'notice err', role: 'alert', text: xForm.error }) : null,
      h('div', { class: 'actions' },
        btn('btn-rose', 'aXSend', function () {
          var amount = Number(xForm.amount), reason = String(xForm.reason || '').trim();
          xForm.error = !(amount >= 1 && amount <= 20000) ? t('aXBadAmount') : reason.length < 2 ? t('aXBadReason') : '';
          if (xForm.error) { renderDetail(); return; }
          act('extraAsk', { id: b.id, amount: amount, reason: reason }, t('aXAskConfirm', { amount: amount, name: b.name }), key,
            { ok: t('aXSent', { amount: amount, email: b.email }), done: function () { xForm = null; } });
        }, key),
        h('button', { class: 'btn btn-light btn-sm', type: 'button', disabled: st.busy, text: t('aXCancel'),
          onclick: function () { xForm = null; renderDetail(); } })));
  }

  // On a phone the file chooser offers the camera, the gallery, files and Drive.
  function rxPicker(b) {
    var input = h('input', { type: 'file', accept: 'image/*,application/pdf', hidden: true,
      onchange: function () { var f = input.files && input.files[0]; if (f) rxPrepare(b, f); } });
    return h('span', { class: 'rx-pick' },
      h('button', { class: 'btn btn-sm ' + (b.rxLink ? 'btn-light' : 'btn-rose'), type: 'button', disabled: st.busy,
        onclick: function () { input.value = ''; input.click(); } }, t(b.rxLink ? 'aRxReplace' : 'aRxUpload')),
      input);
  }

  function readDataUrl(file) {
    return new Promise(function (resolve, reject) {
      var fr = new FileReader();
      fr.onload = function () { resolve(String(fr.result)); };
      fr.onerror = function () { reject({ code: 'RX_BAD_FILE' }); };
      fr.readAsDataURL(file);
    });
  }
  // Photos are made smaller before upload (longest side 2000 px, JPEG), so they go up quickly on a phone.
  function shrinkImage(file) {
    return readDataUrl(file).then(function (url) {
      return new Promise(function (resolve, reject) {
        var img = new Image();
        img.onload = function () {
          var w = img.naturalWidth, ht = img.naturalHeight;
          if (!w || !ht) { reject({ code: 'RX_BAD_FILE' }); return; }
          var k = Math.min(1, 2000 / Math.max(w, ht)), c = document.createElement('canvas');
          c.width = Math.round(w * k); c.height = Math.round(ht * k);
          var g = c.getContext('2d');
          g.fillStyle = '#ffffff'; g.fillRect(0, 0, c.width, c.height); // a see-through PNG gets a white page
          g.drawImage(img, 0, 0, c.width, c.height);
          var out = c.toDataURL('image/jpeg', 0.85), data = out.slice(out.indexOf(',') + 1);
          if (data.length * 0.75 > RX_MAX) { reject({ code: 'RX_TOO_BIG' }); return; }
          resolve({ mimeType: 'image/jpeg', data: data, size: Math.round(data.length * 0.75), preview: out });
        };
        img.onerror = function () { reject({ code: 'RX_BAD_FILE' }); };
        img.src = url;
      });
    });
  }
  function rxPrepare(b, file) {
    var isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
    rx = { id: b.id, name: file.name, preparing: true };
    renderDetail();
    var job = !isPdf ? shrinkImage(file) : file.size > RX_MAX ? Promise.reject({ code: 'RX_TOO_BIG' })
      : readDataUrl(file).then(function (url) { return { mimeType: 'application/pdf', data: url.slice(url.indexOf(',') + 1), size: file.size, preview: '' }; });
    job.then(function (r) {
      if (!rx || rx.id !== b.id) return; // the box was closed meanwhile
      rx = { id: b.id, name: file.name, mimeType: r.mimeType, data: r.data, size: r.size, preview: r.preview };
      renderDetail();
      var send = document.querySelector('#slotDetail .rx-send');
      if (send) send.focus();
    }, function (e) {
      if (!rx || rx.id !== b.id) return;
      rx = { id: b.id, error: app.errText(e && e.code ? e : { code: 'RX_BAD_FILE' }) };
      renderDetail();
    });
  }

  // The chosen file, shown for a last check before it goes to the patient; or the success line.
  function rxPanel(b) {
    if (rxSentFor === b.id && !rx) return h('p', { class: 'notice ok', role: 'status', text: t('aRxSent', { email: b.email }) });
    if (!rx || rx.id !== b.id) return null;
    if (rx.preparing) return h('p', { class: 'busybar', role: 'status' }, app.spinner(), t('aRxPreparing'));
    var sending = isPending('rx');
    var cancel = h('button', { class: 'btn btn-light btn-sm', type: 'button', disabled: sending, text: t('aRxCancel'),
      onclick: function () { rx = null; renderDetail(); } });
    if (rx.error) {
      return h('div', { class: 'rx-ready' }, h('p', { class: 'notice err', role: 'alert', text: rx.error }), h('div', { class: 'actions' }, rxPicker(b), cancel));
    }
    return h('div', { class: 'rx-ready' },
      h('h4', { text: t(b.rxLink ? 'aRxCheckReplace' : 'aRxCheck') }),
      rx.preview ? h('img', { class: 'rx-preview', src: rx.preview, alt: t('aRxPreview'), onload: function () {
        // the preview pushes the Send button down: show the end of the box, where the buttons are
        var m = document.querySelector('#slotDetail .modal');
        if (m) m.scrollTop = m.scrollHeight;
      } })
        : h('p', { class: 'rx-file', text: rx.name + ' · ' + Math.max(1, Math.round(rx.size / 1024)) + ' KB' }),
      h('p', { class: 'small', text: t('aRxSendTo', { name: b.name, email: b.email }) }),
      b.rxLink ? h('p', { class: 'small muted', text: t('aRxReplaceNote') }) : null,
      rx.sendError ? h('p', { class: 'notice err', role: 'alert', text: rx.sendError }) : null,
      h('div', { class: 'actions' },
        h('button', { class: 'btn btn-rose btn-sm rx-send', type: 'button', disabled: st.busy, 'aria-busy': sending ? 'true' : null,
          onclick: function () { rxSend(b); } }, sending ? app.spinner() : null, sending ? t('aRxSending') : t('aRxSend')),
        cancel));
  }

  function rxSend(b) {
    if (st.busy || !rx || !rx.data) return;
    st.busy = true; st.pending = 'rx'; rx.sendError = ''; render();
    app.api('rxUpload', { id: b.id, mimeType: rx.mimeType, data: rx.data, page: st.page }, true).then(function (d) {
      st.busy = false; st.pending = ''; st.data = d; rx = null; rxSentFor = b.id;
      var w = d.warnings || [];
      app.toast(w.length ? w.map(function (c) { return t('aWarn' + c); }).join(' ') : t('aRxSent', { email: b.email }));
      render();
    }, function (e) {
      st.busy = false; st.pending = '';
      if (rx) rx.sendError = app.errText(e);
      render();
    });
  }

  // ---------- main panel ----------
  function render() {
    var el = root();
    if (!el) return;
    clear(el);
    // "PATIENT VIEW" sits next to the "Admin" heading (not for the doctor's own account).
    var sw = $('adminViewSwitch');
    if (sw) {
      clear(sw);
      if (app.canSwitchView()) {
        sw.appendChild(h('button', { class: 'btn btn-sm btn-outline btn-caps', type: 'button', text: t('aPatientView'),
          onclick: function () { closeDetail(); app.showPatientView(); } }));
      }
    }
    var d = st.data;
    if (!d) { el.appendChild(h('p', { class: 'muted', text: t('loading') })); return; }
    // The admin page checks the admin data (not the slots), so the footer's sign-in total comes from here.
    if (app.showSignIns) app.showSignIns(d.signIns);
    var fee = (d.payment && d.payment.fee) || 500;
    var nowIso = d.now;
    var pending = d.bookings.filter(function (b) { return b.status === 'PENDING'; }).sort(sortByStart);
    var holding = d.bookings.filter(function (b) { return b.status === 'HOLD'; }).sort(sortByStart);
    var upcoming = d.bookings.filter(function (b) { return b.status === 'CONFIRMED' && b.date + 'T' + b.time >= nowIso.slice(0, 16); }).sort(sortByStart);
    var history = d.bookings.filter(function (b) { return pending.indexOf(b) < 0 && holding.indexOf(b) < 0 && upcoming.indexOf(b) < 0; })
      .sort(function (a, b) { return sortByStart(b, a); });

    el.appendChild(h('div', { class: 'toolbar' },
      st.busy ? h('span', { class: 'busybar', role: 'status' }, app.spinner(), st.pending && st.pending.indexOf('page:') !== 0 ? t('saving') : t('loading'))
        : h('span', { class: 'muted', text: t('aSignedIn', { email: d.me }) }),
      h('span', { class: 'actions' }, btn('btn-light', 'aRefresh', load))));

    el.appendChild(h('div', { class: 'pausebox' + (d.paused ? ' on' : '') },
      h('b', { text: d.paused ? t('aPausedOn', { by: d.pausedBy }) : t('aPausedOff') }),
      d.paused ? btn('btn-green', 'aResume', function () { act('pause', { paused: false }, null, 'pause'); }, 'pause')
        : btn('btn-danger', 'aPause', function () { act('pause', { paused: true }, t('aPauseAsk'), 'pause'); }, 'pause')));

    // Extra payments still open: the ones with a patient's UTR to check first, then those waiting for payment.
    var openX = (d.extras || []).filter(isOpenX).sort(function (a, b) {
      if (a.status !== b.status) return a.status === 'CHECKING' ? -1 : 1;
      return a.requestedAt < b.requestedAt ? -1 : 1;
    });
    var toCheck = openX.filter(function (x) { return x.status === 'CHECKING'; }).length;
    var tabs = [
      { id: 'slots', key: 'aTabSlots', count: 0 },
      { id: 'requests', key: 'aTabRequests', count: pending.length + toCheck },
      { id: 'upcoming', key: 'aTabUpcoming', count: 0 },
      { id: 'history', key: 'aTabHistory', count: 0 }
    ];
    var tabsEl = h('div', { class: 'tabs', role: 'tablist' }, tabs.map(function (x) {
      return h('button', { class: 'tab', type: 'button', role: 'tab', 'aria-selected': String(st.tab === x.id), onclick: function () { st.tab = x.id; render(); } },
        t(x.key), x.count ? h('span', { class: 'count', text: String(x.count) }) : null);
    }));
    el.appendChild(h('div', { class: 'tabs-row' }, tabsEl, st.tab === 'slots' ? pager(d) : null));

    if (st.tab === 'requests') {
      if (!pending.length && !openX.length) el.appendChild(h('p', { class: 'muted', text: t('aNoRequests') }));
      el.appendChild(h('ul', { class: 'list cols' }, pending.map(function (b) {
        var vars = { name: b.name, fee: fee, utr: b.utr };
        return card(b, [
          btn('btn-green', 'aConfirm', function () { act('confirm', { id: b.id }, t('aConfirmAsk', vars), 'confirm:' + b.id); }, 'confirm:' + b.id),
          btn('btn-danger', 'aRelease', function () { act('release', { id: b.id }, t('aReleaseAsk', vars), 'release:' + b.id); }, 'release:' + b.id)
        ]);
      })));
      if (openX.length) {
        el.appendChild(h('h3', { text: t('aXRequestsTitle') }));
        el.appendChild(h('ul', { class: 'list cols' }, openX.map(function (x) { return extraItem(x, true); })));
      }
      if (holding.length) {
        el.appendChild(h('h3', { text: t('sHOLD') }));
        el.appendChild(h('ul', { class: 'list cols' }, holding.map(function (b) {
          var li = card(b, []);
          li.insertBefore(h('p', { class: 'small muted', text: t('aHolding', { time: app.fmtClock(b.holdExpiresAt) }) }), li.children[1]);
          return li;
        })));
      }
    } else if (st.tab === 'upcoming') {
      if (!upcoming.length) el.appendChild(h('p', { class: 'muted', text: t('aNoUpcoming') }));
      el.appendChild(h('ul', { class: 'list cols' }, upcoming.map(function (b) {
        return card(b, [btn('btn-danger', 'aCancel', function () { act('cancel', { id: b.id }, t('aCancelAsk', { name: b.name }), 'cancel:' + b.id); }, 'cancel:' + b.id)]);
      })));
    } else if (st.tab === 'slots') {
      renderSlots(el, d);
    } else {
      var statuses = ['all', 'CONFIRMED', 'CANCELLED', 'RELEASED', 'EXPIRED'];
      el.appendChild(h('div', { class: 'field' }, h('label', { for: 'histFilter', text: t('aStatusFilter') }),
        h('select', { id: 'histFilter', onchange: function (e) { st.filter = e.target.value; render(); } }, statuses.map(function (s) {
          return h('option', { value: s, selected: st.filter === s, text: s === 'all' ? t('aAll') : t('s' + s) });
        }))));
      var list = history.filter(function (b) { return st.filter === 'all' || b.status === st.filter; });
      if (!list.length) el.appendChild(h('p', { class: 'muted', text: t('aNoHistory') }));
      el.appendChild(h('ul', { class: 'list cols' }, list.map(function (b) { return card(b, []); })));
    }
    if (detail) renderDetail();
  }

  // "◀ Older slots" goes back to the first appointment, "Newer slots ▶" up to 8 weeks ahead, 3 working days at a time.
  function pager(d) {
    var p = d.pager || {};
    function pageBtn(delta, key, can) {
      var mine = isPending('page:' + key);
      var mark = mine ? app.spinner() : h('span', { class: 'tri tri-' + (delta < 0 ? 'l' : 'r'), 'aria-hidden': 'true' });
      // Phones show the short label ("Older" / "Newer") so the three buttons fit on one line.
      return h('button', { class: 'btn btn-sm btn-light', type: 'button', 'data-pager': key, disabled: st.busy || !can,
        'aria-busy': mine ? 'true' : null, onclick: function () { goPage(delta, key); } },
        delta < 0 ? mark : null, h('span', { class: 'lbl-long', text: t(key) }), h('span', { class: 'lbl-short', text: t(key + 'Short') }),
        delta > 0 ? mark : null);
    }
    // "Today" jumps straight back to the booking window once the admin has moved away from it.
    var todayMine = isPending('page:aToday');
    var todayBtn = st.page !== 0 ? h('button', { class: 'btn btn-sm btn-light', type: 'button', 'data-pager': 'aToday', disabled: st.busy,
      'aria-busy': todayMine ? 'true' : null, onclick: function () { goPage(-st.page, 'aToday'); } },
      todayMine ? app.spinner() : null, t('aToday')) : null;
    return h('div', { class: 'pager' }, pageBtn(-1, 'aOlderSlots', !!p.hasOlder), todayBtn, pageBtn(1, 'aNewerSlots', !!p.hasNewer));
  }

  function renderSlots(el, d) {
    var today = d.now.slice(0, 10); // the server's date in India
    var allPast = d.days.length && d.days[d.days.length - 1].date < today;
    el.appendChild(h('p', { class: 'small muted', text: t(allPast ? 'aSlotHintPast' : 'aSlotHint') }));
    // In the admin view a "closed" slot is always one an admin closed (a single slot or the whole day).
    var labels = { open: 'lOpen', held: 'lHeld', booked: 'lBooked', closed: 'aBlockedLabel', past: 'lClosed' };
    d.days.forEach(function (day) {
      // Past days are history: no closing or opening, but booked slots still open their details.
      var dayKey = 'day:' + day.date, pastDay = day.date < today;
      el.appendChild(h('div', { class: 'dayhead' },
        h('b', { text: app.fmtDay(day.date, day.date.slice(0, 4) !== today.slice(0, 4) ? { year: 'numeric' } : null) }),
        pastDay ? null : day.closed ? btn('btn-green', 'aDayOpen', function () { act('unblock', { date: day.date }, null, dayKey); }, dayKey)
          : btn('btn-danger', 'aDayClose', function () { act('block', { date: day.date }, null, dayKey); }, dayKey)));
      el.appendChild(h('div', { class: 'slots' }, day.slots.map(function (s) {
        var key = 'slot:' + day.date + ' ' + s.time, mine = isPending(key) || isPending(dayKey);
        var hasBooking = s.status === 'booked' || s.status === 'held';
        var clickable = hasBooking || (!pastDay && !day.closed && (s.status === 'open' || s.blocked) && !st.busy);
        return h('button', {
          class: 'slot ' + s.status + (s.blocked ? ' blocked' : ''), type: 'button', disabled: !clickable,
          'aria-busy': mine ? 'true' : null, 'aria-haspopup': hasBooking ? 'dialog' : null,
          onclick: function () {
            if (hasBooking) openDetail(day.date, s.time);
            else act(s.blocked ? 'unblock' : 'block', { date: day.date, time: s.time }, null, key);
          }
        }, mine ? app.spinner() : null, app.fmtTime(s.time), h('small', { text: mine ? t('saving') : t(labels[s.status]) }));
      })));
    });

    el.appendChild(h('h3', { text: t('aRangeTitle') }));
    var fromIn = h('input', { type: 'date', id: 'rFrom', value: st.from, onchange: function (e) { st.from = e.target.value; } });
    var toIn = h('input', { type: 'date', id: 'rTo', value: st.to, onchange: function (e) { st.to = e.target.value; } });
    el.appendChild(h('div', { class: 'range' },
      h('div', { class: 'field' }, h('label', { for: 'rFrom', text: t('aFrom') }), fromIn),
      h('div', { class: 'field' }, h('label', { for: 'rTo', text: t('aTo') }), toIn),
      btn('btn-danger', 'aRangeClose', function () {
        if (!fromIn.value) return;
        act('block', { from: fromIn.value, to: toIn.value || fromIn.value }, null, 'range');
      }, 'range')));

    var days = d.blocks.filter(function (k) { return k.type === 'DAY'; }).sort(function (a, b) { return a.date < b.date ? -1 : 1; });
    el.appendChild(h('h3', { text: t('aClosedDays') }));
    if (!days.length) el.appendChild(h('p', { class: 'muted', text: t('aNoClosedDays') }));
    el.appendChild(h('ul', { class: 'list' }, days.map(function (k) {
      return h('li', { class: 'item item-head' }, h('span', { text: app.fmtDay(k.date) }),
        btn('btn-light', 'aOpenDay', function () { act('unblock', { date: k.date }, null, 'open:' + k.date); }, 'open:' + k.date));
    })));
  }
})();
