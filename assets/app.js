/* Ibhan Clinic booking app: language switch, Google sign-in, slot booking, payment, my bookings.
   All user-provided text is inserted with textContent (never innerHTML). */
(function () {
  'use strict';
  var CFG = window.IBHAN_CONFIG || {};
  var I18N = window.IBHAN_I18N;
  var TZ = 'Asia/Kolkata';
  var state = {
    lang: 'en', token: null, user: null, me: null, slots: null, slotsError: false,
    day: null, slot: null, form: { gender: '', mode: 'clinic' },
    hold: null, done: null, busy: false, error: '', timer: null, patientView: false
  };
  var app = {}; // shared with admin.js
  window.IbhanApp = app;

  // ---------- helpers ----------
  function $(id) { return document.getElementById(id); }
  function t(key, vars) {
    var s = (I18N[state.lang] && I18N[state.lang][key]);
    if (s == null) s = I18N.en[key] != null ? I18N.en[key] : key;
    return String(s).replace(/\{(\w+)\}/g, function (_, k) { return vars && vars[k] != null ? vars[k] : ''; });
  }
  function h(tag, attrs) {
    var el = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (v == null || v === false) return;
      if (k === 'text') el.textContent = v;
      else if (k === 'class') el.className = v;
      else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v);
      else if (v === true) el.setAttribute(k, '');
      else el.setAttribute(k, v);
    });
    for (var i = 2; i < arguments.length; i++) add(el, arguments[i]);
    return el;
  }
  function addOne(el, c) {
    if (c == null || c === false) return;
    if (Array.isArray(c)) { c.forEach(function (x) { addOne(el, x); }); return; }
    el.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c);
  }
  function add(el) {
    for (var i = 1; i < arguments.length; i++) addOne(el, arguments[i]);
  }
  function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); }
  function dateObj(ymd) { return new Date(ymd + 'T12:00:00+05:30'); }
  function fmtDay(ymd, opts) {
    return new Intl.DateTimeFormat(state.lang === 'hi' ? 'hi-IN' : 'en-IN',
      Object.assign({ weekday: 'long', day: 'numeric', month: 'long', timeZone: TZ }, opts || {})).format(dateObj(ymd));
  }
  function fmtTime(hm) {
    var p = hm.split(':'), hr = Number(p[0]), h12 = ((hr + 11) % 12) + 1;
    if (state.lang === 'hi') return (hr < 12 ? t('morning') : t('afternoon')) + ' ' + h12 + ':' + p[1];
    return h12 + ':' + p[1] + (hr < 12 ? ' AM' : ' PM');
  }
  function fmtClock(iso) {
    return new Intl.DateTimeFormat(state.lang === 'hi' ? 'hi-IN' : 'en-IN', { hour: 'numeric', minute: '2-digit', timeZone: TZ }).format(new Date(iso));
  }
  function when(b) { return fmtDay(b.date) + ', ' + fmtTime(b.time); }
  function modeLabel(m) { return m === 'online' ? t('modeOnline') : t('modeClinic'); }
  function errText(err) {
    var code = (err && err.code) || 'SERVER';
    var s = I18N[state.lang]['e' + code];
    return s || (err && err.message) || t('eSERVER');
  }
  function toast(msg) {
    var old = document.querySelector('.toast');
    if (old) old.remove();
    var el = h('div', { class: 'toast', role: 'status', text: msg });
    document.body.appendChild(el);
    setTimeout(function () { el.remove(); }, 4500);
  }
  app.t = t; app.h = h; app.clear = clear; app.fmtDay = fmtDay; app.fmtTime = fmtTime; app.fmtClock = fmtClock;
  app.when = when; app.modeLabel = modeLabel; app.errText = errText; app.toast = toast; app.state = state;

  // ---------- API ----------
  function api(action, payload, auth) {
    if (!CFG.API_URL) return Promise.reject({ code: 'AUTH_NOT_CONFIGURED' });
    var body = Object.assign({ action: action }, payload || {});
    if (auth) body.idToken = state.token;
    return fetch(CFG.API_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(body), redirect: 'follow' })
      .then(function (r) { return r.json(); }, function () { throw { code: 'NETWORK' }; })
      .then(function (data) {
        if (data && data.ok) return data.result;
        var e = (data && data.error) || { code: 'SERVER' };
        if (e.code === 'AUTH_INVALID' || e.code === 'AUTH_REQUIRED') signOut(true);
        throw e;
      }, function (e) { throw e && e.code ? e : { code: 'SERVER' }; });
  }
  app.api = api;

  // ---------- language ----------
  function applyLang() {
    document.documentElement.lang = state.lang;
    document.querySelectorAll('[data-i18n]').forEach(function (el) { el.textContent = t(el.getAttribute('data-i18n')); });
    var b = $('langBtn');
    b.textContent = state.lang === 'hi' ? 'English' : 'हिंदी';
    b.setAttribute('lang', state.lang === 'hi' ? 'en' : 'hi');
    renderSignInButton();
    render();
    if (app.renderAdmin) app.renderAdmin();
    if (state.signIns != null) showSignIns(state.signIns);
  }

  // ---------- Google sign-in ----------
  function decodeJwt(tok) {
    try {
      var p = tok.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
      var json = decodeURIComponent(atob(p).split('').map(function (c) { return '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2); }).join(''));
      return JSON.parse(json);
    } catch (e) { return null; }
  }
  // Signed-in state is kept for this browser tab only: { token, exp (ms), email, name }.
  function saveAuth() {
    sessionStorage.setItem('ibhan.auth', JSON.stringify({ token: state.token, exp: state.tokenExp, email: state.user && state.user.email, name: state.user && state.user.name }));
    localStorage.setItem('ibhan.signedIn', '1');
  }
  function restoreAuth() {
    try {
      var a = JSON.parse(sessionStorage.getItem('ibhan.auth') || 'null');
      if (!a || !a.token || !(a.exp > Date.now() + 60000)) return false;
      state.token = a.token; state.tokenExp = a.exp; state.user = { email: a.email, name: a.name };
      return true;
    } catch (e) { return false; }
  }
  var gsiReady = false, gsiLang = null, tokenClient = null;
  function initGsi() {
    if (gsiReady || !CFG.CLIENT_ID || !window.google || !google.accounts || !google.accounts.id) return;
    google.accounts.id.initialize({
      client_id: CFG.CLIENT_ID, callback: onCredential, auto_select: true, cancel_on_tap_outside: true,
      itp_support: true, use_fedcm_for_prompt: true, context: 'signin'
    });
    // Same Google sign-in window as the button, opened from our own click (a slot tap while signed out).
    if (google.accounts.oauth2) {
      tokenClient = google.accounts.oauth2.initTokenClient({
        client_id: CFG.CLIENT_ID, scope: 'openid email profile', prompt: '', callback: onAccessToken
      });
    }
    gsiReady = true;
    renderSignInButton();
    updateHeader();
    if (!state.token && localStorage.getItem('ibhan.signedIn') === '1') google.accounts.id.prompt();
  }
  function openSignIn() {
    if (tokenClient) tokenClient.requestAccessToken();
    else if (gsiReady) google.accounts.id.prompt();
  }
  function onAccessToken(resp) {
    if (!resp || !resp.access_token) return;
    state.token = resp.access_token;
    state.tokenExp = Date.now() + (Number(resp.expires_in) || 3600) * 1000;
    state.user = { email: '', name: '' };
    saveAuth();
    loadMe();
  }
  // The sign-in button lives in the top bar and is drawn once per language with a fixed width,
  // so it never jumps in size (redrawing it on every page update made it expand and shrink).
  function renderSignInButton() {
    var el = $('gsiTop');
    if (!el || !gsiReady || (gsiLang === state.lang && el.firstChild)) return;
    gsiLang = state.lang;
    clear(el);
    // width is Google's minimum width: a small value lets the button hug its text without stretching.
    google.accounts.id.renderButton(el, {
      type: 'standard', theme: 'outline', size: 'medium', text: 'signin', shape: 'pill', logo_alignment: 'left',
      width: 80, locale: state.lang === 'hi' ? 'hi' : 'en'
    });
  }
  function updateHeader() {
    var signedIn = !!state.token, email = (signedIn && state.user && state.user.email) || '';
    $('gsiTop').hidden = signedIn || !gsiReady;
    $('whoTop').hidden = !signedIn;
    $('whoEmail').textContent = email;
    $('whoEmail').title = email;
    var mb = $('menuBtn');
    if (mb) { mb.setAttribute('aria-label', t('menu')); mb.title = t('menu'); }
    if (!signedIn) setMenu(false);
  }
  function onCredential(resp) {
    if (!resp || !resp.credential) return;
    state.autoReauthTried = false;
    var p = decodeJwt(resp.credential) || {};
    state.token = resp.credential;
    state.tokenExp = (Number(p.exp) || 0) * 1000;
    state.user = { email: p.email, name: p.name };
    saveAuth();
    loadMe();
  }
  // silent = the sign-in expired or was refused (not the Sign out button): keep Google's automatic
  // sign-in available and try it once, so an open admin page can carry on.
  function signOut(silent) {
    if (!silent && tokenClient && state.token && !/^eyJ/.test(state.token) && google.accounts.oauth2.revoke) {
      google.accounts.oauth2.revoke(state.token, function () {});
    }
    state.token = null; state.tokenExp = 0; state.user = null; state.me = null; state.hold = null; state.done = null; state.formAfterSignIn = false;
    sessionStorage.removeItem('ibhan.auth');
    sessionStorage.removeItem('ibhan.idToken');
    if (!silent) {
      localStorage.removeItem('ibhan.signedIn');
      if (window.google && google.accounts && google.accounts.id) google.accounts.id.disableAutoSelect();
    }
    if (app.onSignOut) app.onSignOut();
    render();
    if (silent && gsiReady && !state.autoReauthTried) {
      state.autoReauthTried = true;
      toast(t('eAUTH_INVALID'));
      try { google.accounts.id.prompt(); } catch (e) { /* the Sign in button is still there */ }
    }
  }
  app.signOut = signOut;

  // Google sign-ins last about an hour. Five minutes before that, ask Google once for a fresh one
  // (usually automatic, no clicks), so an admin page left open does not get signed out.
  function keepSignedIn() {
    if (!state.token || !gsiReady || state.reauthFor === state.token) return;
    if (state.tokenExp - Date.now() > 5 * 60000) return;
    state.reauthFor = state.token;
    try { google.accounts.id.prompt(); } catch (e) { /* falls back to the expiry message */ }
  }

  function loadMe() {
    render();
    return api('me', {}, true).then(function (me) {
      state.me = me;
      if (state.user && !state.user.email) { state.user = { email: me.email, name: me.name }; saveAuth(); }
      var hold = (me.bookings || []).filter(function (b) { return b.status === 'HOLD'; })[0];
      if (hold && !state.hold) state.hold = { booking: hold, payment: me.payment };
      var adminLoad = me.isAdmin && app.startAdmin ? app.startAdmin() : null;
      render();
      // Picked a slot while signed out: once signed in, on to the "Patient details" form.
      if (state.formAfterSignIn) { state.formAfterSignIn = false; if (state.slot) glideToForm(); }
      return adminLoad; // so the loading screen can wait for the admin page's data too
    }, function (e) { state.error = errText(e); render(); });
  }

  // ---------- sign-in counter (footer) ----------
  // How many different Google accounts have signed in so far. The server sends only this number, with the
  // slots and with the admin data; a new account changes the data version, so open pages update it.
  function showSignIns(n) {
    if (typeof n !== 'number') return;
    state.signIns = n;
    var el = $('signInCount');
    if (!el) return;
    el.hidden = !(n > 0);
    el.textContent = t(n === 1 ? 'signIns1' : 'signInsN', { n: new Intl.NumberFormat(state.lang === 'hi' ? 'hi-IN' : 'en-IN').format(n) });
  }
  app.showSignIns = showSignIns;

  // ---------- slots ----------
  // Returns true when the slot the visitor had chosen has just been taken or closed.
  function applySlots(res) {
    state.slots = res;
    state.slotsVersion = res.version || '';
    showSignIns(res.signIns);
    var days = res.days || [];
    if (!state.day || !days.some(function (d) { return d.date === state.day; })) state.day = days.length ? days[0].date : null;
    if (state.slot) {
      var still = findSlot(state.slot.date, state.slot.time);
      if (!still || still.status !== 'open') { state.slot = null; return true; }
    }
    return false;
  }
  function loadSlots() {
    state.slotsError = false;
    return api('slots', {}).then(function (res) { applySlots(res); render(); },
      function () { state.slotsError = true; render(); });
  }

  // Every few seconds: ask the server whether anything changed (a tiny "unchanged" answer when not).
  // On a change, only the slot grid is swapped, so a half-filled form keeps its text and focus.
  var pointerDown = false;
  app.isPointerDown = function () { return pointerDown; };
  function pollSlots() {
    if (state.polling || state.hold || state.done || state.busy || !state.slots || state.slotsError) return;
    state.polling = true;
    api('slots', { since: state.slotsVersion }).then(function (res) {
      state.polling = false;
      if (res.unchanged || pointerDown) return;          // nothing new, or mid-tap: check again next time
      var pausedBefore = !!state.slots.paused;
      var lost = applySlots(res);
      var old = $('slotsBox');
      if (!old || pausedBefore !== !!res.paused) { render(); return; }
      var oldDays = old.querySelector('.days'), scroll = oldDays ? oldDays.scrollLeft : 0;
      var fresh = renderSlots(canBookNow());
      old.replaceWith(fresh);
      var newDays = fresh.querySelector('.days');
      if (newDays) newDays.scrollLeft = scroll;
      if (lost) {
        state.slotLost = true;
        var sb = $('submitBox');
        if (sb) sb.replaceWith(renderSubmit());
        else render();
      }
    }, function () { state.polling = false; });
  }
  function canBookNow() {
    var pending = state.me && (state.me.bookings || []).filter(function (b) { return b.status === 'PENDING'; })[0];
    return !pending && !!state.slots && !state.slots.paused;
  }
  function findSlot(date, time) {
    var d = ((state.slots && state.slots.days) || []).filter(function (x) { return x.date === date; })[0];
    return d && d.slots.filter(function (s) { return s.time === time; })[0];
  }

  // ---------- rendering ----------
  // Admins switch between the admin view (admin section only) and the patient view (booking section only).
  function showAdminView() {
    state.patientView = false;
    render();
    if (app.renderAdmin) app.renderAdmin();
    var a = $('admin');
    if (a) a.scrollIntoView({ behavior: 'smooth' });
  }
  // The doctor works only in the admin view (the switch confused her); the other admins keep "PATIENT VIEW".
  var NO_PATIENT_VIEW = ['doctorabhilashagarg@gmail.com'];
  app.canSwitchView = function () {
    var email = String((state.me && state.me.email) || (state.user && state.user.email) || '').toLowerCase();
    return NO_PATIENT_VIEW.indexOf(email) < 0;
  };
  app.showPatientView = function () {
    if (!app.canSwitchView()) return;
    state.patientView = true;
    render();
    $('book').scrollIntoView({ behavior: 'smooth' });
  };

  // ---------- extra payment (band at the very top of the page while one is open) ----------
  function openExtras() {
    return ((state.token && state.me && state.me.extras) || []).filter(function (x) { return x.status === 'REQUESTED' || x.status === 'CHECKING'; });
  }
  function renderBand() {
    var band = $('extraBand');
    if (!band) return;
    var open = openExtras();
    band.hidden = !open.length;
    clear(band);
    open.forEach(function (x) {
      add(band, h('div', { class: 'wrap xband-in' }, x.status === 'REQUESTED' ? [
        h('div', { class: 'xband-text' },
          h('p', { class: 'xband-title', text: t('xBandTitle', { amount: x.amount }) }),
          h('p', { class: 'xband-for', text: t('xBandFor', { reason: x.reason }) })),
        h('button', { class: 'btn btn-rose', type: 'button', text: t('xBandBtn'), onclick: function (e) { openExtraPay(x, e.currentTarget); } })
      ] : h('p', { class: 'xband-title xband-wait', role: 'status', text: t('xBandChecking', { amount: x.amount, utr: x.utr }) })));
    });
  }
  // QR, UPI ID and the UTR box for an extra payment. The clinic still confirms the money arrived.
  function openExtraPay(x, opener) {
    if ($('extraPay')) return;
    var pay = (state.me && state.me.payment) || (state.slots && state.slots.payment) || { upiId: '' };
    var closeBtn = h('button', { class: 'modal-x', type: 'button', 'aria-label': t('aClose'), title: t('aClose') }, '✕');
    var utrIn = h('input', { id: 'in-xutr', type: 'text', inputmode: 'numeric', autocomplete: 'off', maxlength: '12', pattern: '[0-9]*',
      enterkeyhint: 'done', placeholder: t('utrPh') });
    var errP = h('p', { class: 'notice err', role: 'alert', hidden: true });
    var send = h('button', { class: 'btn btn-rose btn-block', type: 'button', text: t('utrSubmit') });
    utrIn.addEventListener('input', function () { utrIn.value = utrIn.value.replace(/\D/g, '').slice(0, 12); errP.hidden = true; });
    var overlay = h('div', { class: 'modal-backdrop', id: 'extraPay' },
      h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'extraPayTitle' },
        h('div', { class: 'modal-head' }, h('h3', { id: 'extraPayTitle', class: 'pay-title', text: t('payTitle', { fee: x.amount }) }), closeBtn),
        h('p', { class: 'muted', text: t('xBandFor', { reason: x.reason }) }),
        h('div', { class: 'pay-qr' },
          h('img', { src: 'assets/upi-qr.png', alt: t('qrAlt'), width: '240', height: '240' }),
          h('div', { class: 'upi' }, h('span', { text: t('upiId') + ':' }), h('code', { text: pay.upiId }),
            h('button', { class: 'btn btn-light btn-sm', type: 'button', text: t('copy'), onclick: function (e) { copyText(pay.upiId, e.target); } }))),
        h('p', { text: t('payHow', { fee: x.amount }) }),
        h('div', { class: 'field utr', id: 'f-xutr' }, utrHead('in-xutr', false), utrIn,
          h('p', { class: 'small muted' }, t('utrHelp') + ' ',
            h('button', { class: 'linkbtn utr-what', type: 'button', 'aria-haspopup': 'dialog', text: t('utrWhat'),
              onclick: function (e) { openUtrHelp(e.currentTarget); } }))),
        errP, send));
    // Esc closes the "What is UTR?" box first when it is open on top of this one.
    function onKey(e) { if (e.key === 'Escape' && !$('utrHelp')) { e.preventDefault(); close(); } }
    function close() {
      overlay.remove();
      document.removeEventListener('keydown', onKey, true);
      if (opener && opener.isConnected) opener.focus();
    }
    function fail(msg) { errP.textContent = msg; errP.hidden = false; }
    send.addEventListener('click', function () {
      var utr = utrIn.value.replace(/\D/g, '');
      if (!/^\d{12}$/.test(utr)) { fail(t('utrBad')); utrIn.focus(); return; }
      if (utr === EXAMPLE_UTR) { fail(t('eEXAMPLE_UTR')); utrIn.focus(); return; }
      send.disabled = true; clear(send); add(send, [spinner(), t('utrSending')]);
      api('extraUtr', { id: x.id, utr: utr }, true).then(function (res) {
        if (state.me) state.me.extras = res.extras;
        close(); toast(t('xSent')); render();
      }, function (e) {
        send.disabled = false; clear(send); add(send, t('utrSubmit'));
        fail(e.code === 'UTR_USED' ? t('xUtrUsed') : errText(e));
      });
    });
    closeBtn.addEventListener('click', close);
    overlay.addEventListener('click', function (e) { if (e.target === overlay) close(); });
    document.addEventListener('keydown', onKey, true);
    document.body.appendChild(overlay);
    closeBtn.focus();
  }

  function render() {
    var root = $('bookingApp');
    if (!root) return;
    updateHeader();
    renderBand();
    var isAdmin = !!(state.me && state.me.isAdmin);
    if (isAdmin && $('admin')) $('admin').hidden = !!state.patientView;
    // Hero buttons: in the admin view "Check today's slots" replaces "Book an appointment" and "Call".
    var adminView = isAdmin && !state.patientView;
    if ($('ctaToday')) { $('ctaBook').hidden = adminView; $('ctaCall').hidden = adminView; $('ctaToday').hidden = !adminView; }
    // "ADMIN VIEW" sits next to the "Book an appointment" heading while an admin is in patient view.
    var bsw = $('bookViewSwitch');
    if (bsw) {
      clear(bsw);
      if (isAdmin && state.patientView) {
        add(bsw, h('button', { class: 'btn btn-sm btn-outline btn-caps', type: 'button', text: t('aAdminView'), onclick: showAdminView }));
      }
    }
    if (isAdmin && !state.patientView) { $('book').hidden = true; return; }
    $('book').hidden = false;
    clear(root);
    if (!CFG.API_URL || !CFG.CLIENT_ID) { add(root, h('p', { class: 'notice', text: t('notReady') })); return; }
    if (state.slotsError) {
      add(root, h('p', { class: 'notice err', text: t('loadFailed') }),
        h('button', { class: 'btn btn-outline', type: 'button', text: t('retry'), onclick: loadSlots }));
      return;
    }
    if (!state.slots) { add(root, h('p', { class: 'busybar', role: 'status' }, spinner(), t('loading'))); return; }
    if (state.error) add(root, h('p', { class: 'notice err', role: 'alert', text: state.error }));
    if (state.done) { add(root, renderDone()); add(root, renderMine()); return; }
    if (state.hold) { add(root, renderPay()); return; }
    if (state.slots.paused) add(root, h('p', { class: 'notice', text: t('paused') }));
    var pending = state.me && (state.me.bookings || []).filter(function (b) { return b.status === 'PENDING'; })[0];
    if (pending) add(root, h('p', { class: 'notice', text: t('pendingNote', { when: when(pending) }) }));
    var canBook = canBookNow();
    add(root, renderSlots(canBook));
    if (canBook && state.token) { add(root, renderForm()); add(root, renderSubmit()); }
    else if (canBook && state.slot) add(root, h('p', { class: 'notice', role: 'status' }, t('signInFirst'), h('br'), h('small', { text: t('signInBrowser') })));
    add(root, renderMine());
  }
  app.render = render;

  // Form fields that failed the last "Pay" press get a red outline and a message saying what is wrong.
  var FIELD_ERR = { name: 'errName', age: 'errAge', gender: 'errGender', mobile: 'errMobile' };
  function isBad(name) { return (state.bad || []).indexOf(name) >= 0; }
  function fieldErrText(name) {
    if (name !== 'mobile') return t(FIELD_ERR[name]);
    var d = String(state.form.mobile || '').replace(/\D/g, '');
    return !d.length ? t('errMobileEmpty') : d.length === 10 ? t('errMobileStart') : t('errMobile', { n: d.length });
  }
  function fieldErr(name) { return isBad(name) ? h('p', { class: 'field-err', id: 'err-' + name, text: fieldErrText(name) }) : null; }
  // Typing in a field takes its message away (without redrawing, so the keyboard stays open).
  function clearBad(name) {
    if (!isBad(name)) return;
    state.bad = state.bad.filter(function (x) { return x !== name; });
    var f = $('f-' + name), e = $('err-' + name), i = $('in-' + name), m = $('formErr');
    if (f) f.classList.remove('bad');
    if (e) e.remove();
    if (i) { i.removeAttribute('aria-invalid'); i.removeAttribute('aria-describedby'); }
    if (m && !state.bad.length) m.remove();
  }
  function field(name, labelKey, input) {
    if (isBad(name)) { input.setAttribute('aria-invalid', 'true'); input.setAttribute('aria-describedby', 'err-' + name); }
    return h('div', { class: 'field' + (isBad(name) ? ' bad' : ''), id: 'f-' + name },
      h('label', { for: 'in-' + name, text: t(labelKey) }), input, fieldErr(name));
  }
  function choices(name, opts, current, onchange) {
    return h('div', { class: 'choices', role: 'radiogroup' }, opts.map(function (o) {
      return h('label', { class: 'choice' },
        h('input', { type: 'radio', name: name, value: o.value, checked: current === o.value, onchange: function () { onchange(o.value); } }),
        h('span', { text: t(o.key) }));
    }));
  }
  function bindInput(name) {
    return function (e) { state.form[name] = e.target.value; clearBad(name); };
  }
  function markBad(name, bad) { var f = $('f-' + name); if (f) f.classList.toggle('bad', !!bad); }

  function renderForm() {
    var f = state.form;
    var box = h('div', { class: 'step', id: 'formBox' }, h('h3', { text: t('step2') }),
      h('p', { class: 'small muted', text: t('updatesTo', { email: (state.user && state.user.email) || '' }) }));
    var grid = h('div', { class: 'grid2' });
    add(grid, field('name', 'fName', h('input', { id: 'in-name', type: 'text', autocomplete: 'name', maxlength: '60', value: f.name || '', oninput: bindInput('name') })));
    add(grid, field('age', 'fAge', h('input', { id: 'in-age', type: 'number', inputmode: 'numeric', min: '1', max: '110', value: f.age || '', oninput: bindInput('age') })));
    var g = h('fieldset', { class: 'field span2' + (isBad('gender') ? ' bad' : ''), id: 'f-gender' }, h('legend', { text: t('fGender') }),
      choices('gender', [{ value: 'female', key: 'gFemale' }, { value: 'male', key: 'gMale' }], f.gender,
        function (v) { f.gender = v; clearBad('gender'); render(); }), fieldErr('gender'));
    add(grid, g);
    add(grid, field('mobile', 'fMobile', mobileInput(f)));
    add(grid, h('fieldset', { class: 'field', id: 'f-mode' }, h('legend', { text: t('fMode') }),
      choices('mode', [{ value: 'clinic', key: 'mClinic' }, { value: 'online', key: 'mOnline' }], f.mode, function (v) { f.mode = v; })));
    add(grid, h('div', { class: 'field span2', id: 'f-reason' }, h('label', { for: 'in-reason', text: t('fReason') }),
      h('textarea', { id: 'in-reason', maxlength: '300', placeholder: t('reasonPh'), oninput: bindInput('reason') }, f.reason || '')));
    add(box, grid);
    return box;
  }

  // Mobile number box: digits only, 10 at most (like the 12-digit UTR box). A +91, 91 or 0 in front of a
  // pasted or autofilled number is dropped. An 11th typed digit is refused, with a line under the box saying
  // why, so someone who started with 91 notices that the end of the number was cut off.
  function cleanMobile(v) {
    var d = String(v || '').replace(/\D/g, '');
    if (d.length === 12 && d.slice(0, 2) === '91') d = d.slice(2);
    else if (d.length === 11 && d.charAt(0) === '0') d = d.slice(1);
    return d;
  }
  function mobileInput(f) {
    var inp = h('input', { id: 'in-mobile', type: 'tel', inputmode: 'numeric', pattern: '[0-9]*', autocomplete: 'tel-national',
      maxlength: '16', placeholder: t('mobilePh'), value: f.mobile || '' });
    inp.addEventListener('input', function () {
      var d = cleanMobile(inp.value), tooLong = d.length > 10;
      if (tooLong) d = d.slice(0, 10);
      if (inp.value !== d) inp.value = d;
      f.mobile = d;
      clearBad('mobile');
      var note = $('note-mobile');
      if (tooLong && !note) inp.parentNode.insertBefore(h('p', { class: 'field-err', id: 'note-mobile', role: 'status', text: t('mobileMax') }), inp.nextSibling);
      else if (!tooLong && note) note.remove();
    });
    return inp;
  }

  function renderSlots(selectable) {
    var box = h('div', { class: 'step', id: 'slotsBox' }, h('h3', { text: t('step3') }), h('p', { class: 'small muted', text: t('slotRule') }));
    var days = state.slots.days || [];
    if (!days.length) { add(box, h('p', { class: 'notice', text: t('noDays') })); return box; }
    add(box, h('div', { class: 'days', role: 'group' }, days.map(function (d) {
      return h('button', { class: 'day', type: 'button', 'aria-pressed': String(d.date === state.day), onclick: function () { state.day = d.date; render(); } },
        h('b', { text: fmtDay(d.date, { weekday: 'long', day: undefined, month: undefined }) }),
        h('small', { text: fmtDay(d.date, { weekday: undefined, day: 'numeric', month: 'long' }) }));
    })));
    var day = days.filter(function (d) { return d.date === state.day; })[0] || days[0];
    if (day.closed) add(box, h('p', { class: 'notice', text: t('dayClosed') }));
    var labels = { open: 'lOpen', held: 'lHeld', booked: 'lBooked', closed: 'lClosed', past: 'lClosed' };
    add(box, h('div', { class: 'slots' }, day.slots.map(function (s) {
      var chosen = state.slot && state.slot.date === day.date && state.slot.time === s.time;
      return h('button', {
        class: 'slot ' + s.status, type: 'button', disabled: s.status !== 'open' || !selectable,
        'aria-pressed': String(!!chosen), 'aria-label': fmtTime(s.time) + ', ' + t(labels[s.status]),
        onclick: function () {
          // Open Google sign-in straight away (must run inside the tap, or browsers block the window).
          // Signed in: on to the "Patient details" form. Signed out: the same once the sign-in is done.
          var signedIn = !!state.token;
          if (!signedIn) { openSignIn(); state.formAfterSignIn = true; }
          state.slot = { date: day.date, time: s.time }; state.error = ''; state.slotLost = false; render();
          if (signedIn) glideToForm();
        }
      }, fmtTime(s.time), h('small', { text: t(labels[s.status]) }));
    })));
    add(box, h('p', { class: 'legend' },
      h('span', {}, h('i', { class: 'l-open' }), t('lOpen')), h('span', {}, h('i', { class: 'l-held' }), t('lHeld')),
      h('span', {}, h('i', { class: 'l-booked' }), t('lBooked')), h('span', {}, h('i', { class: 'l-closed' }), t('lClosed'))));
    return box;
  }

  function formProblems() {
    var f = state.form, bad = [];
    if (!f.name || f.name.trim().length < 2) bad.push('name');
    var age = Number(f.age);
    if (!(age >= 1 && age <= 110) || Math.floor(age) !== age) bad.push('age');
    if (f.gender !== 'female' && f.gender !== 'male') bad.push('gender');
    var m = String(f.mobile || '').replace(/\D/g, '').replace(/^91(?=\d{10}$)/, '').replace(/^0(?=\d{10}$)/, '');
    if (!/^[6-9]\d{9}$/.test(m)) bad.push('mobile');
    if (!state.slot) bad.push('slot');
    return bad;
  }

  function renderSubmit() {
    var box = h('div', { class: 'step', id: 'submitBox' });
    if (state.slotLost && !state.slot) add(box, h('p', { class: 'notice err', role: 'alert', text: t('eSLOT_TAKEN') }));
    if (state.slot) add(box, h('p', { class: 'muted', text: fmtDay(state.slot.date) + ', ' + fmtTime(state.slot.time) }));
    else add(box, h('p', { class: 'small muted', text: t('pickSlot') }));
    if (state.bad && state.bad.length) add(box, h('p', { class: 'notice err', id: 'formErr', role: 'alert', text: t('errFixAbove') }));
    add(box, h('button', {
      class: 'btn btn-rose btn-block', type: 'button', disabled: state.busy || !state.slot,
      'aria-busy': state.busy ? 'true' : null, onclick: submitHold
    }, state.busy ? spinner() : null, state.busy ? t('submitting') : t('submit', { fee: (state.slots && state.slots.payment && state.slots.payment.fee) || 500 })));
    return box;
  }
  function spinner() { return h('span', { class: 'spin', 'aria-hidden': 'true' }); }
  app.spinner = spinner;

  // Scroll so `el` sits just below the sticky top bar.
  function scrollBelowBar(el, gap) {
    stopGlide();
    window.scrollTo({ top: yBelowBar(el, gap), behavior: 'smooth' });
  }

  // ---------- guided scrolling ----------
  // Scrolls that take the visitor to what matters next. They are animated here (not by CSS smooth
  // scrolling) so their speed can be set: "Book an appointment" goes quickly to the section heading,
  // then slowly over its four notes to the slots. Any touch, wheel or key press stops a glide at once.
  var glideRun = null, glideEndY = null, GLIDE_STOP = ['wheel', 'touchstart', 'pointerdown', 'keydown'];
  function easeOut(p) { return 1 - Math.pow(1 - p, 3); }
  function easeInOut(p) { return p < 0.5 ? 4 * p * p * p : 1 - Math.pow(2 - 2 * p, 3) / 2; }
  function easeGentle(p) { return (1 - Math.cos(Math.PI * p)) / 2; }
  function fastMs(d) { return Math.min(700, Math.max(350, 300 + d * 0.15)); }
  function reduceMotion() { return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); }
  function barHeight() { var bar = document.querySelector('.topbar'); return bar ? bar.offsetHeight : 0; }
  // The page position that puts `el` `gap` px below the sticky top bar (as far as the page can scroll).
  function yBelowBar(el, gap) {
    var y = el.getBoundingClientRect().top + window.pageYOffset - barHeight() - gap;
    return Math.max(0, Math.min(Math.round(y), document.documentElement.scrollHeight - window.innerHeight));
  }
  function stopGlide() {
    if (!glideRun) return;
    cancelAnimationFrame(glideRun.raf); clearTimeout(glideRun.wait);
    GLIDE_STOP.forEach(function (ev) { window.removeEventListener(ev, stopGlide, true); });
    document.documentElement.style.scrollBehavior = '';
    glideRun = null;
  }
  function jumpTo(y) { // for visitors whose phone asks for reduced motion
    stopGlide();
    var s = document.documentElement.style;
    s.scrollBehavior = 'auto';
    void getComputedStyle(document.documentElement).scrollBehavior; // apply it before scrolling, or Chrome may still animate
    window.scrollTo(0, y);
    s.scrollBehavior = '';
  }
  // legs: [{ el: () => element to bring under the top bar, gap, ms: distance => duration, ease, pause, skip: () => true to leave out }]
  // The target is measured again on every frame, so a slot grid redrawn meanwhile doesn't throw it off.
  function glide(legs) {
    stopGlide();
    glideEndY = null;
    var run = glideRun = { raf: 0, wait: 0 }, i = 0;
    GLIDE_STOP.forEach(function (ev) { window.addEventListener(ev, stopGlide, { capture: true, passive: true }); });
    document.documentElement.style.scrollBehavior = 'auto'; // styles.css makes the page scroll smoothly
    void getComputedStyle(document.documentElement).scrollBehavior;
    function next() {
      if (glideRun !== run) return;
      var L = legs[i++];
      if (!L) { glideEndY = window.pageYOffset; stopGlide(); return; }
      var el = !(L.skip && L.skip()) && L.el();
      if (!el) { next(); return; }
      var from = window.pageYOffset, to = yBelowBar(el, L.gap), ms = L.ms(Math.abs(to - from)), t0 = 0;
      if (Math.abs(to - from) < 2) { run.wait = setTimeout(next, L.pause || 0); return; }
      run.raf = requestAnimationFrame(function frame(now) {
        if (glideRun !== run) return;
        if (!t0) t0 = now;
        var p = Math.min(1, (now - t0) / ms), cur = L.el();
        if (cur) to = yBelowBar(cur, L.gap);
        window.scrollTo(0, Math.round(from + (to - from) * L.ease(p)));
        if (p < 1) run.raf = requestAnimationFrame(frame);
        else run.wait = setTimeout(next, L.pause || 0);
      });
    }
    next();
  }
  // Hero "Book an appointment": quickly to the section heading, a short stop, then slowly over the four
  // notes until the slots box reaches the top bar. The slow part is left out when the whole slots box is
  // already on screen (laptops).
  function glideToSlots() {
    var head = document.querySelector('#book .section-head'), panel = $('bookingApp');
    if (!head || !panel) return;
    if ($('bookTitle')) $('bookTitle').focus({ preventScroll: true }); // keyboard users carry on from the booking section
    if (reduceMotion()) { jumpTo(yBelowBar(head, 10)); return; }
    glide([
      { el: function () { return head; }, gap: 10, ms: fastMs, ease: easeOut, pause: 400 },
      { el: function () { return panel; }, gap: 2, ease: easeGentle,
        ms: function (d) { return Math.min(6000, Math.max(2500, d * 16)); },
        skip: function () { return ($('slotsBox') || panel).getBoundingClientRect().bottom <= window.innerHeight; } }
    ]);
  }
  // After a slot is chosen: the "Patient details" form just under the top bar, unless the form and its
  // Pay button are already on screen.
  function glideToForm() {
    var form = $('formBox'), sb = $('submitBox');
    if (!form) return;
    if (sb && form.getBoundingClientRect().top >= barHeight() && sb.getBoundingClientRect().bottom <= window.innerHeight) return;
    if (reduceMotion()) { jumpTo(yBelowBar(form, 2)); return; }
    glide([{ el: function () { return $('formBox'); }, gap: 2, ease: easeInOut,
      ms: function (d) { return Math.min(800, Math.max(400, 300 + d * 0.4)); } }]);
  }
  // Admin hero "Check today's slots": the first day of the slot grid just under the top bar.
  function glideToToday() {
    function target() { return document.querySelector('#adminApp .dayhead') || $('admin'); }
    if (reduceMotion()) { var el = target(); if (el) jumpTo(yBelowBar(el, 12)); return; }
    glide([{ el: target, gap: 12, ms: fastMs, ease: easeInOut }]);
  }
  var ONE_COLUMN = '(max-width: 719px)'; // phones: the payment box is one column (styles.css: two from 720px)

  // Male patients can book only an online video call. Explained in a dialog when Pay is pressed.
  function openMaleDialog() {
    if ($('maleDialog')) return;
    var closeBtn = h('button', { class: 'modal-x', type: 'button', 'aria-label': t('aClose'), title: t('aClose') }, '✕');
    var okBtn = h('button', { class: 'btn btn-green btn-sm', type: 'button', text: t('utrGotIt') });
    var overlay = h('div', { class: 'modal-backdrop', id: 'maleDialog' },
      h('div', { class: 'modal', role: 'alertdialog', 'aria-modal': 'true', 'aria-labelledby': 'maleDialogTitle', 'aria-describedby': 'maleDialogText' },
        h('div', { class: 'modal-head' }, h('h3', { id: 'maleDialogTitle', text: t('maleTitle') }), closeBtn),
        h('p', { id: 'maleDialogText', text: t('maleMsg') }),
        h('p', { class: 'utr-ok' }, okBtn)));
    function onKey(e) { if (e.key === 'Escape') { e.preventDefault(); close(); } }
    function close() {
      overlay.remove();
      document.removeEventListener('keydown', onKey, true);
      // Take the patient to the consultation choice so they can pick the online option.
      var mode = $('f-mode'), online = mode && mode.querySelector('input[value="online"]');
      if (mode) scrollBelowBar(mode, 12);
      if (online) online.focus({ preventScroll: true });
    }
    closeBtn.addEventListener('click', close);
    okBtn.addEventListener('click', close);
    overlay.addEventListener('click', function (e) { if (e.target === overlay) close(); });
    document.addEventListener('keydown', onKey, true);
    document.body.appendChild(overlay);
    okBtn.focus();
  }

  function submitHold() {
    if (state.form.gender === 'male' && state.form.mode !== 'online') { openMaleDialog(); return; }
    var bad = formProblems();
    state.bad = bad.filter(function (k) { return FIELD_ERR[k]; });
    if (state.bad.length) { state.error = ''; render(); showFirstBad(); return; }
    if (bad.length) { state.error = t('pickSlot'); render(); return; }
    var f = state.form;
    state.busy = true; state.error = ''; render();
    // consent: no tick box since 25 Dec (the owner's choice). Pressing Pay books the appointment, and the
    // privacy policy says that booking is the patient's agreement; the server records that time (consentAt).
    api('hold', {
      name: f.name, age: Number(f.age), gender: f.gender, mobile: f.mobile, mode: f.mode, reason: f.reason || '',
      consent: true, date: state.slot.date, time: state.slot.time
    }, true).then(function (res) {
      state.busy = false; state.hold = res; state.slot = null; state.utrDraft = ''; render();
      // Phones: the payment box right under the top bar (note, appointment, Step 1, QR). Wider screens show the whole section.
      if (window.matchMedia(ONE_COLUMN).matches) scrollBelowBar($('bookingApp'), 8);
      else window.scrollTo({ top: $('book').offsetTop - 70, behavior: 'smooth' });
    }, function (e) {
      state.busy = false;
      if (e.code === 'BAD_INPUT' && FIELD_ERR[e.field]) { state.bad = [e.field]; state.error = ''; render(); showFirstBad(); return; }
      state.error = errText(e);
      if (e.code === 'SLOT_TAKEN' || e.code === 'SLOT_CLOSED') state.slot = null;
      render(); loadSlots();
    });
  }
  // Bring the first wrong field into view under the top bar and put the cursor in it.
  function showFirstBad() {
    var f = state.bad && state.bad[0] && $('f-' + state.bad[0]);
    if (!f) return;
    scrollBelowBar(f, 12);
    var i = f.querySelector('input');
    if (!i) return;
    i.focus({ preventScroll: true });
    // cursor after the last character, so Backspace works straight away (number boxes don't allow this)
    try { i.setSelectionRange(i.value.length, i.value.length); } catch (e) { /* type=number */ }
  }

  // Payment box, top to bottom as the patient acts: the two-steps note, the appointment, "Step 1" (pay
  // within m:ss) with the QR and the UPI ID (copy icon) under it, the fee note, then "Step 2" (UTR) and
  // Submit. On wider screens the QR sits in a column on the left.
  function renderPay() {
    var b = state.hold.booking, pay = state.hold.payment || (state.slots && state.slots.payment) || { fee: 500, upiId: '' };
    var box = h('div', { class: 'pay' });
    var copyBtn = h('button', { class: 'copy-btn', type: 'button', 'aria-label': t('copyUpi'), title: t('copyUpi') },
      h('span', { class: 'copy-ico', 'aria-hidden': 'true' }));
    copyBtn.addEventListener('click', function () {
      copyText(pay.upiId, copyBtn, function () {
        toast(t('upiCopied'));
        copyBtn.classList.add('done');
        setTimeout(function () { copyBtn.classList.remove('done'); }, 2000);
      });
    });
    var qr = h('div', { class: 'pay-qr' },
      h('img', { src: 'assets/upi-qr.png', alt: t('qrAlt'), width: '240', height: '240' }),
      h('div', { class: 'upi' }, h('span', { text: t('upiId') + ':' }), h('code', { text: pay.upiId }), copyBtn));
    var left = Date.parse(b.holdExpiresAt) - Date.now();
    // "Step 1" (pay) and "Step 2" (UTR) labels, so a patient in a hurry doesn't stop after paying.
    var timer = h('p', { class: 'timer' + (left <= 0 ? ' out' : ''), id: 'holdTimer' },
      h('span', { class: 'step-tag', text: t('step1Tag') }), h('span', { class: 'timer-text' }));
    // The typed UTR is kept in state so an error message (which redraws this panel) doesn't wipe it.
    // inputmode + pattern [0-9]* bring up the number keypad on Android and iPhone (older iPhones need the pattern).
    var utrIn = h('input', { id: 'in-utr', type: 'text', inputmode: 'numeric', autocomplete: 'off', maxlength: '12', pattern: '[0-9]*', enterkeyhint: 'done',
      placeholder: t('utrPh'), value: state.utrDraft || '' });
    var errP = h('p', { class: 'notice err', role: 'alert', hidden: !state.error, text: state.error });
    var submitBtn = h('button', { class: 'btn btn-rose btn-block', type: 'button', disabled: state.busy, 'aria-busy': state.busy ? 'true' : null },
      state.busy ? spinner() : null, state.busy ? t('utrSending') : t('utrSubmit'));
    submitBtn.addEventListener('click', function () { submitUtr(utrIn.value); });
    utrIn.addEventListener('input', function () {
      utrIn.value = utrIn.value.replace(/\D/g, '').slice(0, 12);
      state.utrDraft = utrIn.value;
    });
    var head = h('div', { class: 'pay-head' },
      h('p', { class: 'muted pay-for', text: t('payFor', { when: when(b), mode: modeLabel(b.mode) }) }),
      timer);
    var rest = h('div', { class: 'pay-rest' },
      h('p', { class: 'notice small fee-note', text: t('bookMeds') }),
      h('div', { class: 'field utr', id: 'f-utr' }, utrHead('in-utr', true), utrIn),
      errP, submitBtn,
      h('p', {}, h('button', { class: 'linkbtn', type: 'button', text: t('otherSlot'), onclick: function () { state.hold = null; state.error = ''; state.utrDraft = ''; render(); loadSlots(); } })));
    add(box, [h('p', { class: 'notice pay-note', text: t('payStepsNote') }), head, qr, rest]);
    startTimer(b, timer, pay.fee);
    return box;
  }
  // The UTR box heading: (Step 2) "UTR / UPI reference number (12 digits)" + "(What is UTR?)" link.
  function utrHead(inputId, withStep) {
    return h('div', { class: 'utr-head' },
      withStep ? h('span', { class: 'step-tag', text: t('step2Tag') }) : null,
      h('label', { for: inputId, text: t('utrLabel') }),
      h('button', { class: 'linkbtn utr-what', type: 'button', 'aria-haspopup': 'dialog', text: '(' + t('utrWhat') + ')',
        onclick: function (e) { openUtrHelp(e.currentTarget); } }));
  }

  // The timer element is created before it is attached to the page, so keep a reference
  // and stop only once it has been shown and then removed by a later render.
  // "What is UTR?" help: explanation plus the three edited app screenshots. Closes with ✕, the
  // button at the bottom, a click outside, or Esc; focus then goes back to the link.
  var UTR_SHOTS = [
    { src: 'assets/utr/amazon-pay.webp', w: 720, h: 1222, cap: 'utrCapAmazon' },
    { src: 'assets/utr/phonepe.webp', w: 720, h: 768, cap: 'utrCapPhonePe' },
    { src: 'assets/utr/paytm.webp', w: 720, h: 1458, cap: 'utrCapPaytm' }
  ];
  function openUtrHelp(opener) {
    if ($('utrHelp')) return;
    var closeBtn = h('button', { class: 'modal-x', type: 'button', 'aria-label': t('aClose'), title: t('aClose') }, '✕');
    var okBtn = h('button', { class: 'btn btn-green btn-sm', type: 'button', text: t('utrGotIt') });
    var overlay = h('div', { class: 'modal-backdrop', id: 'utrHelp' },
      h('div', { class: 'modal modal-wide', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'utrHelpTitle' },
        h('div', { class: 'modal-head' }, h('h3', { id: 'utrHelpTitle', text: t('utrWhatTitle') }), closeBtn),
        h('p', { text: t('utrWhat1') }),
        h('p', { text: t('utrWhat2') }),
        h('div', { class: 'utr-shots' }, UTR_SHOTS.map(function (s) {
          return h('figure', { class: 'utr-shot' },
            h('figcaption', { text: t(s.cap) }),
            h('img', { src: s.src, width: String(s.w), height: String(s.h), alt: t(s.cap), loading: 'lazy', decoding: 'async' }));
        })),
        h('ul', { class: 'utr-notes' }, h('li', { text: t('utrWhat3') }), h('li', { text: t('utrWhat4') }), h('li', { text: t('utrWhat5') })),
        h('p', { class: 'utr-ok' }, okBtn)));
    function onKey(e) { if (e.key === 'Escape') { e.preventDefault(); close(); } }
    function close() {
      overlay.remove();
      document.removeEventListener('keydown', onKey, true);
      var back = opener && opener.isConnected ? opener : document.querySelector('#f-utr .utr-what');
      if (back) back.focus();
    }
    closeBtn.addEventListener('click', close);
    okBtn.addEventListener('click', close);
    overlay.addEventListener('click', function (e) { if (e.target === overlay) close(); });
    document.addEventListener('keydown', onKey, true);
    document.body.appendChild(overlay);
    closeBtn.focus();
  }

  function startTimer(b, el, fee) {
    clearInterval(state.timer);
    function tick() {
      if (el._seen && !el.isConnected) { clearInterval(state.timer); return; }
      if (el.isConnected) el._seen = true;
      var ms = Date.parse(b.holdExpiresAt) - Date.now();
      if (ms <= 0) {
        el.className = 'notice';
        el.textContent = t('timeUp');
        clearInterval(state.timer);
        return;
      }
      var s = Math.ceil(ms / 1000), mm = Math.floor(s / 60), ss = s % 60;
      (el.querySelector('.timer-text') || el).textContent = t('payTimer', { fee: fee, left: mm + ':' + (ss < 10 ? '0' : '') + ss });
    }
    tick();
    state.timer = setInterval(tick, 1000);
  }

  // done: what to show once copied (default: the button reads "Copied" for 2 seconds).
  function copyText(text, btn, done) {
    function ok() {
      if (done) { done(); return; }
      btn.textContent = t('copied'); setTimeout(function () { btn.textContent = t('copy'); }, 2000);
    }
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(ok, fallback);
    else fallback();
    function fallback() {
      var ta = h('textarea', {}, text);
      document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); ok(); } catch (e) { /* user can copy by hand */ }
      ta.remove();
    }
  }
  app.copyText = copyText;

  // The made-up UTR shown in the "What is UTR?" pictures (the server refuses it too).
  var EXAMPLE_UTR = '123456789012';
  function submitUtr(value) {
    var utr = String(value || '').replace(/\D/g, '');
    state.utrDraft = utr;
    if (!/^\d{12}$/.test(utr)) { state.error = t('utrBad'); markBad('utr', true); render(); return; }
    if (utr === EXAMPLE_UTR) { state.error = t('eEXAMPLE_UTR'); render(); return; }
    state.busy = true; state.error = ''; render();
    api('utr', { id: state.hold.booking.id, utr: utr }, true).then(function (res) {
      state.busy = false; state.done = res.booking; state.hold = null; state.utrDraft = ''; render();
      // Back to the top of the section so the "We've received your request" box is in view.
      window.scrollTo({ top: $('book').offsetTop - 70, behavior: 'smooth' });
      loadSlots(); if (state.token) api('me', {}, true).then(function (me) { state.me = me; render(); }, function () {});
    }, function (e) {
      state.busy = false; state.error = errText(e);
      if (e.code === 'LATE_SLOT_GONE' || e.code === 'HOLD_EXPIRED') { state.hold = null; loadSlots(); }
      render();
    });
  }

  function renderDone() {
    return h('div', { class: 'done' },
      h('div', { class: 'tick', 'aria-hidden': 'true', text: '✓' }),
      h('h3', { text: t('doneTitle') }),
      h('p', { text: t('doneText', { email: (state.user && state.user.email) || '' }) }),
      h('p', { class: 'muted', text: when(state.done) + ' · ' + modeLabel(state.done.mode) }));
  }

  function todayIst() { return new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10); }
  // One appointment in "My appointments" or "My history": date, status, details, Meet and prescription links.
  function bookingItem(b, withExtras) {
    var extras = withExtras ? ((state.me && state.me.extras) || []).filter(function (x) { return x.bookingId === b.id; }) : [];
    var links = [];
    if (b.meetLink) links.push(h('a', { class: 'btn btn-green btn-sm', href: b.meetLink, target: '_blank', rel: 'noopener', text: t('joinMeet') }));
    if (b.rxLink) links.push(h('a', { class: 'btn btn-outline btn-sm', href: b.rxLink, target: '_blank', rel: 'noopener', text: t('viewRx') }));
    return h('li', { class: 'item' },
      h('div', { class: 'item-head' }, h('b', { text: when(b) }), h('span', { class: 'badge s-' + b.status, text: t('s' + b.status) })),
      h('p', { class: 'small muted', text: modeLabel(b.mode) + ' · ' + b.name + (b.utr ? ' · UTR ' + b.utr : '') }),
      links.length ? h('div', { class: 'actions' }, links) : null,
      extras.length ? h('ul', { class: 'hist-extras' }, extras.map(function (x) {
        return h('li', {},
          h('span', { text: t('histExtra', { amount: x.amount, reason: x.reason }) + ' ' }),
          h('span', { class: 'badge ' + ({ REQUESTED: 's-HOLD', CHECKING: 's-PENDING', PAID: 's-CONFIRMED' }[x.status] || ''), text: t('px' + x.status) }),
          x.status === 'REQUESTED' ? h('button', { class: 'linkbtn', type: 'button', text: t('xBandBtn'), onclick: function (e) { openExtraPay(x, e.currentTarget); } }) : null);
      })) : null);
  }
  // "My appointments" under the form: only what is still ahead (today's stays all day for the Meet link) or waiting.
  function renderMine() {
    var today = todayIst();
    var list = (state.me && state.me.bookings || []).filter(function (b) {
      return b.status === 'PENDING' || b.status === 'HOLD' || (b.status === 'CONFIRMED' && b.date >= today);
    });
    if (!list.length) return null;
    var box = h('div', { class: 'step' }, h('h3', { text: t('myTitle') }));
    add(box, h('ul', { class: 'list' }, list.map(function (b) { return bookingItem(b, false); })));
    add(box, h('p', { class: 'small muted' }, t('cancelInfo') + ' ',
      h('button', { class: 'linkbtn', type: 'button', text: t('seeHistory'), onclick: function (e) { openHistory(e.currentTarget); } })));
    return box;
  }

  // ---------- ☰ menu (My history, Sign out) ----------
  function setMenu(open) {
    var m = $('topMenu'), b = $('menuBtn');
    if (!m || !b) return;
    m.hidden = !open;
    b.setAttribute('aria-expanded', String(open));
    if (open) { var first = m.querySelector('button'); if (first) first.focus(); }
  }
  function initMenu() {
    var btn = $('menuBtn'), menu = $('topMenu');
    btn.addEventListener('click', function (e) { e.stopPropagation(); setMenu(menu.hidden); });
    $('menuHistory').addEventListener('click', function () { setMenu(false); openHistory(btn); });
    document.addEventListener('click', function (e) { if (!menu.hidden && !menu.contains(e.target)) setMenu(false); });
    menu.addEventListener('keydown', function (e) {
      var items = Array.prototype.slice.call(menu.querySelectorAll('button')), i = items.indexOf(document.activeElement);
      if (e.key === 'Escape') { e.preventDefault(); setMenu(false); btn.focus(); }
      else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length].focus();
      }
    });
  }
  // All the patient's appointments (newest first) with their Meet links, prescriptions and extra payments.
  function openHistory(opener) {
    if ($('historyDialog')) return;
    var list = (state.me && state.me.bookings) || [];
    var closeBtn = h('button', { class: 'modal-x', type: 'button', 'aria-label': t('aClose'), title: t('aClose') }, '✕');
    var overlay = h('div', { class: 'modal-backdrop', id: 'historyDialog' },
      h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'historyTitle' },
        h('div', { class: 'modal-head' }, h('h3', { id: 'historyTitle', text: t('myHistory') }), closeBtn),
        list.length ? h('ul', { class: 'list' }, list.map(function (b) { return bookingItem(b, true); }))
          : h('p', { class: 'muted', text: state.me ? t('histEmpty') : t('loading') }),
        h('p', { class: 'small muted', text: t('cancelInfo') })));
    function onKey(e) { if (e.key === 'Escape' && !$('extraPay') && !$('utrHelp')) { e.preventDefault(); close(); } }
    function close() {
      overlay.remove();
      document.removeEventListener('keydown', onKey, true);
      if (opener && opener.isConnected) opener.focus();
    }
    closeBtn.addEventListener('click', close);
    overlay.addEventListener('click', function (e) { if (e.target === overlay) close(); });
    document.addEventListener('keydown', onKey, true);
    document.body.appendChild(overlay);
    closeBtn.focus();
  }

  // ---------- loading screen ----------
  // #splash (index.html) covers the page from the first paint and goes once the first slot answer is in
  // (for someone already signed in in this tab: also their bookings and, for the doctor, the admin data),
  // so the page appears complete. If the server is very slow it goes after SPLASH_MAX_MS anyway and the
  // booking box shows its own spinner until the slots arrive. styles.css hides it at the same time on its own.
  var SPLASH_MAX_MS = 20000;
  function hideSplash() {
    document.documentElement.classList.remove('splash-lock');
    var el = $('splash');
    if (!el || el.classList.contains('splash-done')) return;
    el.classList.add('splash-done');
    setTimeout(function () { el.remove(); }, 400);
  }

  // ---------- start ----------
  function start() {
    if ($('splash')) {
      document.documentElement.classList.add('splash-lock');
      setTimeout(hideSplash, Math.max(0, SPLASH_MAX_MS - performance.now()));
    }
    var saved = localStorage.getItem('ibhan.lang');
    if (saved === 'en' || saved === 'hi') state.lang = saved;
    $('langBtn').addEventListener('click', function () {
      state.lang = state.lang === 'hi' ? 'en' : 'hi';
      localStorage.setItem('ibhan.lang', state.lang);
      applyLang();
    });
    $('topSignOut').addEventListener('click', function () { setMenu(false); signOut(); });
    initMenu();
    var bookBtn = $('ctaBook'), todayBtn = $('ctaToday');
    if (bookBtn) bookBtn.addEventListener('click', function (e) { e.preventDefault(); glideToSlots(); });
    if (todayBtn) todayBtn.addEventListener('click', function () {
      var shown = app.showTodaySlots ? app.showTodaySlots() : Promise.resolve(false);
      glideToToday();
      // When the booking window had to be fetched first, follow the grid once it is drawn (unless the admin has scrolled since).
      shown.then(function (fetched) {
        if (fetched && !glideRun && glideEndY !== null && Math.abs(window.pageYOffset - glideEndY) < 2) glideToToday();
      });
    });
    sessionStorage.removeItem('ibhan.idToken'); // older storage key
    restoreAuth();
    applyLang();
    if (CFG.API_URL && CFG.CLIENT_ID) {
      var first = [loadSlots()];
      if (state.token) first.push(loadMe());
      Promise.all(first.map(function (p) { return p.then(null, function () {}); })).then(hideSplash, hideSplash);
      var tries = 0;
      (function waitGsi() {
        if (window.google && google.accounts && google.accounts.id) initGsi();
        else if (tries++ < 50) setTimeout(waitGsi, 200);
      })();
      document.addEventListener('pointerdown', function () { pointerDown = true; }, true);
      ['pointerup', 'pointercancel'].forEach(function (ev) {
        document.addEventListener(ev, function () { setTimeout(function () { pointerDown = false; }, 50); }, true);
      });
      setInterval(tick, POLL_MS);
      document.addEventListener('visibilitychange', function () { if (!document.hidden) tick(); });
    } else hideSplash();
  }

  // Live updates: every POLL_MS while the page is on screen (paused in background tabs).
  var POLL_MS = 5000;
  function tick() {
    if (document.hidden) return;
    keepSignedIn();
    if (state.me && state.me.isAdmin && !state.patientView) { if (app.pollAdmin) app.pollAdmin(); }
    else pollSlots();
  }
  app.loadSlots = loadSlots;
  app.loadMe = loadMe;
  // Deferred scripts run before DOMContentLoaded, so admin.js is loaded by the time start() runs.
  if (document.readyState === 'complete') start();
  else document.addEventListener('DOMContentLoaded', start);
})();
