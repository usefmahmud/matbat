(() => {
  'use strict';

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
  const NF0 = new Intl.NumberFormat('ar-EG', { maximumFractionDigits: 0 });
  const NF1 = new Intl.NumberFormat('ar-EG', { maximumFractionDigits: 1 });
  const fmt = (n, d = 0) => (n === null || n === undefined || Number.isNaN(n) ? '—' : (d ? NF1 : NF0).format(n));
  const SEV_AR = { low: 'خفيف', medium: 'متوسط', high: 'جامد' };
  const SEV_COLOR = { low: '#f4c842', medium: '#ff8a3d', high: '#ff5b4d' };

  const timeAgo = (iso) => {
    const diff = Math.max(0, Date.now() - new Date(iso).getTime());
    const m = Math.floor(diff / 60000);
    if (m < 1) return 'دلوقتي';
    if (m < 60) return `من ${fmt(m)} دقيقة`;
    const h = Math.floor(m / 60);
    if (h < 24) return `من ${fmt(h)} ساعة`;
    const d = Math.floor(h / 24);
    return d < 30 ? `من ${fmt(d)} يوم` : `من ${fmt(Math.floor(d / 30))} شهر`;
  };

  const state = {
    stats: null, map: null, markers: null, addingMode: false, manualPoint: null,
    trip: {
      running: false, count: 0, startTs: 0, watchId: null, timer: null, wakeLock: null,
      lastPos: null, lastPosTs: 0, lastDetectTs: 0, lastMotionTs: 0, baseline: null,
      motionHandler: null, speedKmh: 0, lastGeo: null,
    },
  };

  /* ---------- toast / modal helpers ---------- */
  function toast(msg) {
    const el = $('#toast'); el.textContent = msg; el.hidden = false;
    clearTimeout(toast._t); toast._t = setTimeout(() => { el.hidden = true; }, 3500);
  }
  function openModal(id) {
    $(id).hidden = false;
    document.body.classList.add('modal-open');
  }
  function closeModal(id) {
    $(id).hidden = true;
    if ($$('.modal').every(m => m.hidden)) document.body.classList.remove('modal-open');
  }

  /* ---------- map ---------- */
  function initMap() {
    if (!window.L) {
      $('#mapCanvas').innerHTML = '<div style="display:grid;place-items:center;height:100%;color:#8a979b;font-size:13px;padding:24px;text-align:center">الخريطة محتاجة اتصال بالنت لتحميل Leaflet — الجدول تحت فيه نفس البيانات.</div>';
      return;
    }
    state.map = L.map('mapCanvas', { scrollWheelZoom: false, zoomControl: true }).setView([26.7, 30.2], 6);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      maxZoom: 17,
    }).addTo(state.map);
    state.markers = L.layerGroup().addTo(state.map);
    state.map.zoomControl.setPosition('bottomleft');
    state.map.on('click', e => {
      if (!state.addingMode) return;
      stopAdding();
      openManualModal(e.latlng);
    });
  }
  function stopAdding() {
    state.addingMode = false;
    $('#addHint').hidden = true;
    if (state.map) state.map.getContainer().style.cursor = '';
    if (state.stats) $('#mapEmpty').hidden = state.stats.hotspots.length > 0;
  }
  function startAdding() {
    closeModal('#manualModal'); closeModal('#tripModal');
    state.addingMode = true;
    $('#mapEmpty').hidden = true;
    $('#addHint').hidden = false;
    if (state.map) state.map.getContainer().style.cursor = 'crosshair';
    $('#map').scrollIntoView({ behavior: 'smooth', block: 'start' });
    if (!state.map) toast('الخريطة مش محمّلة — جرّب refresh');
  }
  function renderMap(stats) {
    if (!state.map || !state.markers) return;
    state.markers.clearLayers();
    $('#mapEmpty').hidden = stats.hotspots.length > 0;
    stats.hotspots.forEach(h => {
      const radius = 7 + Math.min(18, Math.sqrt(h.count) * 4.2);
      const marker = L.circleMarker([h.lat, h.lon], {
        radius,
        fillColor: SEV_COLOR[h.severity] || SEV_COLOR.low,
        color: '#fffdf8',
        weight: 2.2,
        opacity: 0.9,
        fillOpacity: 0.86,
      });
      marker.bindPopup(`<strong>قرب ${h.governorate_ar}</strong>${fmt(h.count)} بلاغ · أعلى شدة: ${SEV_AR[h.severity] || h.severity}<br>آخر بلاغ: ${timeAgo(h.last_ts)}<br><span style="direction:ltr;display:inline-block;font-size:12px;color:#666">${h.lat.toFixed(4)}, ${h.lon.toFixed(4)}</span>`);
      marker.addTo(state.markers);
    });
  }

  /* ---------- stats render ---------- */
  function renderStats(stats) {
    $('#statTotal').textContent = fmt(stats.total);
    $('#statHot').textContent = fmt(stats.hotspots.length);
    $('#statHigh').textContent = fmt(stats.by_severity.high || 0);
    $('#statGovs').textContent = fmt(stats.by_governorate.length);
    $('#mapUpdated').textContent = stats.generated_at ? `آخر تحديث ${new Intl.DateTimeFormat('ar-EG', { hour: '2-digit', minute: '2-digit' }).format(new Date(stats.generated_at))}` : '—';
  }
  function renderSev(stats) {
    const el = $('#sevBars');
    const total = stats.total || 0;
    if (!total) { el.innerHTML = '<p class="muted">مفيش بلاغات لسه.</p>'; return; }
    el.innerHTML = ['high', 'medium', 'low'].map(k => {
      const n = stats.by_severity[k] || 0;
      const pct = total ? (n / total) * 100 : 0;
      return `<div class="sev-row">
        <span>${SEV_AR[k]}</span>
        <div class="sev-track"><i style="width:${pct.toFixed(1)}%;background:${SEV_COLOR[k]}"></i></div>
        <b>${fmt(n)}</b>
      </div>`;
    }).join('');
  }
  function renderFeed(stats) {
    const el = $('#recentFeed');
    if (!stats.recent.length) { el.innerHTML = '<p class="muted">مفيش بلاغات لسه.</p>'; return; }
    el.innerHTML = stats.recent.map(r => `
      <div class="feed-item">
        <div class="feed-meta">
          <strong>قرب ${r.governorate_ar}</strong>
          <small>${r.source === 'sensor' ? 'حساس الموبايل' : 'بلاغ يدوي'} · ${timeAgo(r.ts)}</small>
        </div>
        <span class="feed-badge ${r.severity}">${SEV_AR[r.severity] || r.severity}</span>
      </div>`).join('');
  }
  function renderHotTable(stats) {
    const body = $('#hotBody');
    if (!stats.hotspots.length) {
      body.innerHTML = '<tr><td colspan="6" class="empty-cell">لسه مفيش تجمعات كفاية.</td></tr>';
      return;
    }
    body.innerHTML = stats.hotspots.slice(0, 12).map((h, i) => `
      <tr>
        <td class="rank-num">${fmt(i + 1)}</td>
        <td class="rank-name">قرب ${h.governorate_ar}<small>${fmt(h.count)} بلاغ في نفس المنطقة</small></td>
        <td>${fmt(h.count)}</td>
        <td><span class="badge ${h.severity}">${SEV_AR[h.severity] || h.severity}</span></td>
        <td>${timeAgo(h.last_ts)}</td>
        <td><span class="coords">${h.lat.toFixed(4)}, ${h.lon.toFixed(4)}</span></td>
      </tr>`).join('');
  }
  function renderAll() {
    if (!state.stats) return;
    renderStats(state.stats);
    renderMap(state.stats);
    renderSev(state.stats);
    renderFeed(state.stats);
    renderHotTable(state.stats);
  }
  async function loadStats() {
    try {
      const res = await fetch('/api/stats?days=30', { cache: 'no-store' });
      if (!res.ok) throw new Error('stats');
      state.stats = await res.json();
      renderAll();
    } catch (e) { toast('مش قادر أحمّل البلاغات دلوقتي'); }
  }

  /* ---------- api ---------- */
  async function sendReport(payload) {
    const res = await fetch('/api/reports', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
    });
    if (!res.ok) throw new Error('report failed');
    return res.json();
  }

  /* ---------- manual report ---------- */
  function openManualModal(latlng) {
    state.manualPoint = { lat: latlng.lat, lon: latlng.lng };
    const box = $('#manualCoord');
    box.textContent = `${latlng.lat.toFixed(5)}, ${latlng.lng.toFixed(5)}`;
    box.classList.add('set');
    $('#manualNote').value = '';
    $('#manualSubmit').disabled = false;
    openModal('#manualModal');
  }
  function closeManual() {
    state.manualPoint = null;
    closeModal('#manualModal');
  }
  async function submitManual(ev) {
    ev.preventDefault();
    if (!state.manualPoint) return;
    const sev = ($('input[name="sev"]:checked') || {}).value || 'medium';
    const btn = $('#manualSubmit'); btn.disabled = true; btn.textContent = 'بنحفظ…';
    try {
      const point = { ...state.manualPoint };
      await sendReport({
        lat: point.lat, lon: point.lon, severity: sev,
        source: 'manual', note: $('#manualNote').value.trim() || null,
      });
      closeManual();
      toast('تم تسجيل المطب — شكرًا');
      if (state.map) state.map.setView([point.lat, point.lon], 15);
      await loadStats();
    } catch (e) {
      toast('مش قادر أحفظ البلاغ — جرّب تاني');
    } finally { btn.disabled = false; btn.textContent = 'احفظ البلاغ'; }
  }

  /* ---------- trip / sensor ---------- */
  function setTripCard(active) {
    $('#tripCard').classList.toggle('active', active);
    $('#tripStatus').innerHTML = active ? '<i></i> شغالة' : '<i></i> واقف';
    $('#tripStartBtn').hidden = active;
    $('#tripStopBtn').hidden = !active;
    $('#tripHeadline').textContent = active ? 'الرحلة شغالة — سيب الموبايل ثابت.' : 'جاهز تسمع صوت الطريق؟';
    $('#tripNote').textContent = active
      ? 'أول ما تحس باهتزاز غريب بنسجّل النقطة على الخريطة. اقفل الرحلة في أي وقت.'
      : 'هنطلب إذن الحركة والموقع لما تبدأ. الموقع بيتستخدم وقت الرحلة بس عشان نربط الاهتزاز بمكانه.';
  }
  function openTripModal() {
    $('#tripIntro').hidden = false; $('#tripRunning').hidden = true;
    openModal('#tripModal');
  }
  function closeTripModal() {
    if (state.trip.running) { stopTrip(); return; }
    closeModal('#tripModal');
  }
  async function requestMotionPermission() {
    if (typeof window.DeviceMotionEvent === 'undefined') throw new Error('no-motion');
    if (typeof window.DeviceMotionEvent.requestPermission === 'function') {
      const res = await window.DeviceMotionEvent.requestPermission();
      if (res !== 'granted') throw new Error('motion-denied');
    }
  }
  function getCurrentPosition() {
    return new Promise((resolve, reject) => {
      if (!navigator.geolocation) return reject(new Error('no-geo'));
      navigator.geolocation.getCurrentPosition(resolve, reject, { enableHighAccuracy: true, timeout: 12000, maximumAge: 5000 });
    });
  }
  function updateGeoUI(pos) {
    const t = state.trip;
    const acc = pos.coords.accuracy;
    t.lastPos = { lat: pos.coords.latitude, lon: pos.coords.longitude, accuracy: acc };
    t.lastPosTs = Date.now();
    let speed = pos.coords.speed;
    if (speed !== null && speed !== undefined && !Number.isNaN(speed)) {
      t.speedKmh = Math.max(0, speed * 3.6);
    } else if (t.lastGeo && t.lastGeo.ts && Date.now() - t.lastGeo.ts > 500) {
      const dt = (Date.now() - t.lastGeo.ts) / 1000;
      const dLat = (pos.coords.latitude - t.lastGeo.lat) * 111320;
      const dLon = (pos.coords.longitude - t.lastGeo.lon) * 111320 * Math.cos(pos.coords.latitude * Math.PI / 180);
      const dist = Math.sqrt(dLat * dLat + dLon * dLon);
      if (dt > 0.5) t.speedKmh = Math.min(250, (dist / dt) * 3.6);
    }
    t.lastGeo = { lat: pos.coords.latitude, lon: pos.coords.longitude, ts: Date.now() };
    const accTxt = acc ? fmt(Math.round(acc)) : '—';
    const spTxt = fmt(Math.round(t.speedKmh || 0));
    $('#tripSpeed').textContent = spTxt; $('#tripAcc').textContent = accTxt;
    if (t.running) {
      $('#liveSpeed').textContent = spTxt;
      $('#liveAcc').textContent = accTxt;
    }
  }
  function classify(deltaMs2) {
    if (deltaMs2 >= 9.5) return 'high';
    if (deltaMs2 >= 6.0) return 'medium';
    return 'low';
  }
  function animateMeter(level) {
    $$('.trip-meter span').forEach((b, i) => {
      const base = 18 + Math.abs(Math.sin((i + 1) * 1.7 + performance.now() / 180)) * 34;
      const h = Math.min(100, base + level * 10);
      b.style.height = h.toFixed(0) + '%';
    });
  }
  function onMotion(ev) {
    const t = state.trip;
    if (!t.running) return;
    const a = ev.accelerationIncludingGravity || ev.acceleration;
    if (!a || a.x === null || a.x === undefined) return;
    const m = Math.sqrt((a.x || 0) ** 2 + (a.y || 0) ** 2 + (a.z || 0) ** 2);
    if (!m) return;
    t.lastMotionTs = Date.now();
    if (t.baseline === null) { t.baseline = m; return; }
    t.baseline = t.baseline * 0.97 + m * 0.03;
    const delta = Math.abs(m - t.baseline);
    animateMeter(Math.min(6, delta));
    if (delta < 3.8) return;
    const now = Date.now();
    if (now - t.lastDetectTs < 1800) return;
    t.lastDetectTs = now;
    const severity = classify(delta);
    const peakG = delta / 9.81;
    t.count += 1;
    $('#tripCount').textContent = fmt(t.count);
    $('#liveCount').textContent = fmt(t.count);
    const flash = $('#hitFlash');
    $('#hitSeverity').textContent = SEV_AR[severity];
    $('#hitPeak').textContent = `(${fmt(peakG, 1)}g)`;
    flash.hidden = false;
    clearTimeout(onMotion._flash);
    onMotion._flash = setTimeout(() => { flash.hidden = true; }, 2600);
    if (navigator.vibrate) { try { navigator.vibrate([90, 40, 90]); } catch (e) {} }

    const pos = t.lastPos;
    const fresh = pos && (Date.now() - t.lastPosTs < 9000);
    if (!fresh) {
      $('#liveMsg').textContent = 'حسّينا باهتزاز بس الـGPS لسه مش جاهز — البلاغ ده مش هيتسجّل.';
      return;
    }
    if (pos.accuracy && pos.accuracy > 90) {
      $('#liveMsg').textContent = `دقة GPS ضعيفة (±${fmt(Math.round(pos.accuracy))}م) — النقطة مش هتتسجّل.`;
      return;
    }
    $('#liveMsg').textContent = `اتسجّل ${SEV_AR[severity]} — كمّل عادي.`;
    sendReport({
      lat: pos.lat, lon: pos.lon, severity, source: 'sensor',
      peak_g: Number(peakG.toFixed(2)),
      accuracy_m: pos.accuracy ? Number(pos.accuracy.toFixed(1)) : null,
      speed_kmh: Number((t.speedKmh || 0).toFixed(1)),
    }).then(loadStats).catch(() => { $('#liveMsg').textContent = 'البلاغ محصلش حفظه — في مشكلة في النت.'; });
  }

  async function startTrip() {
    const btn = $('#tripAllowBtn');
    btn.disabled = true; btn.textContent = 'بنجهّز الحساس والـGPS…';
    try {
      await requestMotionPermission();
      const pos = await getCurrentPosition();
      const t = state.trip;
      t.running = true; t.count = 0; t.startTs = Date.now(); t.lastPos = null; t.lastPosTs = 0;
      t.lastDetectTs = 0; t.lastMotionTs = Date.now(); t.baseline = null; t.speedKmh = 0; t.lastGeo = null;
      t.lastPos = { lat: pos.coords.latitude, lon: pos.coords.longitude, accuracy: pos.coords.accuracy };
      t.lastPosTs = Date.now();
      t.lastGeo = { lat: pos.coords.latitude, lon: pos.coords.longitude, ts: Date.now() };
      $('#tripCount').textContent = '٠'; $('#liveCount').textContent = '٠';
      $('#tripSpeed').textContent = '٠'; $('#tripAcc').textContent = pos.coords.accuracy ? fmt(Math.round(pos.coords.accuracy)) : '—';
      $('#liveSpeed').textContent = '٠'; $('#liveAcc').textContent = pos.coords.accuracy ? fmt(Math.round(pos.coords.accuracy)) : '—';
      $('#liveMsg').textContent = 'سماعات الرحلة شغالة — كمّل عادي.';
      $('#tripIntro').hidden = true; $('#tripRunning').hidden = false;
      $('#tripTimer').textContent = '٠٠:٠٠';
      setTripCard(true);

      t.motionHandler = onMotion;
      window.addEventListener('devicemotion', t.motionHandler, { passive: true });

      t.watchId = navigator.geolocation.watchPosition(p => updateGeoUI(p), err => {
        $('#liveMsg').textContent = 'الـGPS مش متاح دلوقتي — اتأكد إن الموقع مسموح.';
      }, { enableHighAccuracy: true, maximumAge: 2000, timeout: 15000 });

      t.timer = setInterval(() => {
        const s = Math.floor((Date.now() - t.startTs) / 1000);
        const mm = String(Math.floor(s / 60)).padStart(2, '0');
        const ss = String(s % 60).padStart(2, '0');
        $('#tripTimer').textContent = `${mm}:${ss}`;
        const ago = Date.now() - t.lastMotionTs;
        if (ago > 5000 && t.running) {
          $('#liveMsg').textContent = 'مفيش قراءة من حساس الحركة — لو الموبايل مش بيبعت حركة، استخدم البلاغ اليدوي.';
        }
      }, 1000);
      if ('wakeLock' in navigator) {
        try { t.wakeLock = await navigator.wakeLock.request('screen'); } catch (e) {}
      }
    } catch (e) {
      const msg = e && e.message === 'motion-denied' ? 'رفضت إذن الحركة — لازم تسمح للمتصفح بقراءة الحساس.'
        : e && e.message === 'no-motion' ? 'المتصفح ده مش بيدعم حساس الحركة — استخدم البلاغ اليدوي.'
        : 'مش قادر أحدد موقعك — اسمح بالموقع وجرّب تاني.';
      toast(msg);
      closeModal('#tripModal'); closeTripModal();
    } finally {
      btn.disabled = false; btn.textContent = 'اسمح وابدأ التسجيل';
    }
  }
  function stopTrip() {
    const t = state.trip;
    if (!t.running) { closeModal('#tripModal'); return; }
    t.running = false;
    if (t.motionHandler) { window.removeEventListener('devicemotion', t.motionHandler); t.motionHandler = null; }
    if (t.watchId !== null) { try { navigator.geolocation.clearWatch(t.watchId); } catch (e) {} t.watchId = null; }
    if (t.timer) { clearInterval(t.timer); t.timer = null; }
    if (t.wakeLock) { try { t.wakeLock.release(); } catch (e) {} t.wakeLock = null; }
    setTripCard(false);
    closeModal('#tripModal');
    toast(`الرحلة خلصت — ${fmt(t.count)} نقطة اتحفظت`);
    loadStats();
  }

  /* ---------- events ---------- */
  $('#openTrip').addEventListener('click', openTripModal);
  $('#tripStartBtn').addEventListener('click', openTripModal);
  $('#tripStopBtn').addEventListener('click', stopTrip);
  $('#tripAllowBtn').addEventListener('click', startTrip);
  $('#tripEndBtn').addEventListener('click', stopTrip);
  $$('[data-close-trip]').forEach(b => b.addEventListener('click', closeTripModal));
  $('#tripManualInstead').addEventListener('click', () => { closeModal('#tripModal'); startAdding(); });
  $$('[data-open-trip]').forEach(b => b.addEventListener('click', openTripModal));
  $$('[data-add-manual]').forEach(b => b.addEventListener('click', startAdding));
  $('#addManualBtn').addEventListener('click', startAdding);
  $('#addManualHero').addEventListener('click', startAdding);
  $$('[data-close-manual]').forEach(b => b.addEventListener('click', closeManual));
  $('#manualForm').addEventListener('submit', submitManual);
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    if (!$('#tripModal').hidden) closeTripModal();
    else if (!$('#manualModal').hidden) closeManual();
    else stopAdding();
  });

  /* ---------- boot ---------- */
  $('#year').textContent = new Date().getFullYear();
  initMap();
  loadStats();
})();
