let currentUser = null;
let locationVerified = null;
let capturedPhoto = null;
let mediaStream = null;
let captchaExpected = null;

const $ = id => document.getElementById(id);

function notice(message) {
  const el = $('notice');
  el.textContent = message;
  el.classList.add('visible');
  clearTimeout(notice.timeout);
  notice.timeout = setTimeout(() => el.classList.remove('visible'), 5000);
}

async function api(url, options = {}) {
  const response = await fetch(url, { credentials: 'same-origin', ...options });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || 'Request failed');
  return body;
}

function generateCaptcha() {
  const a = Math.floor(Math.random() * 9) + 1;
  const b = Math.floor(Math.random() * 9) + 1;
  captchaExpected = a + b;
  $('captchaQuestion').textContent = `${a} + ${b} = ?`;
  $('livenessStatus').textContent = 'Unlocked';
}

async function loadMe() {
  try {
    const { user } = await api('/api/me');
    showDashboard(user);
  } catch {
    showLogin();
  }
}

function showLogin() {
  currentUser = null;
  $('loginView').classList.remove('hidden');
  $('dashboardView').classList.add('hidden');
  $('logoutButton').classList.add('hidden');
}

function showDashboard(user) {
  currentUser = user;
  $('loginView').classList.add('hidden');
  $('dashboardView').classList.remove('hidden');
  $('logoutButton').classList.remove('hidden');
  $('welcomeName').textContent = `Hi, ${user.name}`;
  $('roleBadge').textContent = user.role;
  $('adminView').classList.toggle('hidden', user.role !== 'Admin / Ops Lead');
  generateCaptcha();
  loadLedger();
  if (user.role === 'Admin / Ops Lead') loadAdmin();
}

$('loginForm').addEventListener('submit', async event => {
  event.preventEvent?.();
  event.preventDefault();
  const button = event.submitter;
  button.disabled = true;
  try {
    const { user } = await api('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: $('loginId').value.trim(), password: $('loginPassword').value })
    });
    showDashboard(user);
  } catch (error) {
    notice(error.message);
  } finally {
    button.disabled = false;
  }
});

$('logoutButton').addEventListener('click', async () => {
  await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
  showLogin();
});

$('verifyLocation').addEventListener('click', () => {
  if (!navigator.geolocation) return notice('Geolocation is not supported');
  $('verifyLocation').disabled = true;
  navigator.geolocation.getCurrentPosition(async position => {
    try {
      locationVerified = {
        lat: position.coords.latitude,
        lng: position.coords.longitude,
        accuracy: position.coords.accuracy
      };
      $('locationStatus').textContent = 'Captured';
      notice('Location captured. Check-in verification occurs on the server.');
    } finally {
      $('verifyLocation').disabled = false;
    }
  }, error => {
    $('verifyLocation').disabled = false;
    notice(`Location unavailable: ${error.message}`);
  }, { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 });
});

$('openCamera').addEventListener('click', async () => {
  try {
    mediaStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user' }, audio: false });
    $('cameraVideo').srcObject = mediaStream;
    document.querySelector('.camera-row').classList.add('active');
    $('cameraStatus').textContent = 'Ready';
  } catch (error) {
    notice(`Camera unavailable: ${error.message}`);
  }
});

$('capturePhoto').addEventListener('click', () => {
  if (!$('cameraVideo').srcObject) return notice('Open the camera first');
  const video = $('cameraVideo'), canvas = $('photoCanvas');
  canvas.width = video.videoWidth || 640;
  canvas.height = video.videoHeight || 480;
  canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
  capturedPhoto = canvas.toDataURL('image/jpeg', 0.75);
  $('cameraStatus').textContent = 'Captured';
  if (mediaStream) mediaStream.getTracks().forEach(track => track.stop());
});

$('checkIn').addEventListener('click', async () => {
  if (!locationVerified) return notice('Complete location verification');
  if (Number($('captchaAnswer').value) !== captchaExpected || !$('blinkCheckbox').checked) return notice('Complete the liveness challenge');
  if (!capturedPhoto) return notice('Capture a live photo');
  $('checkIn').disabled = true;
  try {
    await api('/api/attendance/check-in', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        lat: locationVerified.lat,
        lng: locationVerified.lng,
        accuracy: locationVerified.accuracy,
        captchaAnswer: $('captchaAnswer').value,
        captchaExpected,
        blinked: $('blinkCheckbox').checked,
        photo: capturedPhoto
      })
    });
    notice('Checked in');
    await loadLedger();
  } catch (error) {
    notice(error.message);
  } finally {
    $('checkIn').disabled = false;
  }
});

$('checkOut').addEventListener('click', async () => {
  try {
    await api('/api/attendance/check-out', { method: 'POST' });
    notice('Checked out');
    await loadLedger();
  } catch (error) {
    notice(error.message);
  }
});

async function loadLedger() {
  const month = $('ledgerMonth').value || new Date().toISOString().slice(0, 7);
  $('ledgerMonth').value = month;
  try {
    const { rows } = await api(`/api/attendance?month=${encodeURIComponent(month)}`);
    $('ledgerBody').innerHTML = rows.length ? rows.map(row => {
      const seconds = Number(row.working_seconds || 0);
      const hours = `${String(Math.floor(seconds / 3600)).padStart(2, '0')}:${String(Math.floor(seconds % 3600 / 60)).padStart(2, '0')}`;
      return `<tr><td data-label="Date">${escapeHtml(row.date)}</td><td data-label="Status">${escapeHtml(row.status)}</td><td data-label="Check-in">${escapeHtml(row.check_in_at ? new Date(row.check_in_at).toLocaleTimeString() : '-')}</td><td data-label="Check-out">${escapeHtml(row.check_out_at ? new Date(row.check_out_at).toLocaleTimeString() : '-')}</td><td data-label="Hours">${hours}</td></tr>`;
    }).join('') : '<tr><td data-label="Date" colspan="5">No records</td></tr>';
  } catch (error) {
    notice(error.message);
  }
}

$('ledgerMonth').addEventListener('change', loadLedger);

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[char]);
}

$('employeeForm').addEventListener('submit', async event => {
  event.preventDefault();
  try {
    await api('/api/employees', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        id: $('employeeId').value,
        name: $('employeeName').value,
        role: $('employeeRole').value,
        storeCode: $('employeeStore').value,
        password: $('employeePassword').value
      })
    });
    event.target.reset();
    notice('Employee saved');
    await loadAdmin();
  } catch (error) {
    notice(error.message);
  }
});

$('storeForm').addEventListener('submit', async event => {
  event.preventEvent?.();
  event.preventDefault();
  try {
    await api('/api/stores', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        code: $('storeCode').value,
        lat: $('storeLat').value,
        lng: $('storeLng').value,
        radiusM: $('storeRadius').value
      })
    });
    notice('Store saved');
  } catch (error) {
    notice(error.message);
  }
});

async function loadAdmin() {
  try {
    const [{ employees }, { rows }] = await Promise.all([
      api('/api/employees'),
      api('/api/audit')
    ]);
    $('employeeList').innerHTML = `<table><thead><tr><th>ID</th><th>Name</th><th>Role</th><th>Store</th></tr></thead><tbody>${employees.map(employee =>
      `<tr><td>${escapeHtml(employee.id)}</td><td>${escapeHtml(employee.name)}</td><td>${escapeHtml(employee.role)}</td><td>${escapeHtml(employee.store_code || employee.storeCode)}</td></tr>`
    ).join('')}</tbody></table>`;
    $('auditList').innerHTML = `<table><thead><tr><th>Time</th><th>Type</th><th>Message</th></tr></thead><tbody>${rows.map(row =>
      `<tr><td>${escapeHtml(row.created_at)}</td><td>${escapeHtml(row.type)}</td><td>${escapeHtml(row.message)}</td></tr>`
    ).join('')}</tbody></table>`;
  } catch (error) {
    notice(error.message);
  }
}

loadMe();
