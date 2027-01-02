/*
 * POD IoT operations dashboard - a browser client of the API (same origin, no extra backend).
 * Every action is a normal API call with the user's bearer token; the API enforces authentication
 * and roles. The page only hides buttons the role cannot use.
 * Tokens live in sessionStorage (cleared when the tab closes). All API data is HTML-escaped.
 */
(() => {
  'use strict';

  const $ = (sel, root = document) => root.querySelector(sel);
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (t) => (t ? new Date(t).toLocaleString() : '—');
  const badge = (v) => `<span class="badge ${esc(v)}">${esc(v)}</span>`;
  const testTag = (d) => (d.isTest ? ' <span class="badge TEST" title="Test device: no notifications, not counted in the overview">TEST</span>' : '');

  const session = {
    get access() { return sessionStorage.getItem('access'); },
    get refresh() { return sessionStorage.getItem('refresh'); },
    get user() { return JSON.parse(sessionStorage.getItem('user') || 'null'); },
    save(tokens) {
      sessionStorage.setItem('access', tokens.accessToken);
      sessionStorage.setItem('refresh', tokens.refreshToken);
    },
    clear() { sessionStorage.clear(); },
  };
  const role = () => session.user?.role;
  const isAdmin = () => role() === 'ADMIN';
  const canOperate = () => role() === 'ADMIN' || role() === 'OPERATOR';

  function toast(text) {
    const t = $('#toast');
    t.textContent = text;
    t.style.display = 'block';
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => (t.style.display = 'none'), 4000);
  }

  // ------------------------------------------------------------------ API client

  let refreshing = null;
  async function refreshTokens() {
    if (!session.refresh) return false;
    refreshing ??= fetch('/api/v1/auth/refresh', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken: session.refresh }),
    })
      .then(async (r) => (r.ok ? (session.save(await r.json()), true) : false))
      .finally(() => (refreshing = null));
    return refreshing;
  }

  async function api(method, path, body, retry = true) {
    const res = await fetch('/api/v1' + path, {
      method,
      headers: { 'Content-Type': 'application/json', ...(session.access ? { Authorization: 'Bearer ' + session.access } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (res.status === 401 && retry && path !== '/auth/login' && (await refreshTokens())) {
      return api(method, path, body, false); // access token expired: rotated refresh token, retry once
    }
    if (res.status === 401 && path !== '/auth/login') {
      logout('Session ended, please sign in again');
      throw new Error('Unauthorized');
    }
    const data = res.status === 204 ? null : await res.json().catch(() => null);
    if (!res.ok) {
      const fields = data?.errors?.map((e) => `${e.field}: ${e.messages.join(', ')}`).join('; ');
      throw new Error(`${res.status} ${data?.detail || res.statusText}${fields ? ' — ' + fields : ''}`);
    }
    return data;
  }

  // ------------------------------------------------------------------ login / layout

  async function login(form) {
    try {
      const tokens = await api('POST', '/auth/login', { email: form.email.value.trim(), password: form.password.value });
      session.save(tokens);
      sessionStorage.setItem('user', JSON.stringify(await api('GET', '/auth/me')));
      form.reset();
      start();
    } catch (e) {
      toast(e.message.replace(/^\d+ /, ''));
    }
  }

  async function logout(message) {
    const refresh = session.refresh;
    session.clear();
    if (refresh) fetch('/api/v1/auth/logout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refreshToken: refresh }) });
    start();
    if (message) toast(message);
  }

  function start() {
    const signedIn = !!session.access && !!session.user;
    $('#login').hidden = signedIn;
    $('#nav').hidden = !signedIn;
    $('#main').hidden = !signedIn;
    $('#who').innerHTML = signedIn ? `${esc(session.user.email)} · ${badge(session.user.role)} <button data-action="logout">Sign out</button>` : '';
    document.querySelectorAll('[data-role]').forEach((el) => (el.hidden = el.dataset.role !== role()));
    if (signedIn) show(location.hash.slice(1) || 'overview');
  }

  const views = { overview, devices, alerts, rules, users, notifications, system };
  let current = 'overview';
  let timer;
  const DEVICE_REFRESH_MS = 10000;
  document.documentElement.style.setProperty('--fresh-fade', `${(DEVICE_REFRESH_MS - 2000) / 1000}s`); // plain again 2 s before the next update

  function show(name, arg) {
    const [view, param] = name.split('/');
    current = views[view] ? view : 'overview';
    document.querySelectorAll('nav button').forEach((b) => b.classList.toggle('active', b.dataset.view === current));
    history.replaceState(null, '', '#' + (param ? `${current}/${param}` : current));
    clearInterval(timer);
    if (current === 'devices' && param) {
      const id = decodeURIComponent(param);
      deviceDetail(id).catch((e) => toast(e.message));
      timer = setInterval(() => refreshDevice(id).catch(() => {}), DEVICE_REFRESH_MS);
      return;
    }
    views[current](arg).catch((e) => toast(e.message));
    if (current === 'overview') timer = setInterval(() => overview().catch(() => {}), 10000);
    // lists follow the fleet too: new devices / alerts and status changes appear without a reload
    if (current === 'devices') timer = setInterval(() => devicesBody().catch(() => {}), DEVICE_REFRESH_MS);
    if (current === 'alerts') timer = setInterval(() => alertsBody().catch(() => {}), DEVICE_REFRESH_MS);
  }

  // ------------------------------------------------------------------ overview

  async function overview() {
    const [s, open] = await Promise.all([api('GET', '/dashboard/summary'), api('GET', '/alerts?status=OPEN&limit=10')]);
    const d = s.devices;
    $('#main').innerHTML = `
      <div class="tiles">
        ${[['Devices', d.total], ['Online', d.online], ['Stale', d.stale], ['Offline', d.offline], ['Never seen', d.neverSeen],
           ['Disabled', d.disabled], ['Alerting devices', d.alerting], ['Open alerts', s.alerts.open], ['Acknowledged', s.alerts.acknowledged]]
          .map(([k, v]) => `<div class="tile"><b>${esc(v)}</b><span>${esc(k)}</span></div>`).join('')}
      </div>
      <div class="card"><h2>Open alerts</h2>${alertTable(open.data)}</div>
      ${s.testDevices ? `<p class="hint">${esc(s.testDevices)} test device(s) are not counted above. ${isAdmin() ? '<a href="#system">System → Delete test data</a>' : ''}</p>` : ''}
      <p class="muted">Status rule: online = ${esc(s.statusRule.online)}; offline = ${esc(s.statusRule.offline)}. Updated ${fmt(s.generatedAt)} (refreshes every 10 s).</p>`;
  }

  // ------------------------------------------------------------------ devices

  const deviceFilter = { q: '', site: '', status: '', page: 1, archived: false };

  async function devices() {
    $('#main').innerHTML = `
      <div class="card">
        <h2>Devices</h2>
        <form class="row" id="deviceFilter">
          <label>Search<input name="q" value="${esc(deviceFilter.q)}" placeholder="ID or name"></label>
          <label>Site<input name="site" value="${esc(deviceFilter.site)}"></label>
          <label>Status<select name="status">${['', 'ONLINE', 'STALE', 'OFFLINE', 'NEVER_SEEN', 'DISABLED']
            .map((s) => `<option ${s === deviceFilter.status ? 'selected' : ''} value="${s}">${s || 'any'}</option>`).join('')}</select></label>
          <button type="submit">Filter</button>
          ${isAdmin() && !deviceFilter.archived ? '<button type="button" class="primary" data-action="register">Register device</button>' : ''}
          <button type="button" data-action="archiveView" id="archiveBtn">${deviceFilter.archived ? '← Back to devices' : '🗄 Archive'}</button>
        </form>
        ${deviceFilter.archived ? `<p class="hint archive-note">🗄 <b>Archive</b>: devices removed from the fleet. They send nothing (keys refused), are left out of every count, and their history stays readable.
          <b>Restore</b> brings one back (disabled, enable it on its page); <b>Delete permanently</b> removes it with all its readings and alerts (it also happens by itself on the date shown).</p>` : ''}
      </div>
      <div class="card"><div id="liveLine" class="liveline"></div><div id="listBody" class="muted">Loading…</div></div>`;
    await devicesBody();
  }

  async function devicesBody() {
    const qs = new URLSearchParams({ page: deviceFilter.page, limit: 20 });
    for (const k of ['q', 'site', 'status']) if (deviceFilter[k]) qs.set(k, deviceFilter[k]);
    if (deviceFilter.archived) qs.set('archived', 'true');
    const [res, arc] = await Promise.all([
      api('GET', '/devices?' + qs),
      deviceFilter.archived ? null : api('GET', '/devices?archived=true&limit=1'),
    ]);
    if (!$('#listBody')) return;
    archiveRetention = res.meta.archiveRetentionDays ?? archiveRetention;
    if (arc && $('#archiveBtn')) $('#archiveBtn').textContent = `🗄 Archive (${arc.meta.total})`;
    if (deviceFilter.archived) return archiveBody(res, qs);
    const fresh = listChanges('devices', qs, res.data, (d) => d.deviceId, (d) => [d.name, d.site, d.status, d.lastSeenAt, d.openAlerts].join('|'));
    $('#listBody').className = '';
    $('#listBody').innerHTML = `
        <table>
          <tr><th>Device</th><th>Name</th><th>Site</th><th>Status</th><th>Last seen</th><th>Open alerts</th></tr>
          ${res.data.map((d) => `<tr class="click${fresh.has(d.deviceId) ? ' fresh' : ''}" data-device="${esc(d.deviceId)}">
            <td><b>${esc(d.deviceId)}</b>${testTag(d)}</td><td>${esc(d.name)}</td><td>${esc(d.site)}</td><td>${badge(d.status)}</td>
            <td>${fmt(d.lastSeenAt)}</td><td>${esc(d.openAlerts)}</td></tr>`).join('') || '<tr><td colspan="6" class="muted">No devices</td></tr>'}
        </table>
        <div class="row">
          <button data-action="page" data-delta="-1" ${res.meta.page <= 1 ? 'disabled' : ''}>Previous</button>
          <span class="muted">Page ${res.meta.page} of ${Math.max(res.meta.totalPages, 1)} · ${res.meta.total} devices</span>
          <button data-action="page" data-delta="1" ${res.meta.page >= res.meta.totalPages ? 'disabled' : ''}>Next</button>
        </div>`;
    liveLine();
  }

  let archiveRetention = 0; // days; from the API (ARCHIVE_RETENTION_DAYS)
  const archiveDays = () => archiveRetention;

  function archiveBody(res, qs) {
    const fresh = listChanges('archived devices', qs, res.data, (d) => d.deviceId, (d) => d.archivedAt);
    $('#listBody').className = '';
    $('#listBody').innerHTML = `
        <table>
          <tr><th>Device</th><th>Name</th><th>Site</th><th>Archived</th><th>Deleted for good</th><th></th></tr>
          ${res.data.map((d) => `<tr class="${fresh.has(d.deviceId) ? 'fresh' : ''}">
            <td><a href="#devices/${esc(d.deviceId)}"><b>${esc(d.deviceId)}</b></a>${testTag(d)}</td><td>${esc(d.name)}</td><td>${esc(d.site)}</td>
            <td>${fmt(d.archivedAt)}</td><td>${d.deleteAfter ? fmt(d.deleteAfter) : '<span class="muted">only by hand</span>'}</td>
            <td class="nowrap">${isAdmin() ? `<button data-action="restoreDevice" data-id="${esc(d.deviceId)}">Restore</button>
              <button class="danger" data-action="purgeDevice" data-id="${esc(d.deviceId)}">Delete permanently</button>` : ''}</td></tr>`).join('') ||
            '<tr><td colspan="6" class="muted">The archive is empty.</td></tr>'}
        </table>
        <div class="row">
          <button data-action="page" data-delta="-1" ${res.meta.page <= 1 ? 'disabled' : ''}>Previous</button>
          <span class="muted">Page ${res.meta.page} of ${Math.max(res.meta.totalPages, 1)} · ${res.meta.total} archived</span>
          <button data-action="page" data-delta="1" ${res.meta.page >= res.meta.totalPages ? 'disabled' : ''}>Next</button>
        </div>`;
    liveLine();
  }

  function archiveForm(id) {
    openModal(`
      <h2>Archive ${esc(id)}?</h2>
      <ul class="hint">
        <li>It disappears from the device list and from every count on the Overview.</li>
        <li>Its key is refused at once (the device gets 401), and its open alerts are resolved.</li>
        <li>Its readings and alerts stay readable in the <b>🗄 Archive</b> until it is deleted permanently${archiveDays() ? ` (by hand, or by itself after ${archiveDays()} days)` : ' (by hand)'}.</li>
        <li>You can restore it from the archive.</li>
      </ul>
      <div class="row"><button class="danger" data-action="archiveDo" data-id="${esc(id)}">Archive device</button><button data-action="close">Cancel</button></div>`);
  }

  function purgeForm(id) {
    openModal(`
      <h2>Delete ${esc(id)} permanently?</h2>
      <p>This removes the device, its keys, <b>all its readings</b>, quarantined readings, alerts and device rules. It cannot be undone
        (download a backup on the System page first if you may need the data).</p>
      <form id="purgeForm" data-id="${esc(id)}">
        <label>Type the device ID to confirm<input name="confirm" autocomplete="off" placeholder="${esc(id)}" required></label>
        <div class="row"><button class="danger" type="submit">Delete permanently</button><button type="button" data-action="close">Cancel</button></div>
      </form>`);
  }

  function registerForm() {
    openModal(`
      <h2>Register device</h2>
      <form id="registerForm">
        <label>Device ID<input name="deviceId" required placeholder="POD-LOOP-010"></label>
        <label>Name<input name="name" required></label>
        <label>Site<input name="site" required></label>
        <label>Location<input name="location"></label>
        <label>Reporting interval (s)<input name="reportingIntervalSec" type="number" min="5" max="86400" value="60"></label>
        <label>Metadata (JSON)<textarea name="metadata">{"model": "PX-200"}</textarea></label>
        <label class="check"><input type="checkbox" name="isTest"> Test device (no notifications, not counted, removed by “Delete test data”)</label>
        <div class="row"><button class="primary" type="submit">Register</button><button type="button" data-action="close">Cancel</button></div>
      </form>`);
  }

  async function register(form) {
    try {
      const body = {
        deviceId: form.deviceId.value,
        name: form.name.value,
        site: form.site.value,
        reportingIntervalSec: Number(form.reportingIntervalSec.value),
        metadata: JSON.parse(form.metadata.value || '{}'),
        isTest: form.isTest.checked,
      };
      if (form.location.value) body.location = form.location.value;
      const res = await api('POST', '/devices', body);
      showKey(`Device ${res.device.deviceId} registered`, res.apiKey);
    } catch (e) {
      toast(e instanceof SyntaxError ? 'Metadata must be valid JSON' : e.message);
    }
  }

  function showKey(title, key) {
    openModal(`
      <h2>${esc(title)}</h2>
      <p><b>Device API key — shown only this once.</b> Put it on the device (header <code>X-Device-Key</code>). Only a hash is stored; if it is lost, rotate it.</p>
      <div class="key" id="theKey">${esc(key)}</div>
      <div class="row"><button class="primary" data-action="copy">Copy key</button><button data-action="close">I stored it</button></div>`);
  }

  let editing = null;
  function editForm(d) {
    editing = d.deviceId;
    openModal(`
      <h2>Edit ${esc(d.deviceId)}</h2>
      <form id="editForm">
        <label>Name<input name="name" required maxlength="120" value="${esc(d.name)}"></label>
        <label>Site<input name="site" required maxlength="120" value="${esc(d.site)}"></label>
        <label>Location<input name="location" maxlength="200" value="${esc(d.location || '')}"></label>
        <label>Reporting interval (seconds, 5 to 86400)<input name="reportingIntervalSec" type="number" min="5" max="86400" required value="${esc(d.reportingIntervalSec)}"></label>
        <p class="hint">How often the device is expected to report. ONLINE = seen within 2× this, OFFLINE (with an alert) after 5×.
          Change it on the device too (the simulator follows this setting by itself), or its status will be wrong.</p>
        <div class="row"><button class="primary" type="submit">Save</button><button type="button" data-action="close">Cancel</button></div>
      </form>`);
  }

  const readingQuery = { parameter: '', from: '', to: '', order: 'desc', cursor: null, history: [] };

  async function deviceDetail(id) {
    const d = await api('GET', '/devices/' + encodeURIComponent(id));
    const [q, rules] = await Promise.all([api('GET', `/devices/${encodeURIComponent(id)}/quarantine?limit=10`), api('GET', '/alert-rules')]);
    // rules that apply to this device: readings that break one are shown red in the table
    deviceRules = rules.filter((r) => r.isActive && (!r.device || r.device.deviceUid === d.deviceId));
    archiveRetention = d.archiveRetentionDays ?? archiveRetention;
    $('#main').innerHTML = `
      <p><button data-action="back" data-archived="${d.archivedAt ? 'true' : ''}">← ${d.archivedAt ? 'Archive' : 'All devices'}</button></p>
      ${d.archivedAt ? `<div class="card archived-banner">🗄 <b>Archived</b> on ${fmt(d.archivedAt)}: it sends nothing and is left out of every count.
        ${d.deleteAfter ? `Deleted permanently on <b>${fmt(d.deleteAfter)}</b> unless restored.` : ''}
        ${isAdmin() ? `<span class="row" style="display:inline-flex;margin-left:8px"><button data-action="restoreDevice" data-id="${esc(d.deviceId)}">Restore</button>
          <button class="danger" data-action="purgeDevice" data-id="${esc(d.deviceId)}">Delete permanently</button></span>` : ''}</div>` : ''}
      <div class="grid2">
        <div class="card">
          <h2>${esc(d.deviceId)} <span id="devStatus">${badge(d.status)}</span>${testTag(d)}</h2>
          <table>
            <tr><th>Name</th><td>${esc(d.name)}</td></tr>
            <tr><th>Site / location</th><td>${esc(d.site)} / ${esc(d.location)}</td></tr>
            <tr><th>Reporting interval</th><td>${esc(d.reportingIntervalSec)} s (online ≤ ${esc(d.statusRule.onlineWithinSec)} s, offline after ${esc(d.statusRule.offlineAfterSec)} s)</td></tr>
            <tr><th>Last seen</th><td id="devSeen">${fmt(d.lastSeenAt)}</td></tr>
            <tr><th>Open alerts</th><td id="devAlerts">${esc(d.openAlerts)}</td></tr>
            <tr><th>Metadata</th><td><pre>${esc(JSON.stringify(d.metadata))}</pre></td></tr>
          </table>
          ${isAdmin() && !d.archivedAt ? `<div class="row"><button data-action="editDevice" data-id="${esc(d.deviceId)}">Edit</button>
            <button data-action="toggleActive" data-id="${esc(d.deviceId)}" data-active="${d.isActive}">${d.isActive ? 'Disable device' : 'Enable device'}</button>
            <button class="danger" data-action="archiveDevice" data-id="${esc(d.deviceId)}">Archive (delete)</button></div>` : ''}
        </div>
        <div class="card">
          <h2>Latest values</h2>
          <table id="latestVals">${latestRows(d.latestReadings, null)}</table>
          <h2 style="margin-top:16px">API keys</h2>
          <table>
            <tr><th>Prefix</th><th>Created</th><th>Last used</th><th>State</th><th></th></tr>
            ${d.keys.map((k) => `<tr><td><code>${esc(k.prefix)}</code></td><td>${fmt(k.createdAt)}</td><td>${fmt(k.lastUsedAt)}</td>
              <td>${k.active ? (k.expiresAt ? 'active until ' + fmt(k.expiresAt) : 'active') : k.revokedAt ? 'revoked' : 'expired'}</td>
              <td>${isAdmin() && k.active ? `<button class="danger" data-action="revoke" data-id="${esc(d.deviceId)}" data-key="${esc(k.id)}">Revoke</button>` : ''}</td></tr>`).join('')}
          </table>
          ${isAdmin() ? `<div class="row"><button data-action="rotate" data-id="${esc(d.deviceId)}">Rotate key</button></div>` : ''}
        </div>
      </div>
      ${chartsCard(d.deviceId)}
      <div class="card">
        <h2>Readings</h2>
        <form class="row" id="readingForm" data-id="${esc(d.deviceId)}">
          <label>Parameter<select name="parameter"><option value="">all</option>${d.latestReadings
            .map((r) => `<option ${r.parameter === readingQuery.parameter ? 'selected' : ''}>${esc(r.parameter)}</option>`).join('')}</select></label>
          <label>From<input name="from" type="datetime-local" value="${esc(readingQuery.from)}"></label>
          <label>To<input name="to" type="datetime-local" value="${esc(readingQuery.to)}"></label>
          <label>Order<select name="order"><option value="desc">newest first</option><option value="asc" ${readingQuery.order === 'asc' ? 'selected' : ''}>oldest first</option></select></label>
          <button type="submit">Search</button>
        </form>
        <div id="liveLine" class="liveline" aria-live="polite"></div>
        <div id="readings" class="muted" style="margin-top:10px">Defaults: last 24 hours, newest first, 25 per page.</div>
      </div>
      <div class="card">
        <h2>Quarantined readings (latest 10)</h2>
        <table><tr><th>Received</th><th>Reason</th><th>Payload</th></tr>
          ${q.data.map((r) => `<tr><td>${fmt(r.receivedAt)}</td><td>${esc(r.reason)}</td><td><pre>${esc(JSON.stringify(r.payload))}</pre></td></tr>`).join('') || '<tr><td colspan="3" class="muted">None</td></tr>'}
        </table>
      </div>`;
    readingQuery.cursor = null;
    readingQuery.history = [];
    live.seen = null; live.latest = latestMap(d.latestReadings);
    await Promise.all([loadReadings(d.deviceId), loadCharts(d.deviceId).catch((e) => ($('#charts').textContent = e.message))]);
  }

  let deviceRules = [];
  const RULE_TEST = { GT: (v, t) => v > t, GTE: (v, t) => v >= t, LT: (v, t) => v < t, LTE: (v, t) => v <= t };
  const brokenRule = (r) => deviceRules
    .filter((x) => x.parameter === r.parameter && RULE_TEST[x.operator](r.value, x.threshold))
    .sort((a, b) => ['INFO', 'WARNING', 'CRITICAL'].indexOf(b.severity) - ['INFO', 'WARNING', 'CRITICAL'].indexOf(a.severity))[0];

  async function loadReadings(id, cursor = null) {
    const qs = new URLSearchParams({ limit: 25, order: readingQuery.order });
    if (readingQuery.parameter) qs.set('parameter', readingQuery.parameter);
    if (readingQuery.from) qs.set('from', new Date(readingQuery.from).toISOString());
    if (readingQuery.to) qs.set('to', new Date(readingQuery.to).toISOString());
    if (cursor) qs.set('cursor', cursor);
    const res = await api('GET', `/devices/${encodeURIComponent(id)}/readings?${qs}`);
    readingQuery.cursor = res.page.nextCursor;
    readingQuery.viewing = cursor;
    // rows not on the previous refresh of this same view are new: highlighted, tagged NEW, fading out
    const liveView = !cursor && !readingQuery.to;
    const viewKey = JSON.stringify([id, readingQuery.parameter, readingQuery.from, readingQuery.order]);
    const prev = liveView && live.seen && live.viewKey === viewKey ? live.seen : null;
    const fresh = new Set(prev ? res.data.filter((r) => !prev.has(r.id)).map((r) => r.id) : []);
    live.seen = liveView ? new Set(res.data.map((r) => r.id)) : null;
    live.viewKey = viewKey;
    if (liveView) { live.at = Date.now(); live.added = prev ? fresh.size : null; }
    $('#readings').innerHTML = `
      <table class="rtable"><tr><th>Recorded</th><th>Parameter</th><th>Value</th><th>Received</th></tr>
        ${res.data.map((r) => { const br = brokenRule(r); return `<tr class="${fresh.has(r.id) ? 'fresh' : ''}"><td>${fmt(r.recordedAt)}</td><td>${esc(r.parameter)}</td>
          <td class="${br ? 'breach ' + esc(br.severity) : ''}"><b>${esc(r.value)}</b> ${esc(r.unit)}${br ? ` <span class="rule">${br.severity === 'CRITICAL' ? '⛔' : br.severity === 'WARNING' ? '⚠' : 'ℹ'} ${esc(br.name)} ${OPS[br.operator]} ${esc(br.threshold)}</span>` : ''}</td>
          <td class="muted">${fmt(r.receivedAt)}${r.isLate ? ' <span class="badge WARNING">late</span>' : ''}</td></tr>`; }).join('') || '<tr><td colspan="4" class="muted">No readings in this range</td></tr>'}
      </table>
      <div class="row">
        <button data-action="readFirst" data-id="${esc(id)}" ${cursor ? '' : 'disabled'}>First page</button>
        <button data-action="readNext" data-id="${esc(id)}" ${res.page.hasMore ? '' : 'disabled'}>Next page</button>
        <span class="muted">${esc(res.filters.from)} → ${esc(res.filters.to)} (cursor pagination)</span>
      </div>`;
    liveLine();
  }

  // ------------------------------------------------------------------ live indicator (device page)
  const live = { seen: null, viewKey: '', at: 0, added: null, latest: null };
  const latestMap = (rows) => new Map(rows.map((r) => [r.parameter, r.recordedAt]));

  function latestRows(rows, prev) {
    return rows.map((r) => {
      const changed = prev && prev.get(r.parameter) !== r.recordedAt;
      return `<tr class="${changed ? 'fresh' : ''}"><td>${esc(r.parameter)}</td><td><b>${esc(r.value)}</b> ${esc(r.unit)}</td><td class="muted">${fmt(r.recordedAt)}</td></tr>`;
    }).join('') || '<tr><td class="muted">No readings yet</td></tr>';
  }

  /** Lists (devices, alerts): rows that are new or changed since the previous refresh of the same view. */
  const listLive = { key: '', sigs: null, at: 0, changed: null, noun: '' };
  function listChanges(noun, qs, rows, idOf, sigOf) {
    const key = noun + '?' + qs;
    const prev = listLive.key === key ? listLive.sigs : null;
    const sigs = new Map(rows.map((r) => [idOf(r), sigOf(r)]));
    const fresh = new Set(prev ? [...sigs].filter(([id, sig]) => prev.get(id) !== sig).map(([id]) => id) : []);
    Object.assign(listLive, { key, sigs, at: Date.now(), changed: prev ? fresh.size : null, noun });
    return fresh;
  }

  /** "● LIVE · 3 new readings · updated 5 s ago", or why the table is paused. Re-drawn every second. */
  function liveLine() {
    const el = $('#liveLine');
    if (!el) return;
    if ($('#listBody')) {
      const n = listLive.changed;
      const one = listLive.noun === 'devices' ? 'device' : 'alert';
      const what = n === null ? `watching for new or changed ${listLive.noun}` : n ? `${n} ${n === 1 ? one : listLive.noun} new or changed in the last update` : 'no changes in the last update';
      paintLive(el, what, n, listLive.at);
      return;
    }
    if (readingQuery.focus && readingQuery.to) {
      if (el.dataset.mode === 'focus') return; // static text: do not re-create the button under the mouse every second
      el.dataset.mode = 'focus';
      el.className = 'liveline paused';
      el.innerHTML = '🔎 Showing the readings around an alert (values that break a rule are red). New readings are not added here. <button data-action="followLive">Follow live readings</button>';
      return;
    }
    el.dataset.mode = '';
    if (readingQuery.viewing || readingQuery.to) {
      el.className = 'liveline paused';
      el.textContent = `⏸ Paused: ${readingQuery.to ? 'a fixed "To" time is set' : 'you are on an older page'}. New readings are not added here. ${readingQuery.to ? 'Clear "To" and Search' : 'Press First page'} to follow live.`;
      return;
    }
    const added = live.added === null ? 'watching for new readings' : live.added ? `${live.added} new reading${live.added === 1 ? '' : 's'} in the last update` : 'no new readings in the last update';
    paintLive(el, added, live.added, live.at);
  }

  function paintLive(el, what, count, at) {
    el.dataset.mode = '';
    const ago = Math.max(0, Math.round((Date.now() - at) / 1000));
    const dot = document.createElement('span'); dot.className = 'dot';
    const txt = document.createElement('span');
    txt.textContent = ` LIVE · ${what} · updated ${ago} s ago · checks every ${DEVICE_REFRESH_MS / 1000} s`;
    el.className = 'liveline' + (count ? ' got' : '');
    el.replaceChildren(dot, txt);
  }
  setInterval(liveLine, 1000);

  /** Every 10 s on a device page: status, last seen and open alerts; readings too while the first page of an open-ended range is shown. */
  async function refreshDevice(id) {
    if (!$('#devStatus')) return;
    const d = await api('GET', '/devices/' + encodeURIComponent(id));
    $('#devStatus').innerHTML = badge(d.status);
    $('#devSeen').textContent = fmt(d.lastSeenAt);
    $('#devAlerts').textContent = d.openAlerts;
    if ($('#latestVals')) { $('#latestVals').innerHTML = latestRows(d.latestReadings, live.latest); live.latest = latestMap(d.latestReadings); }
    if (!readingQuery.viewing && !readingQuery.to) await loadReadings(id);
    if (++chartState.tick % 3 === 0) await loadCharts(id); // charts every 30 s
  }

  // ------------------------------------------------------------------ charts (device page)
  // One small chart per parameter (units differ, so never two on one axis): min-max band,
  // average line, the alert thresholds that apply to this device, crosshair + tooltip.

  const RANGES = { '1h': 3600e3, '6h': 6 * 3600e3, '24h': 24 * 3600e3, '7d': 7 * 86400e3, '30d': 30 * 86400e3 };
  const chartState = { range: '6h', data: null, tick: 0 };
  const THRESHOLD_COLOR = { CRITICAL: '#c62828', WARNING: '#e39b00', INFO: '#57606a' };
  const THRESHOLD_ICON = { CRITICAL: '⛔', WARNING: '⚠', INFO: 'ℹ' };
  const OPS = { GT: '>', GTE: '≥', LT: '<', LTE: '≤' };

  function chartsCard(id) {
    return `<div class="card"><h2>Charts</h2>
      <div class="row ranges">${Object.keys(RANGES).map((r) =>
        `<button data-action="chartRange" data-id="${esc(id)}" data-range="${r}" class="${r === chartState.range ? 'on' : ''}">${r === '1h' ? 'Last hour' : 'Last ' + r}</button>`).join('')}
        <span class="muted" id="chartInfo"></span></div>
      <div id="charts" class="charts"><p class="muted">Loading…</p></div></div>`;
  }

  async function loadCharts(id) {
    const box = $('#charts');
    if (!box) return;
    box.style.opacity = '0.5'; // refetch keeps the previous frame
    const to = new Date();
    const from = new Date(to.getTime() - RANGES[chartState.range]);
    const data = await api('GET', `/devices/${encodeURIComponent(id)}/readings/stats?from=${from.toISOString()}&to=${to.toISOString()}&points=120`);
    if (!$('#charts')) return;
    chartState.data = data;
    box.style.opacity = '';
    const bucket = data.bucketSeconds >= 3600 ? `${data.bucketSeconds / 3600} h` : data.bucketSeconds >= 60 ? `${data.bucketSeconds / 60} min` : `${data.bucketSeconds} s`;
    $('#chartInfo').textContent = `each point = ${bucket}: line = average, band = min to max`;
    if (!data.parameters.length) { box.innerHTML = '<p class="muted">No readings in this period.</p>'; return; }
    box.innerHTML = data.parameters.map((p, i) => `
      <div class="chart">
        <div class="chead"><b>${esc(p.displayName)}</b> <span class="muted">${esc(p.unit)}</span>
          <span class="cstats">last <b>${esc(fmtNum(p.stats.last))}</b> · min ${esc(fmtNum(p.stats.min))} · avg ${esc(fmtNum(p.stats.avg))} · max ${esc(fmtNum(p.stats.max))} · ${esc(p.stats.count)} readings</span></div>
        <div class="cwrap" data-chart="${i}">${chartSvg(p, data)}<div class="ctip" hidden></div></div>
      </div>`).join('');
  }

  const fmtNum = (v) => (Math.abs(v) >= 1000 ? Math.round(v).toLocaleString() : Number(v.toPrecision(4)).toString());

  function niceTicks(lo, hi, count = 4) {
    const span = hi - lo || Math.abs(hi) || 1;
    const raw = span / count;
    const mag = 10 ** Math.floor(Math.log10(raw));
    const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw);
    const start = Math.floor(lo / step) * step;
    const ticks = [];
    for (let v = start; v <= hi + step * 0.001; v += step) ticks.push(Number(v.toFixed(10)));
    if (ticks[ticks.length - 1] < hi) ticks.push(Number((ticks[ticks.length - 1] + step).toFixed(10)));
    return ticks;
  }

  const W = 640, H = 210, M = { l: 48, r: 12, t: 12, b: 26 };

  function chartGeometry(p, data) {
    const t0 = new Date(data.from).getTime(), t1 = new Date(data.to).getTime();
    const vals = p.series.flatMap((s) => [s.min, s.max]).concat(p.thresholds.map((t) => t.threshold));
    let lo = Math.min(...vals), hi = Math.max(...vals);
    if (lo === hi) { lo -= 1; hi += 1; }
    const pad = (hi - lo) * 0.08;
    const ticks = niceTicks(lo - pad, hi + pad);
    const y0 = ticks[0], y1 = ticks[ticks.length - 1];
    const x = (t) => M.l + ((t - t0) / (t1 - t0)) * (W - M.l - M.r);
    const y = (v) => H - M.b - ((v - y0) / (y1 - y0)) * (H - M.t - M.b);
    return { t0, t1, ticks, x, y };
  }

  function chartSvg(p, data) {
    const g = chartGeometry(p, data);
    const half = (data.bucketSeconds * 1000) / 2;
    const pts = p.series.map((s) => ({ ...s, ms: new Date(s.t).getTime() + half }));
    // break the line where buckets are missing (device silent): never draw data that was not there
    const segs = [];
    pts.forEach((pt, i) => {
      if (!i || pt.ms - pts[i - 1].ms > data.bucketSeconds * 1000 * 2.5) segs.push([]);
      segs[segs.length - 1].push(pt);
    });
    const line = (seg) => seg.map((s, i) => `${i ? 'L' : 'M'}${g.x(s.ms).toFixed(1)},${g.y(s.avg).toFixed(1)}`).join('');
    const band = (seg) => seg.map((s, i) => `${i ? 'L' : 'M'}${g.x(s.ms).toFixed(1)},${g.y(s.max).toFixed(1)}`).join('') +
      seg.slice().reverse().map((s) => `L${g.x(s.ms).toFixed(1)},${g.y(s.min).toFixed(1)}`).join('') + 'Z';
    const span = g.t1 - g.t0;
    const xTicks = Array.from({ length: 5 }, (_, i) => g.t0 + (span * (i + 0.5)) / 5);
    const xLabel = (t) => span <= 86400e3 ? new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      : new Date(t).toLocaleDateString([], { day: 'numeric', month: 'short' }) + (span <= 7 * 86400e3 ? ' ' + new Date(t).toLocaleTimeString([], { hour: '2-digit' }) : '');
    return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(p.displayName)} over time">
      ${g.ticks.map((v) => `<line x1="${M.l}" x2="${W - M.r}" y1="${g.y(v)}" y2="${g.y(v)}" class="grid"/>
        <text x="${M.l - 6}" y="${g.y(v) + 4}" class="ax" text-anchor="end">${esc(fmtNum(v))}</text>`).join('')}
      ${xTicks.map((t) => `<text x="${g.x(t)}" y="${H - 7}" class="ax" text-anchor="middle">${esc(xLabel(t))}</text>`).join('')}
      ${segs.map((s) => `<path d="${band(s)}" class="band"/>`).join('')}
      ${segs.map((s) => s.length > 1 ? `<path d="${line(s)}" class="avg"/>` : `<circle cx="${g.x(s[0].ms)}" cy="${g.y(s[0].avg)}" r="4" class="dot"/>`).join('')}
      ${p.thresholds.map((t) => `<line x1="${M.l}" x2="${W - M.r}" y1="${g.y(t.threshold)}" y2="${g.y(t.threshold)}" stroke="${THRESHOLD_COLOR[t.severity]}" class="thr"/>
        <text x="${W - M.r - 4}" y="${g.y(t.threshold) - 4}" class="thrl" text-anchor="end">${THRESHOLD_ICON[t.severity]} ${esc(t.name)} ${OPS[t.operator]} ${esc(t.threshold)}</text>`).join('')}
      <line class="cross" x1="0" x2="0" y1="${M.t}" y2="${H - M.b}" visibility="hidden"/>
      <rect class="hit" x="${M.l}" y="0" width="${W - M.l - M.r}" height="${H}" fill="transparent"/>
    </svg>`;
  }

  // crosshair: snaps to the nearest bucket; the tooltip lists average (strong), min, max and count
  document.addEventListener('pointermove', (ev) => {
    const wrap = ev.target.closest?.('.cwrap');
    document.querySelectorAll('.cwrap').forEach((w) => {
      if (w === wrap) return;
      w.querySelector('.cross')?.setAttribute('visibility', 'hidden');
      const tip = w.querySelector('.ctip'); if (tip) tip.hidden = true;
    });
    if (!wrap || !chartState.data) return;
    const p = chartState.data.parameters[Number(wrap.dataset.chart)];
    if (!p || !p.series.length) return;
    const svg = wrap.querySelector('svg');
    const box = svg.getBoundingClientRect();
    const vx = ((ev.clientX - box.left) / box.width) * W;
    const g = chartGeometry(p, chartState.data);
    const half = (chartState.data.bucketSeconds * 1000) / 2;
    let best = null;
    for (const s of p.series) {
      const d = Math.abs(g.x(new Date(s.t).getTime() + half) - vx);
      if (!best || d < best.d) best = { s, d };
    }
    if (best.d > 40) return;
    const sx = g.x(new Date(best.s.t).getTime() + half);
    const cross = svg.querySelector('.cross');
    cross.setAttribute('x1', sx); cross.setAttribute('x2', sx); cross.setAttribute('visibility', 'visible');
    const tip = wrap.querySelector('.ctip');
    tip.replaceChildren();
    const strong = document.createElement('b');
    strong.textContent = `${fmtNum(best.s.avg)} ${p.unit}`;
    const rest = document.createElement('div');
    rest.textContent = best.s.count === 1 ? '1 reading' : `average of ${best.s.count} readings · min ${fmtNum(best.s.min)} · max ${fmtNum(best.s.max)}`;
    const when = document.createElement('div');
    when.className = 'muted';
    when.textContent = new Date(best.s.t).toLocaleString();
    tip.append(strong, rest, when);
    tip.hidden = false;
    const px = (sx / W) * box.width;
    tip.style.left = `${Math.min(Math.max(px + 12, 0), box.width - 230)}px`;
  });

  // ------------------------------------------------------------------ alerts

  const alertFilter = { status: 'OPEN', severity: '', type: '', deviceId: '', page: 1 };

  function alertTable(list, fresh = new Set()) {
    if (!list.length) return '<p class="muted">No alerts.</p>';
    return `<table><tr><th>Opened</th><th>Device</th><th>Type</th><th>Severity</th><th>Status</th><th>Message</th><th>Count</th><th></th></tr>
      ${list.map((a) => `<tr class="${fresh.has(a.id) ? 'fresh' : ''}"><td>${fmt(a.openedAt)}</td><td><a href="#devices/${esc(a.device.deviceUid)}">${esc(a.device.deviceUid)}</a></td>
        <td>${esc(a.type)}</td><td>${badge(a.severity)}</td><td>${badge(a.status)}</td><td>${esc(a.message)}</td><td>${esc(a.triggerCount)}</td>
        <td class="nowrap"><button data-action="alertReadings" data-id="${esc(a.device.deviceUid)}" data-parameter="${esc(a.parameter || '')}"
              data-from="${esc(a.openedAt)}" data-to="${esc(a.resolvedAt || a.lastTriggeredAt || a.openedAt)}" title="The readings around this alert">Readings</button>
            ${canOperate() && a.status === 'OPEN' ? `<button data-action="ack" data-alert="${esc(a.id)}">Acknowledge</button>` : ''}
            ${canOperate() && a.status !== 'RESOLVED' ? `<button data-action="resolve" data-alert="${esc(a.id)}">Resolve</button>` : ''}</td></tr>`).join('')}</table>`;
  }

  async function alerts() {
    const sel = (name, values) => `<select name="${name}">${['', ...values].map((v) => `<option ${v === alertFilter[name] ? 'selected' : ''} value="${v}">${v || 'any'}</option>`).join('')}</select>`;
    $('#main').innerHTML = `
      <div class="card">
        <h2>Alerts</h2>
        <form class="row" id="alertFilter">
          <label>Status${sel('status', ['OPEN', 'ACKNOWLEDGED', 'RESOLVED'])}</label>
          <label>Severity${sel('severity', ['CRITICAL', 'WARNING', 'INFO'])}</label>
          <label>Type${sel('type', ['THRESHOLD', 'OFFLINE'])}</label>
          <label>Device<input name="deviceId" value="${esc(alertFilter.deviceId)}" placeholder="POD-..."></label>
          <button type="submit">Filter</button>
        </form>
      </div>
      <div class="card"><div id="liveLine" class="liveline"></div><div id="listBody" class="muted">Loading…</div></div>`;
    await alertsBody();
  }

  async function alertsBody() {
    const qs = new URLSearchParams({ page: alertFilter.page, limit: 20 });
    for (const k of ['status', 'severity', 'type', 'deviceId']) if (alertFilter[k]) qs.set(k, alertFilter[k]);
    const res = await api('GET', '/alerts?' + qs);
    if (!$('#listBody')) return;
    const fresh = listChanges('alerts', qs, res.data, (a) => a.id, (a) => JSON.stringify(a));
    $('#listBody').className = '';
    $('#listBody').innerHTML = `${alertTable(res.data, fresh)}
        <div class="row">
          <button data-action="alertPage" data-delta="-1" ${res.meta.page <= 1 ? 'disabled' : ''}>Previous</button>
          <span class="muted">Page ${res.meta.page} of ${Math.max(res.meta.totalPages, 1)} · ${res.meta.total} alerts</span>
          <button data-action="alertPage" data-delta="1" ${res.meta.page >= res.meta.totalPages ? 'disabled' : ''}>Next</button>
        </div>`;
    liveLine();
  }

  // ------------------------------------------------------------------ rules and users

  async function rules() {
    const list = await api('GET', '/alert-rules');
    const sym = { GT: '>', GTE: '≥', LT: '<', LTE: '≤' };
    $('#main').innerHTML = `
      <div class="card"><h2>Alert rules</h2>
        <table><tr><th>Name</th><th>Condition</th><th>Applies to</th><th>Severity</th><th>Active</th></tr>
          ${list.map((r) => `<tr><td>${esc(r.name)}</td><td><code>${esc(r.parameter)} ${sym[r.operator]} ${esc(r.threshold)}</code></td>
            <td>${r.device ? esc(r.device.deviceUid) : 'all devices'}</td><td>${badge(r.severity)}</td><td>${r.isActive ? 'yes' : 'no'}</td></tr>`).join('')}
        </table></div>
      ${isAdmin() ? `<div class="card"><h2>New rule</h2>
        <form class="row" id="ruleForm">
          <label>Name<input name="name" required placeholder="Turbidity high"></label>
          <label>Parameter<input name="parameter" required placeholder="turbidity"></label>
          <label>Operator<select name="operator"><option>GT</option><option>GTE</option><option>LT</option><option>LTE</option></select></label>
          <label>Threshold<input name="threshold" type="number" step="any" required></label>
          <label>Severity<select name="severity"><option>WARNING</option><option>CRITICAL</option><option>INFO</option></select></label>
          <label>Device (empty = all)<input name="deviceId"></label>
          <button class="primary" type="submit">Create</button>
        </form><p class="hint">Thresholds are in the parameter's canonical unit (°C, pH, mg/L, NTU, µS/cm, kPa, %, V).</p></div>` : ''}`;
  }

  async function users() {
    const list = await api('GET', '/users');
    $('#main').innerHTML = `
      <div class="card"><h2>Users</h2>
        <table><tr><th>Email</th><th>Role</th><th>Active</th><th>Created</th></tr>
          ${list.map((u) => `<tr><td>${esc(u.email)}</td><td>${badge(u.role)}</td><td>${u.isActive ? 'yes' : 'no'}</td><td>${fmt(u.createdAt)}</td></tr>`).join('')}
        </table></div>
      <div class="card"><h2>New user</h2>
        <form class="row" id="userForm">
          <label>Email<input name="email" type="email" required></label>
          <label>Password (min 12)<input name="password" type="password" minlength="12" required></label>
          <label>Role<select name="role"><option>VIEWER</option><option>OPERATOR</option><option>ADMIN</option></select></label>
          <button class="primary" type="submit">Create</button>
        </form></div>`;
  }

  // ------------------------------------------------------------------ notifications (outbox)

  const notifFilter = { status: '', page: 1 };

  async function notifications() {
    const qs = new URLSearchParams({ page: notifFilter.page, limit: 25 });
    if (notifFilter.status) qs.set('status', notifFilter.status);
    const [channels, log] = await Promise.all([api('GET', '/notifications/channels'), api('GET', '/notifications?' + qs)]);
    const types = Object.entries(channels.providers);
    const counts = (c) => ['SENT', 'PENDING', 'SENDING', 'FAILED'].filter((s) => c.counts[s]).map((s) => `${badge(s)} ${c.counts[s]}`).join(' ') || '<span class="muted">none yet</span>';
    $('#main').innerHTML = `
      <div class="card"><h2>Notification channels</h2>
        <p class="hint">When an alert opens or resolves, a message for every matching channel is written to the outbox in the same database transaction; the worker delivers it with retries.
          Providers on this server: ${types.map(([t, ok]) => `${esc(t)} ${ok ? '✔' : '✖ not configured'}`).join(' · ')}</p>
        ${channels.data.length ? `<table><tr><th>Name</th><th>Type</th><th>Target</th><th>Min severity</th><th>Resolved too</th><th>Active</th><th>Deliveries</th><th></th></tr>
          ${channels.data.map((c) => `<tr><td>${esc(c.name)}</td><td>${esc(c.type)}</td><td><code>${esc(c.target)}</code></td><td>${badge(c.minSeverity)}</td>
            <td>${c.notifyResolved ? 'yes' : 'no'}</td><td>${c.isActive ? 'yes' : 'no'}</td><td>${counts(c)}</td>
            <td><button data-action="chTest" data-id="${esc(c.id)}">Send test</button>
                <button data-action="chToggle" data-id="${esc(c.id)}" data-active="${c.isActive}">${c.isActive ? 'Disable' : 'Enable'}</button>
                ${c.type === 'WEBHOOK' ? `<button data-action="chSecret" data-id="${esc(c.id)}">Secret</button>` : ''}
                <button data-action="chDelete" data-id="${esc(c.id)}">Delete</button></td></tr>`).join('')}</table>` : '<p class="muted">No channels yet.</p>'}
      </div>
      <div class="card"><h2>New channel</h2>
        <form class="row" id="channelForm">
          <label>Name<input name="name" required maxlength="80" placeholder="Ops on-call"></label>
          <label>Type<select name="type">${types.map(([t, ok]) => `<option ${ok ? '' : 'disabled'}>${esc(t)}</option>`).join('')}</select></label>
          <label>Target<input name="target" required placeholder="https://… / ops@… / +234…"></label>
          <label>Min severity<select name="minSeverity"><option>WARNING</option><option>CRITICAL</option><option>INFO</option></select></label>
          <label>Notify on resolve<select name="notifyResolved"><option value="true">yes</option><option value="false">no</option></select></label>
          <button class="primary" type="submit">Create</button>
        </form>
        <p class="hint">Webhooks: HTTPS POST, JSON body, header <code>X-POD-Signature: sha256=HMAC(secret, timestamp + "." + body)</code>; <code>X-POD-Delivery</code> is unique per message (use it to drop duplicates).</p>
      </div>
      <div class="card"><h2>Delivery log</h2>
        <form class="row" id="notifFilter"><label>Status<select name="status">${['', 'PENDING', 'SENDING', 'SENT', 'FAILED'].map((v) => `<option ${v === notifFilter.status ? 'selected' : ''} value="${v}">${v || 'any'}</option>`).join('')}</select></label><button type="submit">Filter</button></form>
        ${log.data.length ? `<table><tr><th>Created</th><th>Channel</th><th>Event</th><th>Alert</th><th>Status</th><th>Attempts</th><th>Last error / next try</th><th></th></tr>
          ${log.data.map((n) => `<tr><td>${fmt(n.createdAt)}</td><td>${esc(n.channel.name)} <span class="muted">${esc(n.channel.type)}</span></td><td>${esc(n.event)}</td>
            <td>${n.payload?.device ? `<a href="#devices/${esc(n.payload.device.deviceId)}">${esc(n.payload.device.deviceId)}</a> ${esc(n.payload.alert?.message)}` : '<span class="muted">test</span>'}</td>
            <td>${badge(n.status)}</td><td>${esc(n.attempts)}</td>
            <td>${n.status === 'SENT' ? `sent ${fmt(n.sentAt)}` : `${esc(n.lastError)}${n.status === 'PENDING' ? ` <span class="muted">next ${fmt(n.nextAttemptAt)}</span>` : ''}`}</td>
            <td>${n.status === 'FAILED' ? `<button data-action="notifRetry" data-id="${esc(n.id)}">Retry</button>` : ''}</td></tr>`).join('')}</table>` : '<p class="muted">No notifications.</p>'}
        <div class="row">
          <button data-action="notifPage" data-delta="-1" ${log.meta.page <= 1 ? 'disabled' : ''}>Previous</button>
          <span class="muted">Page ${log.meta.page} of ${Math.max(log.meta.totalPages, 1)} · ${log.meta.total} notifications</span>
          <button data-action="notifPage" data-delta="1" ${log.meta.page >= log.meta.totalPages ? 'disabled' : ''}>Next</button>
        </div></div>`;
  }

  function showSecret(secret) {
    openModal(`<h2>Webhook signing secret</h2>
      <p>Use it on the receiver to verify <code>X-POD-Signature</code>. Keep it private.</p>
      <div class="key" id="theKey">${esc(secret)}</div>
      <div class="row"><button data-action="copy">Copy</button><button class="primary" data-action="close">Done</button></div>`);
  }

  // ------------------------------------------------------------------ system (admin): self-test, health, errors, test data, backup

  let lastSelfTest = null;

  async function system() {
    const [diag, test] = await Promise.all([api('GET', '/admin/diagnostics'), api('GET', '/admin/test-data')]);
    const w = diag.worker;
    const n = diag.notifications;
    $('#main').innerHTML = `
      <div class="card"><h2>Automated self-test</h2>
        <p class="hint">Runs the core flow against this live server over real HTTP with a throw-away <span class="badge TEST">TEST</span> device:
          register, duplicate, wrong key, telemetry (single, batch with bad readings, idempotent retry), status, readings paging,
          threshold alert (needs the worker), summary, no notifications. The test device is deleted at the end unless you keep it.
          Takes about ${Math.round(w.alive ? 25 : 3)} s.</p>
        <div class="row">
          <button class="primary" data-action="selfTest" id="selfTestBtn">Run self-test</button>
          <label class="check"><input type="checkbox" id="selfTestKeep"> keep the test device afterwards (to look at it)</label>
        </div>
        <div id="selfTestOut">${lastSelfTest ? selfTestHtml(lastSelfTest) : ''}</div>
        <p class="hint">The full automated suite (unit + end-to-end tests against a real PostgreSQL) runs in CI on every push and before every deploy.
          Locally: <code>npm test</code>, or <code>bash scripts/setup.sh --test</code>.</p>
      </div>

      <div class="card"><h2>Health ${diag.healthy ? '<span class="badge pass">HEALTHY</span>' : '<span class="badge fail">NEEDS ATTENTION</span>'}
          <button style="float:right" data-action="sysRefresh">Refresh</button></h2>
        ${diag.problems.length ? `<ul class="problems">${diag.problems.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>` : '<p class="muted">No problems found.</p>'}
        <div class="grid2">
          <table>
            <tr><th>API</th><td>v${esc(diag.api.version)} · ${esc(diag.api.env)} · Node ${esc(diag.api.node)} · up ${esc(duration(diag.api.uptimeSec))} · ${esc(diag.api.memoryMb)} MB</td></tr>
            <tr><th>Database</th><td>PostgreSQL ${esc(diag.database.postgres)} · ${esc(diag.database.size)} · answers in ${esc(diag.database.latencyMs)} ms</td></tr>
            <tr><th>Last migration</th><td><code>${esc(diag.database.migrations[0]?.name)}</code></td></tr>
            <tr><th>Worker</th><td>${w.alive ? badge('ONLINE') : badge('OFFLINE')} <span class="muted">${esc(w.aliveMeans)}</span></td></tr>
            <tr><th>Data</th><td>${esc(diag.data.devices)} devices (+${esc(diag.data.testDevices)} test) · ~${esc(diag.data.readingsEstimate)} readings ·
              ${esc(diag.data.unevaluated)} waiting for evaluation · ${esc(diag.data.openAlerts)} unresolved alerts · ${esc(diag.data.quarantined24h)} quarantined in 24 h</td></tr>
            <tr><th>Notifications</th><td>${['SENT', 'PENDING', 'SENDING', 'FAILED'].map((s) => `${badge(s)} ${esc(n[s] || 0)}`).join(' ')}</td></tr>
          </table>
          <table>
            <tr><th>Worker job</th><th>Last run</th><th>Result</th><th>Runs / failed</th></tr>
            ${w.jobs.map((j) => `<tr><td>${esc(j.job)}</td><td>${esc(j.secondsAgo)} s ago <span class="muted">${esc(j.durationMs)} ms</span></td>
              <td>${j.ok ? badge('pass') : badge('fail')}${!j.ok && j.lastError ? ` <span class="muted">${esc(j.lastError)}</span>` : ''}</td>
              <td>${esc(j.runs)} / ${esc(j.failures)}</td></tr>`).join('') || '<tr><td colspan="4" class="muted">The worker has never run on this database.</td></tr>'}
          </table>
        </div>
      </div>

      <div class="card"><h2>Server errors (last 30 days) ${diag.errors.recent.length ? '<button style="float:right" data-action="errClear">Clear list</button>' : ''}</h2>
        ${diag.errors.recent.length ? `<table><tr><th>Time</th><th>Where</th><th>Request</th><th>Error</th><th></th></tr>
          ${diag.errors.recent.map((e) => `<tr><td>${fmt(e.createdAt)}</td><td>${esc(e.source)}${e.status ? ' ' + badge(e.status >= 500 ? 'fail' : 'skip') + ' ' + esc(e.status) : ''}</td>
            <td>${esc(e.method)} <code>${esc(e.path)}</code><br><span class="muted">id ${esc(e.requestId || '—')}</span></td>
            <td>${esc(e.message)}</td><td>${e.stack ? `<button data-action="errShow" data-id="${esc(e.id)}">Details</button>` : ''}</td></tr>
            ${e.stack ? `<tr id="stack-${esc(e.id)}" hidden><td colspan="5"><pre>${esc(e.stack)}</pre></td></tr>` : ''}`).join('')}</table>`
          : '<p class="muted">No server errors recorded.</p>'}
        <p class="hint">Every error response carries a <code>requestId</code>. To see the full log around it on the server:
          <code>docker compose logs api | grep &lt;requestId&gt;</code> (worker: <code>docker compose logs worker</code>).
          Fix flow: reproduce with the self-test or Swagger → fix + test → push → CI → automatic deploy (rolls back if unhealthy) → clear this list. See docs/OPERATIONS.md.</p>
      </div>

      <div class="grid2">
        <div class="card"><h2>Test data</h2>
          <p>${esc(test.devices)} test device(s), ${esc(test.readings)} readings, ${esc(test.alerts)} alerts.</p>
          <p class="hint">Test devices have a <span class="badge TEST">TEST</span> label, never send notifications and are not counted on the overview.
            Made by the self-test, or by ticking “Test device” when registering.</p>
          <div class="row"><button class="danger" data-action="testWipe" ${test.devices ? '' : 'disabled'}>Delete test data</button></div>
        </div>
        <div class="card"><h2>Backup and restore</h2>
          <div class="row">
            <label>Readings to include<select id="backupDays"><option value="7">last 7 days</option><option value="30" selected>last 30 days</option><option value="90">last 90 days</option><option value="365">last year</option><option value="0">all</option></select></label>
            <button class="primary" data-action="backupDownload">Download backup</button>
          </div>
          <div class="row">
            <label>Restore from a backup file<input type="file" id="restoreFile" accept=".json,application/json"></label>
            <button data-action="backupRestore">Restore</button>
          </div>
          <p class="hint">One JSON file: devices, their key hashes, alert rules, alerts and readings (test devices are left out).
            Restore only ADDS what is missing and keeps what exists, so it is safe to run twice. Device keys keep working only on a server
            with the same <code>DEVICE_KEY_PEPPER</code> (keep a copy of <code>.env</code> with your backups), otherwise rotate them.
            Full database backups (users, channels, everything) off the server: <code>scripts/backup.sh</code>.</p>
          <div id="restoreOut"></div>
        </div>
      </div>`;
  }

  function duration(sec) {
    const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60);
    return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m ${sec % 60}s`;
  }

  function selfTestHtml(r) {
    return `<p style="margin-top:12px">${r.ok ? '<span class="badge pass">PASSED</span>' : '<span class="badge fail">FAILED</span>'}
        ${esc(r.passed)} passed · ${esc(r.failed)} failed · ${esc(r.skipped)} skipped · ${esc((r.durationMs / 1000).toFixed(1))} s · ${fmt(r.startedAt)}
        ${r.kept ? ` · kept <a href="#devices/${esc(r.deviceId)}">${esc(r.deviceId)}</a>` : ''}</p>
      <table><tr><th></th><th>Step</th><th>Result</th><th>ms</th></tr>
        ${r.steps.map((s) => `<tr><td>${badge(s.result)}</td><td>${esc(s.name)}</td><td>${esc(s.detail)}</td><td class="muted">${esc(s.ms)}</td></tr>`).join('')}</table>`;
  }

  async function runSelfTest() {
    const btn = $('#selfTestBtn');
    btn.disabled = true;
    btn.textContent = 'Running…';
    $('#selfTestOut').innerHTML = '<p class="muted">Running the checks against this server…</p>';
    try {
      lastSelfTest = await api('POST', '/admin/self-test' + ($('#selfTestKeep').checked ? '?keep=true' : ''));
      toast(lastSelfTest.ok ? 'Self-test passed' : 'Self-test FAILED: see the red steps');
      await system();
    } catch (e) {
      $('#selfTestOut').innerHTML = `<p class="badge fail">${esc(e.message)}</p>`;
      btn.disabled = false;
      btn.textContent = 'Run self-test';
    }
  }

  // fetch with the bearer token for non-JSON bodies (file download / upload), same refresh rule as api()
  async function authFetch(path, init = {}, retry = true) {
    const res = await fetch('/api/v1' + path, { ...init, headers: { ...(init.headers || {}), Authorization: 'Bearer ' + session.access } });
    if (res.status === 401 && retry && (await refreshTokens())) return authFetch(path, init, false);
    if (!res.ok) {
      const data = await res.json().catch(() => null);
      throw new Error(`${res.status} ${data?.detail || res.statusText}`);
    }
    return res;
  }

  async function downloadBackup() {
    toast('Preparing the backup…');
    const res = await authFetch('/admin/backup?days=' + $('#backupDays').value);
    const name = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') || '')?.[1] || 'pod-iot-backup.json';
    const url = URL.createObjectURL(await res.blob());
    const a = Object.assign(document.createElement('a'), { href: url, download: name });
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    toast('Backup downloaded: ' + name);
  }

  async function restoreBackup() {
    const file = $('#restoreFile').files[0];
    if (!file) return toast('Choose a backup file first');
    if (!confirm(`Restore ${file.name}? Missing devices, keys, rules, alerts and readings are added; existing data is kept.`)) return;
    $('#restoreOut').innerHTML = '<p class="muted">Restoring…</p>';
    try {
      const res = await authFetch('/admin/restore', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: await file.text() });
      const r = await res.json();
      const rows = Object.keys(r.inFile).map((k) => `<tr><td>${esc(k)}</td><td>${esc(r.inFile[k])}</td><td><b>${esc(r.added[k])}</b></td><td>${esc(r.skippedExisting[k])}</td></tr>`).join('');
      $('#restoreOut').innerHTML = `<table><tr><th></th><th>In file</th><th>Added</th><th>Already there</th></tr>${rows}</table><p class="hint">${esc(r.note)}</p>`;
      toast('Restore finished');
    } catch (e) {
      $('#restoreOut').innerHTML = `<p class="badge fail">${esc(e.message)}</p>`;
    }
  }

  // ------------------------------------------------------------------ modal + events

  function openModal(html) {
    $('#modalBody').innerHTML = html;
    $('#modal').hidden = false;
  }
  function closeModal() {
    $('#modal').hidden = true;
    if (current === 'devices' || current === 'notifications') show(location.hash.slice(1));
  }

  const run = (p, okText) => p.then(() => okText && toast(okText)).catch((e) => toast(e.message));

  document.addEventListener('click', (ev) => {
    const el = ev.target.closest('[data-action], [data-view], tr[data-device]');
    if (!el) return;
    if (el.dataset.view) return show(el.dataset.view);
    if (el.dataset.device) return show('devices/' + encodeURIComponent(el.dataset.device));
    const a = el.dataset.action;
    const id = el.dataset.id;
    const actions = {
      logout: () => logout(),
      register: registerForm,
      close: closeModal,
      copy: () => navigator.clipboard.writeText($('#theKey').textContent).then(() => toast('Key copied')),
      back: () => { deviceFilter.archived = el.dataset.archived === 'true'; show('devices'); },
      // alert -> the readings that caused it: that parameter, from 10 min before it opened to 10 min after the last trigger
      alertReadings: () => {
        const local = (ms) => { const d = new Date(ms); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16); };
        const from = new Date(el.dataset.from).getTime() - 10 * 60000;
        const to = Math.min(Date.now(), new Date(el.dataset.to).getTime() + 10 * 60000);
        Object.assign(readingQuery, { parameter: el.dataset.parameter, from: local(from), to: local(to + 60000), order: 'asc', focus: true });
        chartState.range = to - from <= 3600e3 ? '1h' : to - from <= 6 * 3600e3 ? '6h' : to - from <= 86400e3 ? '24h' : '7d';
        show('devices/' + encodeURIComponent(id));
      },
      followLive: () => {
        Object.assign(readingQuery, { parameter: '', from: '', to: '', order: 'desc', focus: false });
        const f = $('#readingForm');
        if (f) { f.parameter.value = ''; f.from.value = ''; f.to.value = ''; f.order.value = 'desc'; }
        run(loadReadings(f?.dataset.id || id));
      },
      archiveView: () => { deviceFilter.archived = !deviceFilter.archived; deviceFilter.page = 1; deviceFilter.status = ''; show('devices'); },
      archiveDevice: () => archiveForm(id),
      archiveDo: () => api('POST', `/devices/${encodeURIComponent(id)}/archive`)
        .then((r) => { $('#modal').hidden = true; toast(`${id} archived${r.alertsResolved ? `, ${r.alertsResolved} open alert(s) resolved` : ''}`); show('devices'); })
        .catch((e) => toast(e.message)),
      restoreDevice: () => run(api('POST', `/devices/${encodeURIComponent(id)}/restore`).then(() => show('devices/' + encodeURIComponent(id))), `${id} restored (disabled: press Enable device to accept data)`),
      purgeDevice: () => purgeForm(id),
      page: () => { deviceFilter.page += Number(el.dataset.delta); show('devices'); },
      alertPage: () => { alertFilter.page += Number(el.dataset.delta); show('alerts'); },
      rotate: () => confirm('Issue a new key? The current key keeps working for the grace period (24 h).') &&
        api('POST', `/devices/${encodeURIComponent(id)}/keys/rotate`).then((r) => showKey('New key for ' + id, r.apiKey)).catch((e) => toast(e.message)),
      revoke: () => confirm('Revoke this key now? The device stops being accepted immediately.') &&
        run(api('DELETE', `/devices/${encodeURIComponent(id)}/keys/${el.dataset.key}`).then(() => deviceDetail(id)), 'Key revoked'),
      editDevice: () => api('GET', '/devices/' + encodeURIComponent(id)).then(editForm).catch((e) => toast(e.message)),
      toggleActive: () => run(api('PATCH', `/devices/${encodeURIComponent(id)}`, { isActive: el.dataset.active !== 'true' }).then(() => deviceDetail(id)), 'Device updated'),
      readNext: () => { readingQuery.history.push(readingQuery.cursor); run(loadReadings(id, readingQuery.cursor)); },
      readFirst: () => run(loadReadings(id)),
      chartRange: () => {
        chartState.range = el.dataset.range;
        document.querySelectorAll('.ranges button').forEach((b) => b.classList.toggle('on', b === el));
        run(loadCharts(id));
      },
      ack: () => run(api('POST', `/alerts/${el.dataset.alert}/acknowledge`).then(() => show(current)), 'Acknowledged'),
      chTest: () => run(api('POST', `/notifications/channels/${id}/test`).then(() => setTimeout(() => show('notifications'), 6000)), 'Test queued; the worker sends it within a few seconds'),
      chToggle: () => run(api('PATCH', `/notifications/channels/${id}`, { isActive: el.dataset.active !== 'true' }).then(() => show('notifications')), 'Channel updated'),
      chSecret: () => api('GET', `/notifications/channels/${id}/secret`).then((r) => showSecret(r.signingSecret)).catch((e) => toast(e.message)),
      chDelete: () => confirm('Delete this channel and its delivery log?') && run(api('DELETE', `/notifications/channels/${id}`).then(() => show('notifications')), 'Channel deleted'),
      notifRetry: () => run(api('POST', `/notifications/${id}/retry`).then(() => show('notifications')), 'Queued for another attempt'),
      notifPage: () => { notifFilter.page += Number(el.dataset.delta); show('notifications'); },
      selfTest: () => runSelfTest(),
      testWipe: () => confirm('Delete every TEST device with its readings, rules and alerts? Real devices are not touched.') &&
        run(api('DELETE', '/admin/test-data').then((r) => { toast(`Deleted ${r.deleted.devices} test device(s), ${r.deleted.readings} readings`); return system(); })),
      errClear: () => confirm('Clear the error list? Do this after the fix is deployed.') && run(api('DELETE', '/admin/errors').then(() => system()), 'Errors cleared'),
      errShow: () => { const row = document.getElementById('stack-' + id); if (row) row.hidden = !row.hidden; },
      sysRefresh: () => run(system()),
      backupDownload: () => downloadBackup().catch((e) => toast(e.message)),
      backupRestore: () => restoreBackup().catch((e) => toast(e.message)),
      resolve: () => run(api('POST', `/alerts/${el.dataset.alert}/resolve`).then(() => show(current)), 'Resolved'),
    };
    actions[a]?.();
  });

  document.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const f = ev.target;
    if (f.id === 'loginForm') return login(f);
    if (f.id === 'registerForm') return register(f);
    if (f.id === 'editForm') {
      const body = { name: f.name.value.trim(), site: f.site.value.trim(), reportingIntervalSec: Number(f.reportingIntervalSec.value) };
      if (f.location.value.trim()) body.location = f.location.value.trim();
      return api('PATCH', '/devices/' + encodeURIComponent(editing), body)
        .then(() => { $('#modal').hidden = true; toast('Device updated'); return deviceDetail(editing); })
        .catch((e) => toast(e.message));
    }
    if (f.id === 'purgeForm') {
      const id = f.dataset.id;
      return api('DELETE', `/devices/${encodeURIComponent(id)}?confirm=${encodeURIComponent(f.confirm.value.trim())}`)
        .then((r) => { $('#modal').hidden = true; toast(`${id} deleted: ${r.deleted.readings} readings, ${r.deleted.alerts} alerts`); deviceFilter.archived = true; show('devices'); })
        .catch((e) => toast(e.message));
    }
    if (f.id === 'deviceFilter') {
      Object.assign(deviceFilter, { q: f.q.value.trim(), site: f.site.value.trim(), status: f.status.value, page: 1 });
      return show('devices');
    }
    if (f.id === 'alertFilter') {
      Object.assign(alertFilter, { status: f.status.value, severity: f.severity.value, type: f.type.value, deviceId: f.deviceId.value.trim(), page: 1 });
      return show('alerts');
    }
    if (f.id === 'readingForm') {
      Object.assign(readingQuery, { parameter: f.parameter.value, from: f.from.value, to: f.to.value, order: f.order.value, focus: false });
      return run(loadReadings(f.dataset.id));
    }
    if (f.id === 'ruleForm') {
      const body = { name: f.name.value, parameter: f.parameter.value, operator: f.operator.value, threshold: Number(f.threshold.value), severity: f.severity.value };
      if (f.deviceId.value.trim()) body.deviceId = f.deviceId.value.trim();
      return run(api('POST', '/alert-rules', body).then(() => show('rules')), 'Rule created');
    }
    if (f.id === 'notifFilter') {
      Object.assign(notifFilter, { status: f.status.value, page: 1 });
      return show('notifications');
    }
    if (f.id === 'channelForm') {
      const body = { name: f.name.value, type: f.type.value, target: f.target.value, minSeverity: f.minSeverity.value, notifyResolved: f.notifyResolved.value === 'true' };
      return api('POST', '/notifications/channels', body)
        .then((c) => (c.signingSecret ? showSecret(c.signingSecret) : show('notifications')))
        .then(() => toast('Channel created'))
        .catch((e) => toast(e.message));
    }
    if (f.id === 'userForm') {
      return run(api('POST', '/users', { email: f.email.value, password: f.password.value, role: f.role.value }).then(() => show('users')), 'User created');
    }
  });

  window.addEventListener('hashchange', () => session.access && show(location.hash.slice(1)));
  start();
})();
