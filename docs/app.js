'use strict';

const $ = (id) => document.getElementById(id);
const labels = { IN: 'Vào làm', OUT: 'Ra ngoài', BACK: 'Quay lại', END: 'Ra về' };
const authKey = 'hong-an:oauth:' + location.pathname;
const STORAGE_SETTINGS_KEY = 'hong-an:settings:v1';
const STORAGE_NOTES_KEY = 'hong-an:notes:v1';
const STORAGE_PINS_KEY = 'hong-an:pin-cache:v1';

let token = '';
let pin = '';
let editId = '';
let editTeacherRef = null;
let oldPinRevealed = false;
let busy = false;
let pending = null;
let pendingCheckinEvent = null;
let pendingAdminCallback = null;
let pendingToggleTeacher = null;
let activeNoteKey = '';
let activeKpiFilter = null;
let currentDashboardData = { day: '', summary: [] };
let currentQrDataUrl = '';

// ==================== LOCAL STORAGE HELPERS ====================
function loadJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function saveJson(key, val) {
  try {
    localStorage.setItem(key, JSON.stringify(val));
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

const settings = Object.assign(
  { workStartTime: '07:00', graceMinutes: 0, adminPassword: 'admin123' },
  loadJson(STORAGE_SETTINGS_KEY, {})
);
const notesMap = loadJson(STORAGE_NOTES_KEY, {});
const pinCache = loadJson(STORAGE_PINS_KEY, {});

// ==================== DATE / TIME / LATE HELPERS ====================
const vnDate = new Intl.DateTimeFormat('vi-VN', { dateStyle: 'full', timeZone: 'Asia/Ho_Chi_Minh' });
const todayFormatted = vnDate.format(new Date());

function refreshIcons(root) {
  if (window.lucide) {
    if (root) window.lucide.createIcons({ nodes: [root] });
    else window.lucide.createIcons();
  }
}

function getCurrentTimeHM() {
  const now = new Date();
  return String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0');
}

function updateClocks() {
  const now = new Date();
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  const ss = String(now.getSeconds()).padStart(2, '0');
  if ($('admin-clock')) $('admin-clock').textContent = `${hh}:${mm}:${ss}`;
  if ($('teacher-clock')) $('teacher-clock').textContent = `${hh}:${mm}`;
}

function timeToMinutes(hm) {
  if (!hm || typeof hm !== 'string') return null;
  const m = hm.match(/(\d{1,2}):(\d{2})/);
  if (!m) return null;
  return parseInt(m[1], 10) * 60 + parseInt(m[2], 10);
}

function minutesToHM(totalMin) {
  const h = Math.floor(totalMin / 60) % 24;
  const m = totalMin % 60;
  return String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0');
}

function getEffectiveCutoffMinutes() {
  const base = timeToMinutes(settings.workStartTime);
  return (base === null ? 420 : base) + (Number(settings.graceMinutes) || 0);
}

function getLateMinutes(startHM) {
  const inMin = timeToMinutes(startHM);
  if (inMin === null) return 0;
  const cutoff = getEffectiveCutoffMinutes();
  if (inMin > cutoff) {
    const base = timeToMinutes(settings.workStartTime) ?? 420;
    return inMin - base;
  }
  return 0;
}

function syncSettingsUI() {
  const cutoffHM = minutesToHM(getEffectiveCutoffMinutes());
  if ($('setting-start-time')) $('setting-start-time').value = settings.workStartTime;
  if ($('setting-grace-minutes')) $('setting-grace-minutes').value = settings.graceMinutes;
  if ($('header-start-time-badge')) $('header-start-time-badge').textContent = `Giờ vào: ${settings.workStartTime}`;
  if ($('teacher-start-time-label')) $('teacher-start-time-label').textContent = `Giờ vào: ${settings.workStartTime}`;
  if ($('kpi-late-sub')) $('kpi-late-sub').textContent = `Sau ${cutoffHM}`;
  if ($('setting-effective-cutoff')) $('setting-effective-cutoff').textContent = `sau ${cutoffHM}`;
}

// ==================== POP-UP NOTIFICATIONS (2 TIERS) ====================
// Tier 1: Non-critical Top Toast with countdown bar
function showTopToast(message, type = 'info') {
  const container = $('toast-container');
  if (!container) return;
  const accentMap = {
    info: { icon: 'check-circle-2', iconCls: 'text-brand-600', barCls: 'bg-brand-600' },
    success: { icon: 'check-circle-2', iconCls: 'text-emerald-600', barCls: 'bg-emerald-500' },
    warning: { icon: 'info', iconCls: 'text-amber-600', barCls: 'bg-amber-500' }
  };
  const cfg = accentMap[type] || accentMap.info;
  const el = document.createElement('div');
  el.className = 'pointer-events-auto w-full bg-white border border-slate-200 rounded-2xl shadow-xl overflow-hidden animate-toast-down';
  el.innerHTML = `
    <div class="px-4 py-3 flex items-center gap-2.5 text-xs sm:text-sm font-medium text-slate-800">
      <i data-lucide="${cfg.icon}" class="w-4 h-4 ${cfg.iconCls} shrink-0"></i>
      <span class="flex-1"></span>
    </div>
    <div class="h-1 w-full bg-slate-100">
      <div class="h-full ${cfg.barCls} toast-progress-bar"></div>
    </div>
  `;
  el.querySelector('span').textContent = message;
  container.appendChild(el);
  refreshIcons(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transform = 'translateY(-10px)';
    el.style.transition = 'opacity 0.25s ease, transform 0.25s ease';
    setTimeout(() => el.remove(), 260);
  }, 3500);
}

// Tier 2: Important Center Popup with "Đã hiểu" button
function showImportantAlert(title, message, tone = 'error') {
  const iconWrap = $('important-alert-icon-wrap');
  if (tone === 'warning') {
    iconWrap.className = 'w-14 h-14 rounded-2xl bg-amber-50 text-amber-600 flex items-center justify-center mx-auto';
    iconWrap.innerHTML = '<i data-lucide="map-pin-off" class="w-7 h-7"></i>';
  } else {
    iconWrap.className = 'w-14 h-14 rounded-2xl bg-rose-50 text-rose-600 flex items-center justify-center mx-auto';
    iconWrap.innerHTML = '<i data-lucide="alert-triangle" class="w-7 h-7"></i>';
  }
  $('important-alert-title').textContent = title;
  $('important-alert-message').textContent = message;
  openModal('modal-important-alert');
}

// Face ID Animated Success Modal + Greeting/Farewell Wishes
function showFaceIdSuccess(title, timeText, wishText, lateMinutes = 0) {
  $('faceid-title').textContent = title;
  $('faceid-time-badge').textContent = timeText;
  $('faceid-wish').textContent = wishText;

  const lateBadge = $('faceid-late-badge');
  if (lateMinutes > 0) {
    lateBadge.textContent = `Đi trễ ${lateMinutes} phút`;
    lateBadge.classList.remove('hidden');
  } else {
    lateBadge.classList.add('hidden');
  }

  const svg = $('faceid-svg');
  const pulse = $('faceid-pulse-bg');
  svg.innerHTML = `
    <circle cx="40" cy="40" r="36" stroke="#dbeafe" stroke-width="4" />
    <circle class="faceid-ring" cx="40" cy="40" r="36" stroke="#0068ff" stroke-width="4.5" stroke-linecap="round" transform="rotate(-90 40 40)" />
    <path class="faceid-check" d="M25 41.5L35.5 52L56 30" stroke="#0068ff" stroke-width="5" stroke-linecap="round" stroke-linejoin="round" />
  `;
  pulse.classList.remove('faceid-pulse');
  void pulse.offsetWidth;
  pulse.classList.add('faceid-pulse');
  openModal('modal-faceid-success');
}

// ==================== MODAL HELPERS ====================
function openModal(id) {
  const el = $(id);
  if (!el) return;
  el.classList.remove('hidden');
  refreshIcons(el);
}

function closeModal(id) {
  const el = $(id);
  if (el) el.classList.add('hidden');
}

function requireAdminPassword(reasonText, onSuccess) {
  pendingAdminCallback = onSuccess;
  $('admin-auth-reason').textContent = reasonText;
  $('admin-auth-password-input').value = '';
  openModal('modal-admin-auth');
  setTimeout(() => $('admin-auth-password-input').focus(), 80);
}

// ==================== API LAYER (EXACT APPS SCRIPT CONTRACT) ====================
async function api(op, data = {}) {
  if (!/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(window.ATTENDANCE_API)) {
    throw Error('Website đang chờ kết nối bản triển khai Apps Script.');
  }
  const response = await fetch(window.ATTENDANCE_API, {
    method: 'POST',
    credentials: 'omit',
    headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
    body: JSON.stringify({ op, token, ...data })
  });
  if (!response.ok) throw Error('Máy chủ chưa phản hồi. Vui lòng thử lại.');
  let result;
  try {
    result = await response.json();
  } catch {
    throw Error('Kiểm tra URL /exec và quyền truy cập bản triển khai API.');
  }
  if (!result.ok) {
    // Sanitize distance numbers (e.g. "10 m") out of backend GPS messages to keep school radius private
    const rawMsg = String(result.error || 'Yêu cầu chưa hoàn tất.');
    if (/bán kính|ngoài phạm vi|xa|vị trí/i.test(rawMsg)) {
      throw Error('Hệ thống chỉ ghi nhận chấm công thành công khi bạn đang ở trong khuôn viên trường. Vui lòng di chuyển đến trường để chấm công.');
    }
    throw Error(rawMsg);
  }
  return result.data;
}

async function run(fn) {
  if (busy) return;
  busy = true;
  document.querySelectorAll('button').forEach((b) => (b.disabled = true));
  try {
    await fn();
  } catch (error) {
    const isGps = /khuôn viên|vị trí|định vị/i.test(error.message);
    showImportantAlert(isGps ? 'Chưa thể ghi nhận vị trí' : 'Thông báo', error.message, isGps ? 'warning' : 'error');
  } finally {
    busy = false;
    document.querySelectorAll('button').forEach((b) => (b.disabled = false));
  }
}

// ==================== AUTH & INIT ====================
async function init() {
  $('login-today').textContent = todayFormatted;
  $('teacher-today').textContent = todayFormatted;
  $('today').textContent = todayFormatted;
  syncSettingsUI();
  updateClocks();
  setInterval(updateClocks, 1000);
  refreshIcons();

  const query = new URLSearchParams(location.search);
  if (!query.has('code') && !query.has('error')) return;
  history.replaceState(null, '', location.pathname);
  const attempt = JSON.parse(sessionStorage.getItem(authKey) || 'null');
  sessionStorage.removeItem(authKey);
  if (query.has('error')) throw Error('Đăng nhập Google đã bị hủy. Bạn có thể thử lại.');
  if (!attempt || attempt.state !== query.get('state')) throw Error('Phiên đã hết hạn. Vui lòng bấm đăng nhập lại.');

  const account = await api('verify', { ...attempt, code: query.get('code') });
  token = account.token;
  $('login').hidden = true;

  if (account.role === 'admin') {
    $('app-header').hidden = false;
    $('header-account-area').hidden = false;
    $('nav-user-role').textContent = 'Quản trị viên';
    $('nav-user-email').textContent = account.email || '';
    $('admin').hidden = false;
    await daily();
  } else {
    // Hide top header logo & account switch on Teacher Check-in view per request
    $('app-header').hidden = true;
    $('teacher').hidden = false;
    $('account').textContent = account.email || '';
    $('pin').focus();
  }
  refreshIcons();
}

// ==================== TEACHER CHECK-IN FLOW ====================
function upper(e) {
  e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
}

function showShift(s) {
  $('teacherName').textContent = s.name || 'Giáo viên';

  const allowed = Array.isArray(s.allowed) ? s.allowed : [];
  const events = Array.isArray(s.events) ? s.events : [];

  // Determine status pill & late status from first check-in event
  const statusPill = $('teacher-status-pill');
  statusPill.classList.remove('hidden');
  if (allowed.includes('IN')) statusPill.textContent = 'Chưa vào làm';
  else if (allowed.includes('BACK')) statusPill.textContent = 'Đang ra ngoài';
  else if (allowed.includes('OUT') || allowed.includes('END')) statusPill.textContent = 'Đang làm';
  else statusPill.textContent = 'Đã ra về';

  const firstInEvent = events.find(([, evLabel]) => /vào làm/i.test(String(evLabel)));
  const lateMin = firstInEvent ? getLateMinutes(firstInEvent[0]) : 0;
  const latePill = $('teacher-late-pill');
  if (lateMin > 0) {
    latePill.textContent = `Trễ ${lateMin}p`;
    latePill.classList.remove('hidden');
  } else {
    latePill.classList.add('hidden');
  }

  // Strict State-Based Action Rendering
  const actionsWrap = $('actions');
  actionsWrap.innerHTML = '';
  const completedBanner = $('teacher-completed-banner');

  if (allowed.length === 0) {
    completedBanner.classList.remove('hidden');
  } else {
    completedBanner.classList.add('hidden');
    if (allowed.length === 2 && allowed.includes('OUT') && allowed.includes('END')) {
      const grid = document.createElement('div');
      grid.className = 'grid grid-cols-2 gap-3';
      grid.append(
        createCheckinButton('OUT', 'Ra ngoài', 'door-open', 'py-3.5 px-4 rounded-2xl bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-200 font-semibold text-sm flex items-center justify-center gap-2 transition-all'),
        createCheckinButton('END', 'Ra về', 'log-out', 'py-3.5 px-4 rounded-2xl bg-brand-600 hover:bg-brand-700 text-white font-semibold text-sm flex items-center justify-center gap-2 transition-all shadow-md shadow-brand-600/20')
      );
      actionsWrap.append(grid);
    } else {
      allowed.forEach((key) => {
        const iconMap = { IN: 'log-in', OUT: 'door-open', BACK: 'corner-down-left', END: 'log-out' };
        actionsWrap.append(
          createCheckinButton(
            key,
            labels[key] || key,
            iconMap[key] || 'check',
            'w-full py-3.5 px-4 rounded-2xl bg-brand-600 hover:bg-brand-700 text-white font-semibold text-sm flex items-center justify-center gap-2 transition-all shadow-md shadow-brand-600/20'
          )
        );
      });
    }
  }

  // Unified Vertical Timeline (No 3-box split)
  const eventsEl = $('events');
  $('teacher-event-count').textContent = events.length ? `${events.length} lượt` : '';
  if (!events.length) {
    eventsEl.innerHTML = '<p class="text-xs text-slate-400 italic py-1">Hôm nay chưa có lượt chấm công nào.</p>';
  } else {
    eventsEl.innerHTML = events
      .map(([time, evLabel], idx) => {
        const labelStr = String(evLabel || '');
        const isFirstIn = idx === 0 && /vào làm/i.test(labelStr);
        const dotCls = isFirstIn && lateMin > 0
          ? 'bg-rose-500 ring-rose-100'
          : /ra ngoài/i.test(labelStr)
            ? 'bg-amber-500 ring-amber-100'
            : /quay lại/i.test(labelStr)
              ? 'bg-emerald-500 ring-emerald-100'
              : /ra về/i.test(labelStr)
                ? 'bg-slate-500 ring-slate-100'
                : 'bg-brand-600 ring-brand-100';
        return `
          <div class="relative flex items-center justify-between gap-3 pl-5 py-0.5">
            ${idx < events.length - 1 ? '<span class="absolute left-[5px] top-4 bottom-[-14px] w-px bg-slate-200"></span>' : ''}
            <span class="absolute left-0 top-1.5 w-2.5 h-2.5 rounded-full ring-4 ${dotCls}"></span>
            <span class="text-xs font-medium text-slate-700">
              ${labelStr}
              ${isFirstIn && lateMin > 0 ? `<span class="ml-1.5 px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-rose-50 text-rose-600 border border-rose-200">Trễ ${lateMin}p</span>` : ''}
            </span>
            <span class="text-xs font-bold text-slate-900 tabular-nums">${time}</span>
          </div>
        `;
      })
      .join('');
  }
  refreshIcons();
}

function createCheckinButton(eventKey, text, iconName, cls) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = cls;
  btn.innerHTML = `<i data-lucide="${iconName}" class="w-4 h-4"></i><span>${text}</span>`;
  btn.onclick = () => {
    if (eventKey === 'IN') {
      run(() => record(eventKey));
    } else {
      openCheckinConfirmation(eventKey);
    }
  };
  return btn;
}

function openCheckinConfirmation(eventKey) {
  pendingCheckinEvent = eventKey;
  const nowHM = getCurrentTimeHM();
  const cfgMap = {
    OUT: {
      title: 'Xác nhận Ra ngoài?',
      desc: `Hệ thống sẽ ghi nhận cô tạm rời trường lúc ${nowHM}. Cô có chắc chắn muốn tiếp tục?`,
      btnText: 'Xác nhận Ra ngoài',
      btnCls: 'py-2.5 px-4 rounded-xl text-sm font-semibold text-white bg-amber-500 hover:bg-amber-600',
      iconWrapCls: 'w-14 h-14 rounded-2xl bg-amber-50 text-amber-600 flex items-center justify-center mx-auto',
      icon: 'door-open'
    },
    BACK: {
      title: 'Xác nhận Quay lại trường?',
      desc: `Hệ thống sẽ ghi nhận cô đã quay lại khuôn viên trường lúc ${nowHM}.`,
      btnText: 'Xác nhận Quay lại',
      btnCls: 'py-2.5 px-4 rounded-xl text-sm font-semibold text-white bg-brand-600 hover:bg-brand-700',
      iconWrapCls: 'w-14 h-14 rounded-2xl bg-brand-50 text-brand-600 flex items-center justify-center mx-auto',
      icon: 'corner-down-left'
    },
    END: {
      title: 'Xác nhận Chấm công Ra về?',
      desc: `Hệ thống sẽ kết thúc ca làm việc hôm nay của cô lúc ${nowHM}. Cô có chắc chắn muốn chấm công ra về?`,
      btnText: 'Xác nhận Ra về',
      btnCls: 'py-2.5 px-4 rounded-xl text-sm font-semibold text-white bg-brand-600 hover:bg-brand-700',
      iconWrapCls: 'w-14 h-14 rounded-2xl bg-brand-50 text-brand-600 flex items-center justify-center mx-auto',
      icon: 'log-out'
    }
  };
  const cfg = cfgMap[eventKey] || cfgMap.OUT;
  $('confirm-checkin-title').textContent = cfg.title;
  $('confirm-checkin-desc').textContent = cfg.desc;
  const submitBtn = $('confirm-checkin-submit-btn');
  submitBtn.textContent = cfg.btnText;
  submitBtn.className = cfg.btnCls;
  const iconWrap = $('confirm-checkin-icon-wrap');
  iconWrap.className = cfg.iconWrapCls;
  iconWrap.innerHTML = `<i data-lucide="${cfg.icon}" class="w-7 h-7"></i>`;
  openModal('modal-confirm-checkin');
}

async function record(event) {
  if (!navigator.geolocation) throw Error('Thiết bị chưa hỗ trợ định vị GPS.');
  showTopToast('Đang xác nhận vị trí trong khuôn viên trường…', 'info');
  let pos;
  try {
    pos = await new Promise((resolve, reject) =>
      navigator.geolocation.getCurrentPosition(resolve, reject, { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 })
    );
  } catch {
    throw Error('Hãy cho phép truy cập vị trí chính xác rồi thử lại.');
  }
  if (pending?.event !== event) pending = { event, requestId: crypto.randomUUID() };
  const gps = { lat: pos.coords.latitude, lon: pos.coords.longitude, time: pos.timestamp, accuracy: pos.coords.accuracy };
  const s = await api('record', { ...pending, pin, gps });
  pending = null;
  showShift(s);

  const nowHM = getCurrentTimeHM();
  if (event === 'IN') {
    const firstIn = (s.events || []).find(([, l]) => /vào làm/i.test(String(l)));
    const lateMin = getLateMinutes(firstIn ? firstIn[0] : nowHM);
    const wish = lateMin > 0
      ? `Hệ thống ghi nhận cô vào làm trễ ${lateMin} phút so với giờ quy định (${settings.workStartTime}). Chúc cô một ngày làm việc thật nhiều niềm vui và năng lượng!`
      : 'Chúc cô một ngày làm việc thật nhiều niềm vui, năng lượng và tràn đầy yêu thương bên các bé!';
    showFaceIdSuccess('Chấm công Vào làm thành công!', `Vào làm • ${firstIn ? firstIn[0] : nowHM}`, wish, lateMin);
  } else if (event === 'OUT') {
    showFaceIdSuccess('Đã ghi nhận Ra ngoài', `Ra ngoài • ${nowHM}`, 'Chúc cô xử lý công việc thuận lợi và sớm quay lại trường an toàn!');
  } else if (event === 'BACK') {
    showFaceIdSuccess('Chào mừng cô Quay lại!', `Quay lại • ${nowHM}`, 'Hệ thống đã ghi nhận giờ quay lại trường. Chúc cô tiếp tục buổi làm việc thật vui vẻ!');
  } else if (event === 'END') {
    showFaceIdSuccess('Chấm công Ra về thành công!', `Ra về • ${nowHM}`, 'Cảm ơn cô đã tận tâm chăm sóc các bé suốt ngày hôm nay. Chúc cô về nhà bình an và nghỉ ngơi thật thoải mái!');
  }
}

// ==================== ADMIN DASHBOARD ====================
function filter() {
  return { day: $('day').value, ohio: $('site').value === 'ohio' };
}

function switchAdminTab(tabName) {
  const isDay = tabName === 'daily';
  const isStaff = tabName === 'staff';
  const isSettings = tabName === 'settings';
  $('daily').hidden = !isDay;
  $('staff').hidden = !isStaff;
  $('settings').hidden = !isSettings;

  const activeCls = 'flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-sm font-semibold bg-brand-600 text-white shadow-xs transition-all';
  const idleCls = 'flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-sm font-medium text-slate-600 hover:text-slate-900 transition-all';
  $('goDay').className = isDay ? activeCls : idleCls;
  $('goStaff').className = isStaff ? activeCls : idleCls;
  $('goSettings').className = isSettings ? activeCls : idleCls;
  refreshIcons();
}

function statusBadgeHTML(status) {
  const map = {
    'Đang làm': { cls: 'bg-emerald-50 text-emerald-700 border-emerald-200', dot: 'bg-emerald-500' },
    'Đang ra ngoài': { cls: 'bg-amber-50 text-amber-800 border-amber-200', dot: 'bg-amber-500' },
    'Đã ra về': { cls: 'bg-brand-50 text-brand-700 border-brand-200', dot: 'bg-brand-600' },
    'Chưa vào làm': { cls: 'bg-slate-100 text-slate-600 border-slate-200', dot: 'bg-slate-400' }
  };
  const s = map[status] || map['Chưa vào làm'];
  return `<span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold border ${s.cls}"><span class="w-1.5 h-1.5 rounded-full ${s.dot}"></span>${status || 'Chưa vào làm'}</span>`;
}

function getNoteKey(dayStr, teacherName) {
  return `${dayStr}|${teacherName}`;
}

function renderDashboardRows() {
  const rows = currentDashboardData.summary || [];
  const dayStr = currentDashboardData.day || $('day').value;

  let cWorking = 0, cLate = 0, cOut = 0, cLeft = 0, cAbsent = 0;
  rows.forEach((r) => {
    if (r.status === 'Đang làm') cWorking++;
    else if (r.status === 'Đang ra ngoài') cOut++;
    else if (r.status === 'Đã ra về') cLeft++;
    else cAbsent++;
    if (getLateMinutes(r.start) > 0) cLate++;
  });

  $('kpi-working').textContent = String(cWorking);
  $('kpi-late').textContent = String(cLate);
  $('kpi-out').textContent = String(cOut);
  $('kpi-left').textContent = String(cLeft);
  $('kpi-absent').textContent = String(cAbsent);

  document.querySelectorAll('[data-kpi-filter]').forEach((btn) => {
    const active = activeKpiFilter === btn.getAttribute('data-kpi-filter');
    btn.classList.toggle('ring-2', active);
    btn.classList.toggle('ring-brand-600', active);
    btn.classList.toggle('border-brand-600', active);
  });

  const chip = $('active-kpi-chip');
  if (activeKpiFilter) {
    chip.classList.remove('hidden');
    $('active-kpi-chip-text').textContent = 'Lọc: ' + (activeKpiFilter === 'LATE' ? 'Đi trễ' : activeKpiFilter);
  } else {
    chip.classList.add('hidden');
  }

  const q = ($('logSearch').value || '').trim().toLowerCase();
  const filtered = rows.filter((r) => {
    const lateMin = getLateMinutes(r.start);
    if (activeKpiFilter === 'LATE') {
      if (lateMin <= 0) return false;
    } else if (activeKpiFilter && r.status !== activeKpiFilter) {
      return false;
    }
    if (q && !(r.name || '').toLowerCase().includes(q)) return false;
    return true;
  });

  const tbody = $('reportBody');
  const empty = $('reportEmpty');
  if (!filtered.length) {
    tbody.innerHTML = '';
    empty.classList.remove('hidden');
    return;
  }
  empty.classList.add('hidden');

  tbody.innerHTML = filtered
    .map((r, idx) => {
      const lateMin = getLateMinutes(r.start);
      const breaks = Array.isArray(r.breaks) ? r.breaks : [];
      const noteText = notesMap[getNoteKey(dayStr, r.name)] || '';

      const startCell = r.start
        ? `<div class="flex items-center gap-2 flex-wrap"><span class="tabular-nums font-semibold text-slate-900">${r.start}</span>${lateMin > 0 ? `<span class="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold bg-rose-50 text-rose-600 border border-rose-200">Trễ ${lateMin}p</span>` : ''}</div>`
        : '<span class="text-slate-400">—</span>';

      const breakCell = breaks.length
        ? `<button type="button" data-row-idx="${idx}" data-log-action="view-out" class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold text-brand-700 bg-brand-50 border border-brand-100 hover:bg-brand-100 transition-colors"><i data-lucide="eye" class="w-3.5 h-3.5"></i><span>Xem chi tiết (${breaks.length})</span></button>`
        : '<span class="text-slate-400">—</span>';

      const noteCell = noteText
        ? `<button type="button" data-row-idx="${idx}" data-log-action="edit-note" class="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold text-brand-700 bg-brand-50 border border-brand-200 hover:bg-brand-100 transition-colors max-w-[160px]"><i data-lucide="sticky-note" class="w-3.5 h-3.5 shrink-0"></i><span class="truncate"></span></button>`
        : `<button type="button" data-row-idx="${idx}" data-log-action="edit-note" class="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium text-slate-600 bg-white border border-slate-200 hover:bg-slate-50 transition-colors"><i data-lucide="pen-line" class="w-3.5 h-3.5 text-slate-400"></i><span>Ghi chú</span></button>`;

      return `
        <tr class="hover:bg-slate-50/70 transition-colors" data-filtered-idx="${idx}">
          <td class="py-3.5 px-5 font-semibold text-slate-900"></td>
          <td class="py-3.5 px-4 whitespace-nowrap">${startCell}</td>
          <td class="py-3.5 px-4 whitespace-nowrap">${breakCell}</td>
          <td class="py-3.5 px-4 tabular-nums font-medium ${r.end ? 'text-slate-900' : 'text-slate-400'}">${r.end || '—'}</td>
          <td class="py-3.5 px-4 whitespace-nowrap">${statusBadgeHTML(r.status)}</td>
          <td class="py-3.5 px-5 text-right whitespace-nowrap">${noteCell}</td>
        </tr>
      `;
    })
    .join('');

  // Safely assign textContent for user-supplied teacher names and notes
  filtered.forEach((r, idx) => {
    const tr = tbody.querySelector(`tr[data-filtered-idx="${idx}"]`);
    if (!tr) return;
    tr.children[0].textContent = r.name || '—';
    const noteText = notesMap[getNoteKey(dayStr, r.name)] || '';
    if (noteText) {
      const span = tr.querySelector('button[data-log-action="edit-note"] span');
      if (span) span.textContent = noteText;
    }
    tr._rowData = r;
  });

  refreshIcons(tbody);
}

async function daily() {
  const data = await api('dashboard', filter());
  currentDashboardData = data || { day: $('day').value, summary: [] };
  $('day').value = currentDashboardData.day;
  switchAdminTab('daily');
  renderDashboardRows();
}

async function staff() {
  const rows = await api('list');
  switchAdminTab('staff');
  const tbody = $('peopleBody');
  const empty = $('peopleEmpty');

  if (!rows || !rows.length) {
    tbody.innerHTML = '';
    empty.classList.remove('hidden');
    return;
  }
  empty.classList.add('hidden');
  tbody.innerHTML = '';

  rows.forEach((r) => {
    const tr = document.createElement('tr');
    tr.className = 'hover:bg-slate-50/70 transition-colors' + (r.active ? '' : ' opacity-70');

    const tdName = document.createElement('td');
    tdName.className = 'py-3.5 px-5 font-semibold text-slate-900';
    tdName.textContent = r.name;

    const tdMail = document.createElement('td');
    tdMail.className = 'py-3.5 px-4 text-slate-600';
    tdMail.textContent = r.email;

    const tdStatus = document.createElement('td');
    tdStatus.className = 'py-3.5 px-4 whitespace-nowrap';
    tdStatus.innerHTML = r.active
      ? '<span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200"><span class="w-1.5 h-1.5 rounded-full bg-emerald-500"></span>Hoạt động</span>'
      : '<span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-rose-50 text-rose-700 border border-rose-200"><span class="w-1.5 h-1.5 rounded-full bg-rose-500"></span>Ngừng truy cập</span>';

    const tdActions = document.createElement('td');
    tdActions.className = 'py-3.5 px-5 text-right whitespace-nowrap';
    const wrap = document.createElement('div');
    wrap.className = 'inline-flex items-center gap-2';

    const btnPin = document.createElement('button');
    btnPin.type = 'button';
    btnPin.className = 'inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 transition-colors';
    btnPin.innerHTML = '<i data-lucide="key-round" class="w-3.5 h-3.5 text-brand-600"></i><span>Đổi mã</span>';
    btnPin.onclick = () => openEditor(r);

    const btnToggle = document.createElement('button');
    btnToggle.type = 'button';
    btnToggle.className = r.active
      ? 'inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold text-rose-700 bg-rose-50 border border-rose-200 hover:bg-rose-100 transition-colors'
      : 'inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold text-brand-700 bg-brand-50 border border-brand-200 hover:bg-brand-100 transition-colors';
    btnToggle.innerHTML = r.active
      ? '<i data-lucide="user-x" class="w-3.5 h-3.5"></i><span>Ngừng truy cập</span>'
      : '<i data-lucide="rotate-ccw" class="w-3.5 h-3.5"></i><span>Mở lại</span>';
    btnToggle.onclick = () => {
      const verb = r.active ? 'ngừng quyền truy cập' : 'mở lại quyền truy cập';
      requireAdminPassword(`Nhập mật khẩu Admin để ${verb} của ${r.name}.`, () => {
        pendingToggleTeacher = r;
        $('toggle-access-title').textContent = r.active ? 'Ngừng quyền truy cập?' : 'Mở lại quyền truy cập?';
        $('toggle-access-desc').textContent = r.active
          ? `${r.name} (${r.email}) sẽ không thể chấm công cho đến khi được mở lại.`
          : `${r.name} (${r.email}) sẽ có thể đăng nhập và chấm công trở lại.`;
        const confirmBtn = $('confirm-toggle-access-btn');
        confirmBtn.textContent = r.active ? 'Ngừng truy cập' : 'Mở lại';
        confirmBtn.className = r.active
          ? 'px-4 py-2 rounded-xl text-sm font-semibold text-white bg-rose-600 hover:bg-rose-700'
          : 'px-4 py-2 rounded-xl text-sm font-semibold text-white bg-brand-600 hover:bg-brand-700';
        openModal('modal-toggle-access');
      });
    };

    wrap.append(btnPin, btnToggle);
    tdActions.append(wrap);
    tr.append(tdName, tdMail, tdStatus, tdActions);
    tbody.append(tr);
  });
  refreshIcons(tbody);
}

function openEditor(r) {
  editId = r?.id || '';
  editTeacherRef = r || null;
  oldPinRevealed = false;
  $('editForm').reset();
  $('editTitle').textContent = r ? `Đổi mã · ${r.name}` : 'Thêm giáo viên mới';
  $('newFields').hidden = !!r;
  $('name').required = $('mail').required = !r;

  const oldSection = $('oldPinSection');
  if (r) {
    oldSection.classList.remove('hidden');
    $('oldPinDisplay').type = 'password';
    $('oldPinDisplay').value = '••••••';
    $('reveal-old-pin-text').textContent = 'Xem';
    $('editSubmitBtn').textContent = 'Đổi mã';
  } else {
    oldSection.classList.add('hidden');
    $('editSubmitBtn').textContent = 'Lưu giáo viên';
  }
  openModal('modal-editor');
}

// ==================== MULTI-DAY STYLED EXCEL (.XLSX) EXPORT ====================
function getDateRangeArray(fromStr, toStr) {
  const dates = [];
  const cur = new Date(fromStr + 'T00:00:00');
  const end = new Date(toStr + 'T00:00:00');
  let guard = 0;
  while (cur <= end && guard < 31) {
    const y = cur.getFullYear();
    const m = String(cur.getMonth() + 1).padStart(2, '0');
    const d = String(cur.getDate()).padStart(2, '0');
    dates.push(`${y}-${m}-${d}`);
    cur.setDate(cur.getDate() + 1);
    guard++;
  }
  return dates;
}

async function exportMultiDayExcel(fromDate, toDate) {
  const dateList = getDateRangeArray(fromDate, toDate);
  if (!dateList.length) {
    showImportantAlert('Khoảng ngày không hợp lệ', 'Ngày bắt đầu phải nhỏ hơn hoặc bằng ngày kết thúc.');
    return;
  }
  if (typeof ExcelJS === 'undefined') {
    // Fallback to backend single-day export if ExcelJS CDN is unavailable
    const f = await api('export', filter());
    const url = URL.createObjectURL(
      new Blob([Uint8Array.from(atob(f.content), (c) => c.charCodeAt(0))], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      })
    );
    downloadUrl(url, f.name);
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    showTopToast('Đã tải file Excel từ máy chủ', 'success');
    return;
  }

  showTopToast(`Đang tổng hợp dữ liệu ${dateList.length} ngày…`, 'info');
  const isOhio = $('site').value === 'ohio';
  const locLabel = isOhio ? 'Ohio · thử GPS' : 'Xuân Lộc';

  const dayResults = [];
  for (const d of dateList) {
    const res = await api('dashboard', { day: d, ohio: isOhio });
    dayResults.push({ day: d, summary: (res && res.summary) || [] });
  }

  const wb = new ExcelJS.Workbook();
  wb.creator = 'Trường Mầm non Hồng Ân Xuân Lộc';
  wb.created = new Date();

  const thinBorder = {
    top: { style: 'thin', color: { argb: 'FFD5DFEC' } },
    left: { style: 'thin', color: { argb: 'FFD5DFEC' } },
    bottom: { style: 'thin', color: { argb: 'FFD5DFEC' } },
    right: { style: 'thin', color: { argb: 'FFD5DFEC' } }
  };

  // Build teacher summary map
  const teacherAgg = new Map();
  dayResults.forEach(({ day, summary }) => {
    summary.forEach((r) => {
      if (!teacherAgg.has(r.name)) {
        teacherAgg.set(r.name, { name: r.name, workDays: 0, lateCount: 0, totalLateMin: 0, totalOuts: 0, notes: [] });
      }
      const agg = teacherAgg.get(r.name);
      if (r.start) {
        agg.workDays++;
        const lm = getLateMinutes(r.start);
        if (lm > 0) {
          agg.lateCount++;
          agg.totalLateMin += lm;
        }
      }
      if (Array.isArray(r.breaks)) agg.totalOuts += r.breaks.length;
      const n = notesMap[getNoteKey(day, r.name)];
      if (n) agg.notes.push(`${day}: ${n}`);
    });
  });

  // Sheet 1: Tổng hợp
  const wsSum = wb.addWorksheet('Tổng hợp', { views: [{ state: 'frozen', ySplit: 4 }] });
  wsSum.mergeCells('A1:G1');
  wsSum.getCell('A1').value = 'TRƯỜNG MẦM NON HỒNG ÂN XUÂN LỘC — BÁO CÁO TỔNG HỢP CHẤM CÔNG';
  wsSum.getCell('A1').font = { name: 'Calibri', size: 14, bold: true, color: { argb: 'FFFFFFFF' } };
  wsSum.getCell('A1').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0068FF' } };
  wsSum.getCell('A1').alignment = { vertical: 'middle', horizontal: 'center' };
  wsSum.getRow(1).height = 34;

  wsSum.mergeCells('A2:G2');
  wsSum.getCell('A2').value = `Kỳ báo cáo: ${fromDate} đến ${toDate}  |  Cơ sở: ${locLabel}  |  Giờ vào quy định: ${settings.workStartTime}`;
  wsSum.getCell('A2').font = { name: 'Calibri', size: 11, italic: true, color: { argb: 'FF1E3A8A' } };
  wsSum.getCell('A2').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEEF5FF' } };
  wsSum.getCell('A2').alignment = { vertical: 'middle', horizontal: 'center' };
  wsSum.getRow(2).height = 24;

  wsSum.addRow([]);
  const sumHeaderRow = wsSum.addRow(['STT', 'Giáo viên', 'Số ngày đi làm', 'Số lần đi trễ', 'Tổng phút trễ', 'Lượt ra ngoài', 'Ghi chú']);
  sumHeaderRow.height = 26;
  sumHeaderRow.eachCell((cell) => {
    cell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0056D6' } };
    cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    cell.border = thinBorder;
  });

  Array.from(teacherAgg.values()).forEach((agg, idx) => {
    const row = wsSum.addRow([idx + 1, agg.name, agg.workDays, agg.lateCount, agg.totalLateMin, agg.totalOuts, agg.notes.join(' | ') || '—']);
    row.height = 22;
    row.eachCell((cell, colNum) => {
      cell.font = { name: 'Calibri', size: 11, color: { argb: 'FF0F172A' } };
      cell.border = thinBorder;
      if (idx % 2 === 1) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
      cell.alignment = { vertical: 'middle', horizontal: [1, 3, 4, 5, 6].includes(colNum) ? 'center' : 'left' };
      if (colNum === 4 && agg.lateCount > 0) {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF1F2' } };
        cell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FFBE123C' } };
      }
    });
  });

  wsSum.columns = [{ width: 7 }, { width: 26 }, { width: 16 }, { width: 15 }, { width: 15 }, { width: 15 }, { width: 34 }];

  // Sheet 2: Chi tiết từng ngày
  const wsDet = wb.addWorksheet('Chi tiết từng ngày', { views: [{ state: 'frozen', ySplit: 4 }] });
  wsDet.mergeCells('A1:H1');
  wsDet.getCell('A1').value = 'CHI TIẾT NHẬT KÝ CHẤM CÔNG — MẦM NON HỒNG ÂN XUÂN LỘC';
  wsDet.getCell('A1').font = { name: 'Calibri', size: 14, bold: true, color: { argb: 'FFFFFFFF' } };
  wsDet.getCell('A1').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0068FF' } };
  wsDet.getCell('A1').alignment = { vertical: 'middle', horizontal: 'center' };
  wsDet.getRow(1).height = 34;

  wsDet.mergeCells('A2:H2');
  wsDet.getCell('A2').value = `Từ ngày ${fromDate} đến ${toDate}  |  Cơ sở: ${locLabel}  |  Giờ vào quy định: ${settings.workStartTime}`;
  wsDet.getCell('A2').font = { name: 'Calibri', size: 11, italic: true, color: { argb: 'FF1E3A8A' } };
  wsDet.getCell('A2').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEEF5FF' } };
  wsDet.getCell('A2').alignment = { vertical: 'middle', horizontal: 'center' };
  wsDet.getRow(2).height = 24;

  wsDet.addRow([]);
  const detHeaderRow = wsDet.addRow(['Ngày', 'Giáo viên', 'Vào làm', 'Đi trễ', 'Ra ngoài / Quay lại', 'Ra về', 'Trạng thái', 'Ghi chú']);
  detHeaderRow.height = 26;
  detHeaderRow.eachCell((cell) => {
    cell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0056D6' } };
    cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    cell.border = thinBorder;
  });

  let rowIdx = 0;
  dayResults.forEach(({ day, summary }) => {
    summary.forEach((r) => {
      const lm = getLateMinutes(r.start);
      const lateText = !r.start ? '—' : lm > 0 ? `Trễ ${lm} phút` : 'Đúng giờ';
      const breakText = Array.isArray(r.breaks) && r.breaks.length
        ? r.breaks.map((b) => `${b.out} → ${b.back || '…'}`).join(' | ')
        : '—';
      const noteText = notesMap[getNoteKey(day, r.name)] || '—';

      const row = wsDet.addRow([day, r.name, r.start || '—', lateText, breakText, r.end || '—', r.status || 'Chưa vào làm', noteText]);
      row.height = 22;
      row.eachCell((cell, colNum) => {
        cell.font = { name: 'Calibri', size: 11, color: { argb: 'FF0F172A' } };
        cell.border = thinBorder;
        if (rowIdx % 2 === 1) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
        cell.alignment = { vertical: 'middle', horizontal: [1, 3, 4, 6, 7].includes(colNum) ? 'center' : 'left' };
        if (colNum === 4 && lm > 0) {
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF1F2' } };
          cell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FFBE123C' } };
        } else if (colNum === 4 && r.start && lm === 0) {
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFECFDF5' } };
          cell.font = { name: 'Calibri', size: 11, color: { argb: 'FF047857' } };
        }
      });
      rowIdx++;
    });
  });

  wsDet.columns = [{ width: 13 }, { width: 25 }, { width: 11 }, { width: 15 }, { width: 28 }, { width: 11 }, { width: 15 }, { width: 28 }];

  const buffer = await wb.xlsx.writeBuffer();
  const url = URL.createObjectURL(new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  downloadUrl(url, `ChamCong_HongAnXuanLoc_${fromDate}_den_${toDate}.xlsx`);
  setTimeout(() => URL.revokeObjectURL(url), 30000);
  showTopToast(`Đã xuất file Excel (.xlsx) từ ${fromDate} đến ${toDate}`, 'success');
}

function downloadUrl(url, name) {
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

// ==================== EVENT WIRING ====================
document.addEventListener('DOMContentLoaded', () => {
  // Close modals
  document.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', () => closeModal(btn.getAttribute('data-close-modal')));
  });
  document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) backdrop.classList.add('hidden');
    });
  });
  $('faceid-done-btn').addEventListener('click', () => closeModal('modal-faceid-success'));

  // Auth buttons
  $('signin').onclick = () =>
    run(async () => {
      const start = await api('login');
      if (new URL(start.url).origin !== 'https://accounts.google.com') throw Error('Địa chỉ đăng nhập không hợp lệ.');
      sessionStorage.setItem(authKey, JSON.stringify({ state: start.state, verifier: start.verifier }));
      location.assign(start.url);
    });

  $('logout').onclick = () =>
    run(async () => {
      try {
        await api('logout');
      } finally {
        location.replace(location.pathname);
      }
    });

  // Teacher PIN & Forgot Password
  $('pin').oninput = $('newPin').oninput = upper;
  $('pinForm').onsubmit = (e) => {
    e.preventDefault();
    run(async () => {
      const value = $('pin').value;
      const status = await api('status', { pin: value });
      pin = value;
      $('pin').value = '';
      $('pinForm').hidden = true;
      $('shift').hidden = false;
      showShift(status);
    });
  };

  $('open-forgot-password-btn').addEventListener('click', () => {
    $('teacher-main-card').classList.add('hidden');
    $('teacher-forgot-card').classList.remove('hidden');
    refreshIcons();
  });
  $('back-from-forgot-btn').addEventListener('click', () => {
    $('teacher-forgot-card').classList.add('hidden');
    $('teacher-main-card').classList.remove('hidden');
  });

  // Check-in confirmation submit
  $('confirm-checkin-submit-btn').addEventListener('click', () => {
    const ev = pendingCheckinEvent;
    pendingCheckinEvent = null;
    closeModal('modal-confirm-checkin');
    if (ev) run(() => record(ev));
  });

  // Admin password verification submit
  $('form-admin-auth').addEventListener('submit', (e) => {
    e.preventDefault();
    const entered = $('admin-auth-password-input').value;
    if (entered !== settings.adminPassword) {
      showImportantAlert('Sai mật khẩu Admin', 'Mật khẩu quản trị viên chưa chính xác. Vui lòng thử lại.');
      return;
    }
    const cb = pendingAdminCallback;
    pendingAdminCallback = null;
    closeModal('modal-admin-auth');
    if (typeof cb === 'function') cb();
  });

  // Admin navigation tabs
  $('goDay').onclick = $('day').onchange = $('site').onchange = () => run(daily);
  $('goStaff').onclick = () => run(staff);
  $('goSettings').onclick = () => {
    syncSettingsUI();
    switchAdminTab('settings');
  };

  // KPI filter clicks
  document.querySelectorAll('[data-kpi-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const val = btn.getAttribute('data-kpi-filter');
      activeKpiFilter = activeKpiFilter === val ? null : val;
      renderDashboardRows();
    });
  });
  $('clear-kpi-filter-btn').addEventListener('click', () => {
    activeKpiFilter = null;
    renderDashboardRows();
  });
  $('logSearch').addEventListener('input', () => renderDashboardRows());

  // Attendance table actions (View Out/Return Detail & Edit Note)
  $('reportBody').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-log-action]');
    if (!btn) return;
    const tr = btn.closest('tr');
    const r = tr && tr._rowData;
    if (!r) return;
    const action = btn.getAttribute('data-log-action');
    const dayStr = currentDashboardData.day || $('day').value;

    if (action === 'view-out') {
      $('out-detail-subtitle').textContent = `${r.name} • Ngày ${dayStr}`;
      const listEl = $('out-detail-list');
      listEl.innerHTML = (r.breaks || [])
        .map((b, i) => {
          const ongoing = !b.back;
          return `
            <div class="flex items-center justify-between gap-3 px-4 py-3 rounded-2xl ${ongoing ? 'bg-amber-50 border border-amber-200' : 'bg-slate-50 border border-slate-100'}">
              <div class="flex items-center gap-2.5">
                <span class="w-6 h-6 rounded-full ${ongoing ? 'bg-amber-500 text-white' : 'bg-brand-100 text-brand-700'} text-xs font-bold flex items-center justify-center">${i + 1}</span>
                <div>
                  <p class="text-xs font-bold text-slate-900">Lượt ${i + 1}</p>
                  <p class="text-[11px] ${ongoing ? 'text-amber-700 font-medium' : 'text-slate-500'}">${ongoing ? 'Đang ở ngoài trường' : 'Đã quay lại trường'}</p>
                </div>
              </div>
              <span class="text-xs font-bold tabular-nums text-slate-800">${b.out} → ${b.back || 'Đang ra ngoài'}</span>
            </div>
          `;
        })
        .join('');
      openModal('modal-out-detail');
    } else if (action === 'edit-note') {
      activeNoteKey = getNoteKey(dayStr, r.name);
      $('note-modal-subtitle').textContent = `${r.name} • Ngày ${dayStr}`;
      $('log-note-textarea').value = notesMap[activeNoteKey] || '';
      openModal('modal-log-note');
    }
  });

  $('form-log-note').addEventListener('submit', (e) => {
    e.preventDefault();
    if (!activeNoteKey) return;
    const val = $('log-note-textarea').value.trim();
    if (val) notesMap[activeNoteKey] = val;
    else delete notesMap[activeNoteKey];
    saveJson(STORAGE_NOTES_KEY, notesMap);
    closeModal('modal-log-note');
    renderDashboardRows();
    showTopToast('Đã lưu ghi chú chấm công', 'success');
  });

  // Export Multi-day Excel Modal
  $('export').addEventListener('click', () => {
    const curDay = $('day').value || new Date().toISOString().slice(0, 10);
    $('export-from-date').value = curDay;
    $('export-to-date').value = curDay;
    openModal('modal-export-excel');
  });
  $('form-export-excel').addEventListener('submit', (e) => {
    e.preventDefault();
    const fromD = $('export-from-date').value;
    const toD = $('export-to-date').value;
    closeModal('modal-export-excel');
    run(() => exportMultiDayExcel(fromD, toD));
  });

  // Staff Editor: Add & Change PIN (Protected by Admin Password)
  $('add').onclick = () => openEditor(null);

  $('reveal-old-pin-btn').addEventListener('click', () => {
    if (!editTeacherRef) return;
    const oldInput = $('oldPinDisplay');
    if (oldPinRevealed) {
      oldPinRevealed = false;
      oldInput.type = 'password';
      oldInput.value = '••••••';
      $('reveal-old-pin-text').textContent = 'Xem';
      return;
    }
    requireAdminPassword(`Nhập mật khẩu Admin để xem mã cũ của ${editTeacherRef.name}.`, () => {
      oldPinRevealed = true;
      oldInput.type = 'text';
      oldInput.value = editTeacherRef.pin || pinCache[editTeacherRef.id] || 'Chưa lưu trên máy này';
      $('reveal-old-pin-text').textContent = 'Ẩn';
      showTopToast('Đã mở xem mã hiện tại', 'info');
    });
  });

  $('editForm').onsubmit = (e) => {
    e.preventDefault();
    const newPinVal = $('newPin').value;
    const saveOp = async () => {
      if (editId) {
        await api('reset', { pin: newPinVal, id: editId });
        pinCache[editId] = newPinVal;
        saveJson(STORAGE_PINS_KEY, pinCache);
      } else {
        const res = await api('add', { pin: newPinVal, name: $('name').value, email: $('mail').value });
        if (res && res.id) {
          pinCache[res.id] = newPinVal;
          saveJson(STORAGE_PINS_KEY, pinCache);
        }
      }
      closeModal('modal-editor');
      $('editForm').reset();
      await staff();
      showTopToast(editId ? 'Đã đổi mã chấm công thành công' : 'Đã thêm giáo viên mới', 'success');
    };

    if (editId) {
      requireAdminPassword(`Nhập mật khẩu Admin để xác nhận đổi mã cho ${editTeacherRef?.name || 'giáo viên'}.`, () => run(saveOp));
    } else {
      run(saveOp);
    }
  };

  // Toggle Access Confirm
  $('confirm-toggle-access-btn').addEventListener('click', () => {
    const r = pendingToggleTeacher;
    pendingToggleTeacher = null;
    closeModal('modal-toggle-access');
    if (!r) return;
    run(async () => {
      await api(r.active ? 'disable' : 'enable', { id: r.id });
      await staff();
      showTopToast(r.active ? `Đã ngừng quyền truy cập của ${r.name}` : `Đã mở lại quyền truy cập cho ${r.name}`, 'info');
    });
  });

  // QR Modal using real ./vendor/qr.js
  $('qr').addEventListener('click', () => {
    if (typeof window.qrcode !== 'function') {
      showImportantAlert('Chưa tải được thư viện QR', 'Vui lòng tải lại trang và thử lại.');
      return;
    }
    const q = window.qrcode(0, 'M');
    q.addData(new URL('./', location.href).href);
    q.make();
    currentQrDataUrl = q.createDataURL(8, 24);
    $('qr-preview-img').src = currentQrDataUrl;
    openModal('modal-qr');
  });

  $('download-qr-btn').addEventListener('click', () => {
    if (!currentQrDataUrl) return;
    downloadUrl(currentQrDataUrl, 'QR-Hong-An-Xuan-Loc.gif');
    showTopToast('Đã tải mã QR chấm công', 'success');
  });
  $('print-qr-btn').addEventListener('click', () => window.print());

  // Settings Forms
  $('form-work-settings').addEventListener('submit', (e) => {
    e.preventDefault();
    settings.workStartTime = $('setting-start-time').value || '07:00';
    settings.graceMinutes = Math.max(0, parseInt($('setting-grace-minutes').value, 10) || 0);
    saveJson(STORAGE_SETTINGS_KEY, settings);
    syncSettingsUI();
    renderDashboardRows();
    showTopToast(`Đã lưu giờ vào làm quy định: ${settings.workStartTime}`, 'success');
  });

  $('form-admin-pass-settings').addEventListener('submit', (e) => {
    e.preventDefault();
    const cur = $('setting-current-admin-pass').value;
    const next = $('setting-new-admin-pass').value.trim();
    if (cur !== settings.adminPassword) {
      showImportantAlert('Sai mật khẩu hiện tại', 'Mật khẩu Admin hiện tại chưa chính xác.');
      return;
    }
    if (next.length < 4) {
      showImportantAlert('Mật khẩu quá ngắn', 'Mật khẩu Admin mới cần ít nhất 4 ký tự.');
      return;
    }
    settings.adminPassword = next;
    saveJson(STORAGE_SETTINGS_KEY, settings);
    $('form-admin-pass-settings').reset();
    showTopToast('Đã cập nhật mật khẩu Admin mới', 'success');
  });

  run(init);
});
