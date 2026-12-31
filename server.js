import express from 'express';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import rateLimit from 'express-rate-limit';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { haversineMeters } from './geo.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const db = new DatabaseSync(process.env.DB_PATH || path.join(__dirname, 'attendance.db'));

db.exec(`
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL,
    store_code TEXT,
    week_off TEXT DEFAULT 'Sun',
    photo TEXT DEFAULT '',
    active INTEGER DEFAULT 1
  );
  CREATE TABLE IF NOT EXISTS stores (
    id TEXT PRIMARY KEY,
    code TEXT UNIQUE NOT NULL,
    lat REAL NOT NULL,
    lng REAL NOT NULL,
    radius_m INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS attendance (
    date TEXT NOT NULL,
    employee_id TEXT NOT NULL,
    status TEXT NOT NULL,
    check_in_at TEXT,
    check_out_at TEXT,
    working_seconds INTEGER DEFAULT 0,
    gps_distance_m INTEGER,
    photo_url TEXT,
    PRIMARY KEY (date, employee_id),
    FOREIGN KEY (employee_id) REFERENCES users(id)
  );
  CREATE TABLE IF NOT EXISTS audit (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at TEXT NOT NULL,
    actor_id TEXT,
    type TEXT NOT NULL,
    message TEXT NOT NULL
  );
`);

const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) throw new Error('JWT_SECRET is required');

function audit(actorId, type, message) {
  db.prepare('INSERT INTO audit(created_at, actor_id, type, message) VALUES (?, ?, ?, ?)')
    .run(new Date().toISOString(), actorId || null, type, message);
}

async function seed() {
  const adminId = process.env.ADMIN_LOGIN_ID || 'SAM-ADMIN';
  const adminPassword = process.env.ADMIN_PASSWORD;
  if (!adminPassword) throw new Error('ADMIN_PASSWORD is required');
  const existing = db.prepare('SELECT id FROM users WHERE id = ?').get(adminId);
  if (!existing) {
    db.prepare(`INSERT INTO users(id, name, password_hash, role, store_code, week_off)
      VALUES (?, ?, ?, ?, ?, ?)`)
      .run(adminId, 'System Administrator', await bcrypt.hash(adminPassword, 12), 'Admin / Ops Lead', 'TBT5', 'Sun');
  }
  const store = db.prepare('SELECT id FROM stores WHERE code = ?').get('TBT5');
  if (!store) {
    db.prepare('INSERT INTO stores(id, code, lat, lng, radius_m) VALUES (?, ?, ?, ?, ?)')
      .run('store_1', 'TBT5', 12.971599, 77.594566, 200);
  }
}

app.disable('x-powered-by');
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", 'data:', 'blob:'],
      mediaSrc: ["'self'", 'blob:'],
      connectSrc: ["'self'"]
    }
  }
}));
app.use(express.json({ limit: '6mb' }));
app.use(cookieParser());
app.use(express.static(path.join(__dirname, 'public')));

const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: true });

function signUser(user) {
  return jwt.sign({ sub: user.id, role: user.role }, JWT_SECRET, { expiresIn: '8h' });
}

function auth(req, res, next) {
  const token = req.cookies?.session;
  if (!token) return res.status(401).json({ error: 'Authentication required' });
  try {
    req.auth = jwt.verify(token, JWT_SECRET);
    next();
  } catch {
    res.status(401).json({ error: 'Session expired' });
  }
}

function admin(req, res, next) {
  if (req.auth.role !== 'Admin / Ops Lead') return res.status(403).json({ error: 'Administrator access required' });
  next();
}

function safeUser(row) {
  if (!row) return null;
  return { id: row.id, name: row.name, role: row.role, storeCode: row.store_code, weekOff: row.week_off, photo: row.photo };
}

app.post('/api/auth/login', loginLimiter, async (req, res) => {
  const id = String(req.body.id || '').trim();
  const password = String(req.body.password || '');
  if (!id || !password) return res.status(400).json({ error: 'Login ID and password are required' });
  const user = db.prepare('SELECT * FROM users WHERE id = ? AND active = 1').get(id);
  if (!user || !(await bcrypt.compare(password, user.password_hash))) {
    audit(id, 'WARN', 'Failed login');
    return res.status(401).json({ error: 'Invalid ID or password' });
  }
  const token = signUser(user);
  res.cookie('session', token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'strict',
    maxAge: 8 * 60 * 60 * 1000
  });
  audit(user.id, 'INFO', 'User logged in');
  res.json({ user: safeUser(user) });
});

app.post('/api/auth/logout', auth, (req, res) => {
  res.clearCookie('session');
  res.json({ ok: true });
});

app.get('/api/me', auth, (req, res) => {
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.auth.sub);
  if (!user) return res.status(401).json({ error: 'User not found' });
  res.json({ user: safeUser(user) });
});

app.get('/api/stores', auth, (req, res) => {
  res.json({ stores: db.prepare('SELECT id, code, lat, lng, radius_m AS radiusM FROM stores').all() });
});

app.get('/api/employees', auth, admin, (req, res) => {
  res.json({
    employees: db.prepare('SELECT id, name, role, store_code AS storeCode, week_off AS weekOff, photo, active FROM users')
      .all()
  });
});

app.post('/api/employees', auth, admin, async (req, res) => {
  const { id, name, role, storeCode, weekOff, password, photo } = req.body;
  if (!id || !name || !role) return res.status(400).json({ error: 'ID, name, and role are required' });
  const employeeId = String(id).trim();
  const existing = db.prepare('SELECT * FROM users WHERE id = ?').get(employeeId);
  if (existing && password) {
    db.prepare('UPDATE users SET name=?, role=?, store_code=?, week_off=?, photo=? WHERE id=?')
      .run(name, role, storeCode || null, weekOff || 'Sun', photo || existing.photo || '', employeeId);
  } else if (existing) {
    db.prepare('UPDATE users SET name=?, role=?, store_code=?, week_off=?, photo=? WHERE id=?')
      .run(name, role, storeCode || null, weekOff || 'Sun', photo || existing.photo || '', employeeId);
  } else {
    if (!password || password.length < 8) return res.status(400).json({ error: 'New accounts require a password of at least 8 characters' });
    db.prepare(`INSERT INTO users(id, name, password_hash, role, store_code, week_off, photo)
      VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(employeeId, name, await bcrypt.hash(password, 12), role, storeCode || null, weekOff || 'Sun', photo || '');
  }
  if (existing && password) {
    db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(await bcrypt.hash(password, 12), employeeId);
  }
  audit(req.auth.sub, 'INFO', `Employee saved: ${employeeId}`);
  res.json({ ok: true });
});

app.delete('/api/employees/:id', auth, admin, (req, res) => {
  db.prepare('DELETE FROM users WHERE id = ?').run(req.params.id);
  audit(req.auth.sub, 'INFO', `Employee deleted: ${req.params.id}`);
  res.json({ ok: true });
});

app.post('/api/stores', auth, admin, (req, res) => {
  const { code, lat, lng, radiusM } = req.body;
  const latitude = Number(lat), longitude = Number(lng), radius = Number(radiusM);
  if (!code || !Number.isFinite(latitude) || Math.abs(latitude) > 90 ||
      !Number.isFinite(longitude) || Math.abs(longitude) > 180 || radius < 1) {
    return res.status(400).json({ error: 'Valid store code, coordinates, and radius are required' });
  }
  const id = `store_${crypto.randomUUID()}`;
  db.prepare(`INSERT INTO stores(id, code, lat, lng, radius_m) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(code) DO UPDATE SET lat=excluded.lat, lng=excluded.lng, radius_m=excluded.radius_m`)
    .run(id, String(code).trim().toUpperCase(), latitude, longitude, Math.round(radius));
  audit(req.auth.sub, 'INFO', `Store saved: ${code}`);
  res.json({ ok: true });
});

app.post('/api/attendance/check-in', auth, async (req, res) => {
  const { lat, lng, accuracy, captchaAnswer, captchaExpected, blinked, photo } = req.body;
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.auth.sub);
  if (!user || !user.store_code) return res.status(400).json({ error: 'No store is assigned to this account' });
  const store = db.prepare('SELECT * FROM stores WHERE code = ?').get(user.store_code);
  if (!store) return res.status(400).json({ error: 'Assigned store is missing' });
  if (!Number.isFinite(Number(lat)) || !Number.isFinite(Number(lng))) return res.status(400).json({ error: 'Location is required' });
  if (Number(accuracy) > 100) return res.status(400).json({ error: 'GPS accuracy is too low; move outdoors and retry' });
  const distance = haversineMeters(Number(lat), Number(lng), store.lat, store.lng);
  if (distance > store.radius_m) return res.status(403).json({ error: `Outside geofence: ${distance}m from store` });
  if (!blinked || Number(captchaAnswer) !== Number(captchaExpected)) return res.status(400).json({ error: 'Liveness challenge failed' });

  let faceVerified = false;
  if (process.env.FACE_MATCH_WEBHOOK_URL) {
    try {
      const match = await fetch(process.env.FACE_MATCH_WEBHOOK_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${process.env.FACE_MATCH_API_KEY || ''}` },
        body: JSON.stringify({ referencePhoto: user.photo, livePhoto: photo })
      });
      if (match.ok) {
        const result = await match.json();
        faceVerified = result.verified === true;
      }
    } catch {}
  }
  if (!faceVerified) return res.status(403).json({ error: 'Face verification failed or provider is not configured' });

  const now = new Date();
  const date = now.toLocaleDateString('en-CA', { timeZone: process.env.APP_TZ || 'UTC' });
  db.prepare(`INSERT INTO attendance(date, employee_id, status, check_in_at, gps_distance_m, photo_url)
    VALUES (?, ?, 'Present', ?, ?, ?)
    ON CONFLICT(date, employee_id) DO UPDATE SET check_in_at=excluded.check_in_at,
      gps_distance_m=excluded.gps_distance_m, photo_url=excluded.photo_url`)
    .run(date, user.id, now.toISOString(), distance, photo ? '[captured]' : '');
  audit(user.id, 'INFO', `Check-in: ${date}, ${distance}m from store`);
  res.json({ ok: true, date, checkInAt: now.toISOString(), distanceM: distance });
});

app.post('/api/attendance/check-out', auth, (req, res) => {
  const userId = req.auth.sub;
  const now = new Date();
  const date = now.toLocaleDateString('en-CA', { timeZone: process.env.APP_TZ || 'UTC' });
  const row = db.prepare('SELECT * FROM attendance WHERE date=? AND employee_id=?').get(date, userId);
  if (!row?.check_in_at) return res.status(400).json({ error: 'No active check-in found' });
  const seconds = Math.max(0, Math.floor((now.getTime() - Date.parse(row.check_in_at)) / 1000));
  db.prepare('UPDATE attendance SET check_out_at=?, working_seconds=? WHERE date=? AND employee_id=?')
    .run(now.toISOString(), seconds, date, userId);
  audit(userId, 'INFO', `Check-out: ${date}, ${seconds}s worked`);
  res.json({ ok: true, checkOutAt: now.toISOString(), workingSeconds: seconds });
});

app.get('/api/attendance', auth, (req, res) => {
  const month = String(req.query.month || '').trim();
  const monthPattern = /^\d{4}-\d{2}$/;
  if (!monthPattern.test(month)) return res.status(400).json({ error: 'month must be YYYY-MM' });
  let employeeId = req.auth.sub;
  if (req.auth.role === 'Admin / Ops Lead' && req.query.employeeId) employeeId = String(req.query.employeeId);
  const rows = db.prepare(`SELECT a.*, u.name AS employee_name, u.store_code FROM attendance a
    JOIN users u ON u.id=a.employee_id
    WHERE a.employee_id=? AND a.date LIKE ? ORDER BY a.date DESC`)
    .all(employeeId, `${month}%`);
  res.json({ rows });
});

app.get('/api/audit', auth, admin, (req, res) => {
  res.json({ rows: db.prepare('SELECT * FROM audit ORDER BY id DESC LIMIT 500').all() });
});

app.use((req, res) => res.status(404).json({ error: 'Not found' }));

await seed();
const port = Number(process.env.PORT || 3000);
app.listen(port, () => console.log(`Attendance app listening on http://localhost:${port}`));
