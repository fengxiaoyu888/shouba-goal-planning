const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = Number(process.env.PORT || 5000);
const DIR = path.resolve(__dirname, '..');
const USERS_FILE = path.join(DIR, 'assets', 'users.json');
const APP_VERSION = process.env.APP_VERSION || 'local';
const SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const CSRF_TOKEN_BYTES = 32;
const BACKUP_RETENTION_DAYS = 7;
const SESSION_TTL_SECONDS = Math.floor(SESSION_TTL_MS / 1000);
const REDIS_URL = process.env.UPSTASH_REDIS_REST_URL || '';
const REDIS_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || '';
const REQUIRE_PERSISTENT_SESSION = process.env.REQUIRE_PERSISTENT_SESSION === 'true';
const IMA_CLIENT_ID = process.env.IMA_OPENAPI_CLIENTID || '';
const IMA_API_KEY = process.env.IMA_OPENAPI_APIKEY || '';
const IMA_KNOWLEDGE_BASE_ID = process.env.IMA_KNOWLEDGE_BASE_ID || '';
const IMA_KNOWLEDGE_API_PATH = '/openapi/wiki/v1/search_knowledge';
const sessions = new Map();
const loginAttempts = new Map();
const accountLocks = new Map();
const exportStore = new Map();
const chatAttempts = new Map();
const APP_DATA_FILE = path.join(DIR, 'assets', 'app-data.json');
const APP_DATA_BIN_ID = process.env.JSONBIN_APP_DATA_BIN_ID || '';
const EDIT_DATA_BIN_ID = process.env.JSONBIN_EDIT_DATA_BIN_ID || '';
const EDIT_DATA_FILE = path.join(DIR, 'assets', 'edit-data.json');
let appData = { version: 1, teams: {}, activities: [], announcements: [], metrics: {}, sync: {} };
let editData = {};

function incrementMetric(name, amount = 1) {
  if (!appData.metrics || typeof appData.metrics !== 'object') appData.metrics = {};
  appData.metrics[name] = Number(appData.metrics[name] || 0) + amount;
}

function markDataSync(storage) {
  appData.sync = { storage, syncedAt: new Date().toISOString(), version: APP_VERSION };
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

function sendJson(res, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

function sendText(res, status, text, extraHeaders = {}) {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', ...extraHeaders });
  res.end(text);
}

function isSecureRequest(req) {
  return process.env.NODE_ENV === 'production' || req.headers['x-forwarded-proto'] === 'https';
}

function setSessionCookie(res, sid, secure) {
  const flags = [`sb_session=${sid}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`];
  if (secure) flags.push('Secure');
  res.setHeader('Set-Cookie', flags.join('; '));
}

function clearSessionCookie(res, secure) {
  const flags = ['sb_session=', 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0'];
  if (secure) flags.push('Secure');
  res.setHeader('Set-Cookie', flags.join('; '));
}

function parseCookies(req) {
  const out = {};
  const raw = req.headers.cookie || '';
  raw.split(';').forEach(pair => {
    const index = pair.indexOf('=');
    if (index < 0) return;
    out[pair.slice(0, index).trim()] = decodeURIComponent(pair.slice(index + 1).trim());
  });
  return out;
}

function clientIp(req) {
  return String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown').split(',')[0].trim();
}

function readBody(req, limit = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let body = '';
    req.on('data', chunk => {
      size += chunk.length;
      if (size > limit) {
        reject(Object.assign(new Error('请求体过大'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      body += chunk;
    });
    req.on('end', () => resolve(body));
    req.on('error', reject);
  });
}

async function readJsonBody(req) {
  const raw = await readBody(req);
  try { return JSON.parse(raw || '{}'); }
  catch (error) { throw Object.assign(new Error('JSON 格式无效'), { statusCode: 400 }); }
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, 64, { N: 16384, r: 8, p: 1 }).toString('hex');
  return `scrypt$16384$8$1$${salt}$${derived}`;
}

function verifyPassword(password, encoded) {
  try {
    const [scheme, n, r, p, salt, expectedHex] = String(encoded || '').split('$');
    if (scheme !== 'scrypt' || !n || !r || !p || !salt || !expectedHex) return false;
    const actual = crypto.scryptSync(String(password), salt, 64, { N: Number(n), r: Number(r), p: Number(p) });
    const expected = Buffer.from(expectedHex, 'hex');
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  } catch (error) {
    return false;
  }
}

function publicUser(user) {
  return {
    username: user.username,
    name: user.name || user.username,
    role: user.role === 'admin' ? 'admin' : 'viewer',
    avatar: user.avatar || '👤',
    status: user.status === 'inactive' ? 'inactive' : 'active',
    lastLogin: user.lastLogin || null,
    mustChangePassword: Boolean(user.mustChangePassword),
  };
}

function validateUsername(username) {
  return typeof username === 'string' && /^[A-Za-z0-9_\u4e00-\u9fa5.-]{2,32}$/.test(username);
}

async function readUsers() {
  const raw = await fs.promises.readFile(USERS_FILE, 'utf8');
  const users = JSON.parse(raw);
  if (!Array.isArray(users)) throw new Error('用户数据格式无效');
  return users;
}

async function writeUsers(users) {
  const tempFile = `${USERS_FILE}.tmp`;
  await fs.promises.writeFile(tempFile, JSON.stringify(users, null, 2), 'utf8');
  await fs.promises.rename(tempFile, USERS_FILE);
}

async function loadAppData() {
  try {
    const raw = await fs.promises.readFile(APP_DATA_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') appData = { ...appData, ...parsed };
  } catch (error) {
    if (error.code !== 'ENOENT') console.error('[AppData] 本地读取失败:', error.message);
  }
  if (APP_DATA_BIN_ID && process.env.JSONBIN_API_KEY) {
    try {
      const response = await jsonbinRequest('GET', `/v3/b/${APP_DATA_BIN_ID}/latest`);
      if (!response.ok || !response.data || !response.data.record || typeof response.data.record !== 'object') {
        throw new Error(`jsonbin.io 读取失败，状态 ${response.status || 'unknown'}`);
      }
      appData = { ...appData, ...response.data.record };
    } catch (error) {
      console.error('[AppData] jsonbin.io 读取失败:', error.message);
      throw Object.assign(new Error('云端应用数据不可用，已停止启动以避免使用过期本地数据'), { statusCode: 503 });
    }
  }
  return appData;
}

async function saveAppData() {
  if (APP_DATA_BIN_ID && process.env.JSONBIN_API_KEY) {
    const response = await jsonbinRequest('PUT', `/v3/b/${APP_DATA_BIN_ID}`, appData);
    if (!response.ok) throw Object.assign(new Error('云端数据保存失败'), { statusCode: 503 });
  } else if (process.env.NODE_ENV === 'production' && process.env.REQUIRE_CLOUD_STORAGE === 'true') {
    throw Object.assign(new Error('生产环境未配置应用云端存储'), { statusCode: 503 });
  }
  const tempFile = `${APP_DATA_FILE}.tmp`;
  await fs.promises.writeFile(tempFile, JSON.stringify(appData, null, 2), 'utf8');
  await fs.promises.rename(tempFile, APP_DATA_FILE);
}

async function loadEditData() {
  try {
    const raw = await fs.promises.readFile(EDIT_DATA_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') editData = parsed;
  } catch (error) {
    if (error.code !== 'ENOENT') console.error('[EditData] 本地读取失败:', error.message);
  }
  if (EDIT_DATA_BIN_ID && process.env.JSONBIN_API_KEY) {
    try {
      const response = await jsonbinRequest('GET', `/v3/b/${EDIT_DATA_BIN_ID}/latest`);
      if (!response.ok || !response.data || !response.data.record || typeof response.data.record !== 'object') throw new Error(`jsonbin.io 读取失败，状态 ${response.status || 'unknown'}`);
      editData = response.data.record;
    } catch (error) {
      console.error('[EditData] jsonbin.io 读取失败:', error.message);
      throw Object.assign(new Error('云端编辑数据不可用，已停止启动以避免使用过期本地数据'), { statusCode: 503 });
    }
  }
}

async function saveEditData() {
  if (EDIT_DATA_BIN_ID && process.env.JSONBIN_API_KEY) {
    const response = await jsonbinRequest('PUT', `/v3/b/${EDIT_DATA_BIN_ID}`, editData);
    if (!response.ok) throw Object.assign(new Error('编辑内容云端保存失败'), { statusCode: 503 });
  } else if (process.env.NODE_ENV === 'production' && process.env.REQUIRE_CLOUD_STORAGE === 'true') {
    throw Object.assign(new Error('生产环境未配置编辑数据云端存储'), { statusCode: 503 });
  }
  const tempFile = `${EDIT_DATA_FILE}.tmp`;
  await fs.promises.writeFile(tempFile, JSON.stringify(editData, null, 2), 'utf8');
  await fs.promises.rename(tempFile, EDIT_DATA_FILE);
}

function normalizeEditItems(items) {
  if (!Array.isArray(items) || items.length > 1000) throw Object.assign(new Error('编辑内容数量无效'), { statusCode: 400 });
  return items.map(item => {
    const selector = String(item && item.selector || '').trim().slice(0, 300);
    const text = String(item && (item.text ?? item.html) || '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').slice(0, 1000);
    if (!selector) throw Object.assign(new Error('编辑选择器不能为空'), { statusCode: 400 });
    return { selector, text };
  });
}

async function handleEditData(req, res, session) {
  const key = session.user.username;
  if (req.method === 'GET') return sendJson(res, 200, { items: Array.isArray(editData[key]) ? editData[key] : [] });
  if (req.method === 'DELETE') {
    delete editData[key];
    await saveEditData();
    return sendJson(res, 200, { success: true });
  }
  const body = await readJsonBody(req);
  editData[key] = normalizeEditItems(body.items);
  await saveEditData();
  addAuditActivity(key, 'edit', '保存编辑模式内容', req, { target: key });
  incrementMetric('editCount');
  markDataSync(APP_DATA_BIN_ID && process.env.JSONBIN_API_KEY ? 'jsonbin' : 'local');
  await saveAppData();
  return sendJson(res, 200, { success: true, count: editData[key].length });
}

function getUserKey(session) {
  return session.user.username;
}

function normalizeTeamRecord(input) {
  if (!input || typeof input !== 'object') throw Object.assign(new Error('团队数据格式无效'), { statusCode: 400 });
  const record = JSON.parse(JSON.stringify(input));
  if (!Array.isArray(record.level1Directors) || !Array.isArray(record.level2Directors)) {
    throw Object.assign(new Error('团队数据缺少董事列表'), { statusCode: 400 });
  }
  if (record.level1Directors.length + record.level2Directors.length > 500) {
    throw Object.assign(new Error('团队成员数量不能超过 500 人'), { statusCode: 400 });
  }
  record.savedAt = Number.isFinite(record.savedAt) ? record.savedAt : Date.now();
  record.teamLabel = String(record.teamLabel || '团队架构').slice(0, 120);
  return record;
}

function addAuditActivity(operator, action, detail, req, options = {}) {
  const entry = {
    operator: String(operator || 'system').slice(0, 80),
    username: String(operator || 'system').slice(0, 80),
    action: String(action).slice(0, 40),
    detail: String(detail || '').slice(0, 300),
    target: String(options.target || '').slice(0, 120),
    result: options.result === 'failure' ? 'failure' : 'success',
    ip: req ? clientIp(req) : 'system',
    userAgent: req ? String(req.headers['user-agent'] || '').slice(0, 300) : 'system',
    time: Date.now()
  };
  appData.activities.unshift(entry);
  if (appData.activities.length > 500) appData.activities.length = 500;
  return entry;
}

async function handleTeamList(req, res, session) {
  const list = Array.isArray(appData.teams[getUserKey(session)]) ? appData.teams[getUserKey(session)] : [];
  return sendJson(res, 200, { teams: list.slice(-20).reverse() });
}

async function handleTeamSave(req, res, session) {
  const body = await readJsonBody(req);
  const record = normalizeTeamRecord(body.team || body);
  const key = getUserKey(session);
  const list = Array.isArray(appData.teams[key]) ? appData.teams[key] : [];
  list.push(record);
  appData.teams[key] = list.slice(-20);
  addAuditActivity(key, 'goal', '保存了团队架构：' + record.teamLabel, req, { target: key });
  incrementMetric('goalSaveCount');
  markDataSync(APP_DATA_BIN_ID && process.env.JSONBIN_API_KEY ? 'jsonbin' : 'local');
  await saveAppData();
  return sendJson(res, 200, { success: true, team: record, teams: appData.teams[key].slice(-20).reverse() });
}

async function handleActivityList(req, res, session) {
  const isAdmin = session.user.role === 'admin';
  const items = isAdmin ? appData.activities : appData.activities.filter(item => item.username === getUserKey(session));
  return sendJson(res, 200, { activities: items.slice(0, 100) });
}

async function handleActivityCreate(req, res, session) {
  const body = await readJsonBody(req);
  const allowedActions = new Set(['chat', 'goal', 'login', 'logout', 'export', 'import', 'announcement', 'backup', 'edit', 'profile', 'account']);
  const action = String(body.action || '').trim();
  const detail = String(body.detail || '').trim();
  if (!allowedActions.has(action) || action.length > 40) return sendJson(res, 400, { error: '活动类型无效' });
  addAuditActivity(getUserKey(session), action, detail, req, { target: body.target });
  incrementMetric(`${action}Count`);
  await saveAppData();
  return sendJson(res, 201, { success: true });
}

async function handleAnnouncement(req, res, session) {
  if (req.method === 'GET') return sendJson(res, 200, { announcements: appData.announcements.slice(0, 50) });
  if (session.user.role !== 'admin') return sendJson(res, 403, { error: '没有权限发布公告' });
  const body = await readJsonBody(req);
  const title = String(body.title || '').trim().slice(0, 120);
  const content = String(body.content || '').trim().slice(0, 5000);
  if (!title || !content) return sendJson(res, 400, { error: '公告标题和内容不能为空' });
  const announcement = { id: crypto.randomBytes(8).toString('hex'), title, content, username: getUserKey(session), time: Date.now() };
  appData.announcements.unshift(announcement);
  appData.announcements = appData.announcements.slice(0, 50);
  addAuditActivity(getUserKey(session), 'announcement', '发布公告：' + title, req, { target: announcement.id });
  incrementMetric('announcementCount');
  markDataSync(APP_DATA_BIN_ID && process.env.JSONBIN_API_KEY ? 'jsonbin' : 'local');
  await saveAppData();
  return sendJson(res, 200, { success: true, announcement });
}

async function migratePlaintextUsers() {
  const users = await readUsers();
  let changed = false;
  const migrated = users.map(user => {
    if (!user.passwordHash && user.password) {
      changed = true;
      const next = { ...user, passwordHash: hashPassword(user.password) };
      delete next.password;
      return next;
    }
    return user;
  });
  if (changed) await writeUsers(migrated);
  return migrated;
}

function sessionKey(sid) {
  return `shouba:session:${sid}`;
}

async function persistentSessionCommand(command, args = []) {
  if (!REDIS_URL || !REDIS_TOKEN) {
    if (REQUIRE_PERSISTENT_SESSION) throw Object.assign(new Error('生产环境未配置持久化 Session'), { statusCode: 503 });
    return null;
  }
  const response = await fetch(`${REDIS_URL}/${command}/${args.map(value => encodeURIComponent(value)).join('/')}`, {
    headers: { Authorization: `Bearer ${REDIS_TOKEN}` }
  });
  if (!response.ok) throw Object.assign(new Error('持久化 Session 服务不可用'), { statusCode: 503 });
  const data = await response.json();
  return data.result;
}

async function createSession(user) {
  const sid = crypto.randomBytes(32).toString('base64url');
  const csrfToken = crypto.randomBytes(CSRF_TOKEN_BYTES).toString('base64url');
  const session = { user: publicUser(user), csrfToken, expiresAt: Date.now() + SESSION_TTL_MS };
  sessions.set(sid, session);
  await persistentSessionCommand('set', [sessionKey(sid), JSON.stringify(session), 'EX', String(SESSION_TTL_SECONDS)]);
  return sid;
}

async function getCsrfToken(req) {
  const session = await getSession(req);
  return session ? session.csrfToken : null;
}

function requireCsrf(req, res, session) {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return true;
  const provided = String(req.headers['x-csrf-token'] || '');
  if (!session || !provided || !session.csrfToken || provided !== session.csrfToken) {
    sendJson(res, 403, { error: 'CSRF Token 缺失或无效' });
    return false;
  }
  return true;
}

async function getSession(req) {
  const sid = parseCookies(req).sb_session;
  if (!sid) return null;
  let session = sessions.get(sid);
  if (!session && REDIS_URL && REDIS_TOKEN) {
    const raw = await persistentSessionCommand('get', [sessionKey(sid)]);
    if (raw) {
      try { session = JSON.parse(raw); sessions.set(sid, session); } catch (_) { session = null; }
    }
  }
  if (!session) return null;
  if (session.expiresAt <= Date.now()) {
    sessions.delete(sid);
    await persistentSessionCommand('del', [sessionKey(sid)]);
    return null;
  }
  session.expiresAt = Date.now() + SESSION_TTL_MS;
  sessions.set(sid, session);
  await persistentSessionCommand('set', [sessionKey(sid), JSON.stringify(session), 'EX', String(SESSION_TTL_SECONDS)]);
  return { sid, ...session };
}

async function saveSession(session) {
  sessions.set(session.sid, { user: session.user, csrfToken: session.csrfToken, expiresAt: session.expiresAt });
  await persistentSessionCommand('set', [sessionKey(session.sid), JSON.stringify(sessions.get(session.sid)), 'EX', String(SESSION_TTL_SECONDS)]);
}

async function deleteSession(sid) {
  sessions.delete(sid);
  await persistentSessionCommand('del', [sessionKey(sid)]);
}

async function requireSession(req, res, role) {
  const session = await getSession(req);
  if (!session) {
    sendJson(res, 401, { error: '未登录或登录已过期' });
    return null;
  }
  if (role && session.user.role !== role) {
    sendJson(res, 403, { error: '没有权限执行此操作' });
    return null;
  }
  if (!requireCsrf(req, res, session)) return null;
  return session;
}

function passwordIsWeak(password) {
  const value = String(password || '');
  return value.length < 8 || !/[A-Za-z]/.test(value) || !/\d/.test(value);
}

function isAccountLocked(username, ip) {
  const key = `${username}:${ip}`;
  const entry = accountLocks.get(key);
  if (!entry) return false;
  if (entry.until <= Date.now()) { accountLocks.delete(key); return false; }
  return true;
}

function recordLoginFailure(username, ip) {
  const key = `${username}:${ip}`;
  const entry = accountLocks.get(key) || { count: 0, until: 0 };
  entry.count += 1;
  if (entry.count >= 5) { entry.until = Date.now() + 15 * 60 * 1000; entry.count = 0; }
  accountLocks.set(key, entry);
}

function clearLoginFailure(username, ip) {
  accountLocks.delete(`${username}:${ip}`);
}

function isRateLimited(store, key, max, windowMs) {
  const now = Date.now();
  const entry = store.get(key) || { count: 0, resetAt: now + windowMs };
  if (entry.resetAt <= now) {
    entry.count = 0;
    entry.resetAt = now + windowMs;
  }
  entry.count += 1;
  store.set(key, entry);
  return entry.count > max;
}

function isSameOriginWrite(req) {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return true;
  const origin = req.headers.origin || req.headers.referer;
  if (!origin) return false;
  try {
    return new URL(origin).host === req.headers.host;
  } catch (error) {
    return false;
  }
}

function securityHeaders(req, res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; font-src 'self' data:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'");
  if (isSecureRequest(req)) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
}

async function pruneBackups() {
  const assetsDir = path.join(DIR, 'assets');
  const files = await fs.promises.readdir(assetsDir).catch(() => []);
  const cutoff = Date.now() - BACKUP_RETENTION_DAYS * 24 * 60 * 60 * 1000;
  await Promise.all(files.filter(name => name.startsWith('backup-') && name.endsWith('.json')).map(async name => {
    const filePath = path.join(assetsDir, name);
    const stat = await fs.promises.stat(filePath).catch(() => null);
    if (stat && stat.mtimeMs < cutoff) await fs.promises.unlink(filePath).catch(() => {});
  }));
}

function jsonbinRequest(method, apiPath, body) {
  const apiKey = process.env.JSONBIN_API_KEY || '';
  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname: 'api.jsonbin.io', path: apiPath, method,
      headers: { 'X-Master-Key': apiKey, 'Content-Type': 'application/json', 'X-Bin-Versioning': 'false' },
    }, response => {
      let raw = '';
      response.on('data', chunk => { raw += chunk; });
      response.on('end', () => {
        let data = null;
        try { data = JSON.parse(raw); } catch (_) {}
        resolve({ ok: response.statusCode >= 200 && response.statusCode < 300, status: response.statusCode, data });
      });
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

function imaSearchKnowledge(query) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify({ query, cursor: '', knowledge_base_id: IMA_KNOWLEDGE_BASE_ID });
    const req = https.request({
      hostname: 'ima.qq.com',
      path: IMA_KNOWLEDGE_API_PATH,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'ima-openapi-clientid': IMA_CLIENT_ID,
        'ima-openapi-apikey': IMA_API_KEY,
        'Content-Length': Buffer.byteLength(payload),
      },
    }, response => {
      let raw = '';
      response.on('data', chunk => { raw += chunk; });
      response.on('end', () => {
        let data = null;
        try { data = JSON.parse(raw); } catch (_) {}
        if (response.statusCode < 200 || response.statusCode >= 300 || !data || data.code !== 0) {
          return reject(Object.assign(new Error('IMA 知识库检索失败'), { statusCode: 502, upstreamStatus: response.statusCode }));
        }
        const items = Array.isArray(data.data?.info_list) ? data.data.info_list : [];
        resolve(items.slice(0, 5).map(item => ({
          title: String(item.title || '').slice(0, 200),
          content: String(item.highlight_content || '').slice(0, 1800),
        })).filter(item => item.title || item.content));
      });
    });
    req.setTimeout(8000, () => req.destroy(Object.assign(new Error('IMA 知识库检索超时'), { statusCode: 504 })));
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

async function imaSearchKnowledgeMulti(query) {
  const normalized = String(query || '').trim().slice(0, 6000);
  const queries = [normalized];
  const keywords = [
    '客户 不配合 打卡 饮食 沟通',
    '客户沟通 共情 不指责 找原因 轻量执行',
    '减脂客户 打卡 应酬 不上称',
    '销售 服务 客户 痛点 倾听 引导',
  ];
  for (const item of keywords) if (!queries.includes(item)) queries.push(item);
  const results = await Promise.allSettled(queries.map(item => imaSearchKnowledge(item)));
  const merged = [];
  const seen = new Set();
  for (const result of results) {
    if (result.status !== 'fulfilled') continue;
    for (const item of result.value) {
      const key = `${item.title}\n${item.content}`;
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(item);
    }
  }
  return merged.slice(0, 8);
}

async function readUsersWithStorage() {
  const apiKey = process.env.JSONBIN_API_KEY || '';
  const binId = process.env.JSONBIN_BIN_ID || '';
  if (apiKey && binId) {
    try {
      const response = await jsonbinRequest('GET', `/v3/b/${binId}/latest`);
      if (response.ok && response.data && Array.isArray(response.data.record)) return response.data.record;
      throw new Error(`jsonbin.io 读取失败，状态 ${response.status || 'unknown'}`);
    } catch (error) {
      console.error('[Users] jsonbin.io 读取失败:', error.message);
      throw Object.assign(new Error('云端用户数据不可用'), { statusCode: 503 });
    }
  }
  if (process.env.NODE_ENV === 'production' && process.env.REQUIRE_CLOUD_STORAGE === 'true') {
    throw Object.assign(new Error('生产环境未配置用户云端存储'), { statusCode: 503 });
  }
  return readUsers();
}

async function writeUsersWithStorage(users) {
  const apiKey = process.env.JSONBIN_API_KEY || '';
  const binId = process.env.JSONBIN_BIN_ID || '';
  if (apiKey && binId) {
    try {
      const response = await jsonbinRequest('PUT', `/v3/b/${binId}`, users);
      if (response.ok) return { storage: 'jsonbin' };
      console.error('[Users] jsonbin.io 写入失败, status:', response.status);
      throw Object.assign(new Error('云端用户数据保存失败'), { statusCode: 503 });
    } catch (error) {
      console.error('[Users] jsonbin.io 写入异常:', error.message);
      if (error.statusCode) throw error;
      throw Object.assign(new Error('云端用户数据暂时不可用'), { statusCode: 503 });
    }
  }
  if (process.env.NODE_ENV === 'production' && process.env.REQUIRE_CLOUD_STORAGE === 'true') {
    throw Object.assign(new Error('生产环境未配置用户云端存储'), { statusCode: 503 });
  }
  await writeUsers(users);
  return { storage: 'local' };
}

async function handleLogin(req, res) {
  const ip = clientIp(req);
  if (isRateLimited(loginAttempts, ip, 12, 15 * 60 * 1000)) {
    return sendJson(res, 429, { error: '登录尝试过于频繁，请 15 分钟后再试' });
  }
  const body = await readJsonBody(req);
  const username = String(body.username || '').trim();
  const password = String(body.password || '');
  if (!username || !password) return sendJson(res, 400, { error: '账号和密码不能为空' });
  if (isAccountLocked(username, ip)) return sendJson(res, 423, { error: '账号暂时锁定，请 15 分钟后再试' });
  const users = await readUsersWithStorage();
  const user = users.find(item => item.username === username);
  if (!user || user.status === 'inactive' || !verifyPassword(password, user.passwordHash)) {
    recordLoginFailure(username, ip);
    addAuditActivity(username || 'unknown', 'login', '登录失败', req, { target: username, result: 'failure' });
    await saveAppData().catch(error => console.error('[Audit] 登录失败日志保存失败:', error.message));
    return sendJson(res, 401, { error: '账号或密码错误' });
  }
  clearLoginFailure(username, ip);
  loginAttempts.delete(ip);
  user.lastLogin = Date.now();
  try {
    await writeUsersWithStorage(users);
  } catch (error) {
    addAuditActivity(username, 'login', '登录后更新用户状态失败', req, { target: username, result: 'failure' });
    throw error;
  }
  addAuditActivity(username, 'login', '登录成功', req, { target: username });
  incrementMetric('loginCount');
  const sid = await createSession(user);
  setSessionCookie(res, sid, isSecureRequest(req));
  return sendJson(res, 200, { user: publicUser(user), mustChangePassword: Boolean(user.mustChangePassword) });
}

async function handleUserUpdate(req, res, session) {
  const body = await readJsonBody(req);
  const incoming = Array.isArray(body) ? body : body.users;
  if (!Array.isArray(incoming)) throw Object.assign(new Error('用户数据必须是数组'), { statusCode: 400 });
  const existing = await readUsersWithStorage();
  const existingByName = new Map(existing.map(user => [user.username, user]));
  const seen = new Set();
  const next = [];
  for (const item of incoming) {
    const username = String(item.username || '').trim();
    if (!validateUsername(username) || seen.has(username)) throw Object.assign(new Error('存在无效或重复的账号'), { statusCode: 400 });
    seen.add(username);
    const previous = existingByName.get(username);
    const password = typeof item.password === 'string' ? item.password : '';
    if (password && passwordIsWeak(password)) throw Object.assign(new Error(`账号 ${username} 的密码至少 8 位且必须包含字母和数字`), { statusCode: 400 });
    const passwordHash = password ? hashPassword(password) : (previous && previous.passwordHash);
    if (!passwordHash) throw Object.assign(new Error(`账号 ${username} 缺少密码`), { statusCode: 400 });
    next.push({
      username,
      passwordHash,
      mustChangePassword: previous ? Boolean(previous.mustChangePassword) : Boolean(password),
      name: String(item.name || username).trim().slice(0, 80),
      role: item.role === 'admin' ? 'admin' : 'viewer',
      avatar: String(item.avatar || '👤').slice(0, 8),
      status: item.status === 'inactive' ? 'inactive' : 'active',
      lastLogin: Number.isFinite(item.lastLogin) ? item.lastLogin : (previous ? previous.lastLogin || null : null),
    });
  }
  if (!next.some(user => user.role === 'admin' && user.status === 'active')) {
    throw Object.assign(new Error('至少需要保留一个正常状态的管理员账号'), { statusCode: 400 });
  }
  await writeUsersWithStorage(next);
  await saveSession({ ...session, user: publicUser(next.find(user => user.username === session.user.username) || next[0]) });
  return sendJson(res, 200, { success: true, users: next.map(publicUser) });
}

async function handleProfileUpdate(req, res, session) {
  const body = await readJsonBody(req);
  const users = await readUsersWithStorage();
  const current = users.find(user => user.username === session.user.username);
  if (!current) return sendJson(res, 404, { error: '用户不存在' });
  if (typeof body.name === 'string' && body.name.trim()) current.name = body.name.trim().slice(0, 80);
  if (typeof body.avatar === 'string' && body.avatar.trim()) current.avatar = body.avatar.trim().slice(0, 8);
  await writeUsersWithStorage(users);
  const nextUser = publicUser(current);
  await saveSession({ ...session, user: nextUser });
  return sendJson(res, 200, { success: true, user: nextUser });
}

async function handleAccountUpdate(req, res, session) {
  const body = await readJsonBody(req);
  const oldPassword = String(body.oldPassword || '');
  const newPassword = String(body.newPassword || '');
  const requestedUsername = String(body.newUsername || '').trim();
  if (!oldPassword || (!newPassword && !requestedUsername)) return sendJson(res, 400, { error: '请输入旧密码以及新账号或新密码' });
  if (newPassword && passwordIsWeak(newPassword)) return sendJson(res, 400, { error: '新密码至少 8 位，且必须同时包含字母和数字' });
  const users = await readUsersWithStorage();
  const current = users.find(user => user.username === session.user.username);
  if (!current || !verifyPassword(oldPassword, current.passwordHash)) return sendJson(res, 401, { error: '旧密码错误' });
  const newUsername = requestedUsername || current.username;
  if (!validateUsername(newUsername)) return sendJson(res, 400, { error: '新账号只能包含中文、字母、数字、下划线、短横线或点，长度 2-32 位' });
  if (newUsername !== current.username && users.some(user => user.username === newUsername)) return sendJson(res, 409, { error: '该账号已被使用' });
  current.username = newUsername;
  if (newPassword) {
    current.passwordHash = hashPassword(newPassword);
    current.mustChangePassword = false;
  }
  await writeUsersWithStorage(users);
  const nextSessionUser = publicUser(current);
  await saveSession({ ...session, user: nextSessionUser });
  return sendJson(res, 200, { success: true, user: nextSessionUser });
}

async function handleChat(req, res, session) {
  const ip = clientIp(req);
  if (isRateLimited(chatAttempts, `${session.user.username}:${ip}`, 30, 10 * 60 * 1000)) {
    return sendJson(res, 429, { error: 'AI 请求过于频繁，请稍后再试' });
  }
  const apiKey = process.env.ZHIPU_API_KEY || '';
  if (!apiKey) {
    addAuditActivity(session.user.username, 'chat', 'AI 服务未配置', req, { result: 'failure' });
    await saveAppData().catch(() => {});
    return sendJson(res, 503, { error: 'AI 服务尚未配置，请联系管理员' });
  }
  const body = await readJsonBody(req);
  const userMessage = String(body.message || '').slice(0, 6000);
  const history = Array.isArray(body.history) ? body.history.slice(-20).map(item => ({ role: item.role, content: String(item.content || '').slice(0, 6000) })) : [];
  let knowledgeItems = [];
  let knowledgeStatus = '未配置 IMA 知识库检索';
  if (IMA_CLIENT_ID && IMA_API_KEY && IMA_KNOWLEDGE_BASE_ID) {
    try {
      knowledgeItems = await imaSearchKnowledgeMulti(userMessage);
      knowledgeStatus = knowledgeItems.length ? '已检索 IMA 知识库' : 'IMA 知识库未找到相关片段';
    } catch (error) {
      console.error('[IMA] 知识库检索失败:', error.message);
      knowledgeStatus = 'IMA 知识库暂时不可用';
    }
  }
  const knowledgeContext = knowledgeItems.length
    ? `\n\n【IMA 知识库检索结果】\n${knowledgeItems.map((item, index) => `${index + 1}. ${item.title}\n${item.content}`).join('\n\n')}\n【检索结果结束】`
    : '';
  const messages = [
    { role: 'system', content: `你是“瘦吧AI智能顾问”，专门为瘦吧科技的董事服务商提供咨询。请用简洁、专业、友好的中文回答；不确定的政策细节请明确说明。当前服务端${knowledgeStatus}。${knowledgeContext}\n\n回答规则：优先依据【IMA 知识库检索结果】回答；如果检索结果没有充分依据，明确说“IMA 知识库中没有找到充分依据”，再给出谨慎的通用建议；不得编造瘦吧政策、价格、收益承诺或医学结论；回答末尾简要列出实际使用的资料标题。` },
    ...history,
    { role: 'user', content: userMessage },
  ];
  const payload = JSON.stringify({ model: 'glm-4-flash', messages, stream: true, temperature: 0.7, max_tokens: 2048 });
  const proxyReq = https.request({
    hostname: 'open.bigmodel.cn', path: '/api/paas/v4/chat/completions', method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}`, 'Content-Length': Buffer.byteLength(payload) },
  }, proxyRes => {
    let firstChunk = true;
    let errorBody = '';
    proxyRes.on('data', chunk => {
      if (proxyRes.statusCode !== 200) errorBody += chunk;
      else {
        if (firstChunk) {
          res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no' });
          firstChunk = false;
        }
        res.write(chunk);
      }
    });
    proxyRes.on('end', () => {
      if (proxyRes.statusCode !== 200) {
        addAuditActivity(session.user.username, 'chat', 'AI 服务请求失败', req, { result: 'failure' });
        saveAppData().catch(() => {});
        sendJson(res, proxyRes.statusCode || 502, { error: 'AI 服务请求失败' });
      } else {
        incrementMetric('chatCount');
        addAuditActivity(session.user.username, 'chat', '完成 AI 对话', req);
        saveAppData().catch(() => {});
        res.end();
      }
    });
  });
  proxyReq.on('error', error => {
    if (!res.headersSent) sendJson(res, 502, { error: 'AI 服务暂时不可用' });
    else res.end();
  });
  proxyReq.write(payload);
  proxyReq.end();
}

async function route(req, res) {
  securityHeaders(req, res);
  const url = new URL(req.url, 'http://localhost');
  const pathname = url.pathname;

  if (!isSameOriginWrite(req) && pathname !== '/api/login') return sendJson(res, 403, { error: '跨站请求已拒绝' });
  if (req.method === 'OPTIONS') {
    res.writeHead(204, { 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type' });
    return res.end();
  }
  if (req.method === 'GET' && pathname === '/health') {
    return sendJson(res, 200, {
      status: 'ok',
      version: APP_VERSION,
      time: new Date().toISOString(),
      session: { persistent: Boolean(REDIS_URL && REDIS_TOKEN), required: REQUIRE_PERSISTENT_SESSION },
      storage: {
        local: true,
        jsonbin: Boolean(process.env.JSONBIN_API_KEY && process.env.JSONBIN_BIN_ID),
        appData: Boolean(APP_DATA_BIN_ID),
        editData: Boolean(EDIT_DATA_BIN_ID),
        requireCloud: process.env.REQUIRE_CLOUD_STORAGE === 'true',
        lastSync: appData.sync || null
      },
      ai: { configured: Boolean(process.env.ZHIPU_API_KEY) },
      ima: { configured: Boolean(IMA_CLIENT_ID && IMA_API_KEY && IMA_KNOWLEDGE_BASE_ID), knowledgeBaseConfigured: Boolean(IMA_KNOWLEDGE_BASE_ID) },
      metrics: appData.metrics || {}
    });
  }
  if (req.method === 'GET' && pathname === '/api/csrf') {
    const session = await requireSession(req, res);
    if (!session) return;
    return sendJson(res, 200, { token: session.csrfToken });
  }
  if (req.method === 'GET' && pathname === '/api/stats') {
    const session = await requireSession(req, res, 'admin');
    if (!session) return;
    const users = await readUsersWithStorage();
    const totalUsers = users.length;
    const activeUsers = users.filter(user => user.status !== 'inactive').length;
    const teamCounts = Object.fromEntries(Object.entries(appData.teams || {}).map(([username, list]) => [username, Array.isArray(list) ? list.length : 0]));
    const teamEntries = Object.values(teamCounts).reduce((sum, count) => sum + count, 0);
    return sendJson(res, 200, {
      users: { total: totalUsers, active: activeUsers },
      teams: { saved: teamEntries, byUser: teamCounts },
      metrics: appData.metrics || {},
      goalCompletionRate: Math.round((Object.keys(appData.teams || {}).filter(key => Array.isArray(appData.teams[key]) && appData.teams[key].length > 0).length / Math.max(totalUsers, 1)) * 100),
      lastSync: appData.sync || null
    });
  }
  if (req.method === 'GET' && pathname === '/api/backups') {
    const session = await requireSession(req, res, 'admin');
    if (!session) return;
    const files = await fs.promises.readdir(path.join(DIR, 'assets')).catch(() => []);
    const backups = await Promise.all(files.filter(name => name.startsWith('backup-') && name.endsWith('.json')).slice(-20).map(async name => {
      const stat = await fs.promises.stat(path.join(DIR, 'assets', name)).catch(() => null);
      return { name, createdAt: stat ? stat.mtime.toISOString() : null, size: stat ? stat.size : 0 };
    }));
    return sendJson(res, 200, { backups, retentionDays: BACKUP_RETENTION_DAYS });
  }
  if (req.method === 'POST' && pathname === '/api/backups') {
    const session = await requireSession(req, res, 'admin');
    if (!session) return;
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backupPath = path.join(DIR, 'assets', `backup-${stamp}.json`);
    const payload = JSON.stringify({ createdAt: new Date().toISOString(), appData, editData }, null, 2);
    await fs.promises.writeFile(backupPath, payload, 'utf8');
    addAuditActivity(session.user.username, 'backup', '创建数据备份', req, { target: path.basename(backupPath) });
    incrementMetric('backupCount');
    await saveAppData();
    await pruneBackups();
    return sendJson(res, 201, { success: true, file: path.basename(backupPath) });
  }
  if (req.method === 'GET' && pathname === '/ready') {
    const usersReady = appData && appData.teams && typeof appData.teams === 'object' && Array.isArray(appData.activities) && Array.isArray(appData.announcements);
    return sendJson(res, usersReady ? 200 : 503, { status: usersReady ? 'ready' : 'not_ready', version: APP_VERSION });
  }
  if (req.method === 'POST' && pathname === '/api/login') return handleLogin(req, res);
  if ((req.method === 'GET' || req.method === 'POST' || req.method === 'DELETE') && pathname === '/api/edit-data') {
    const session = await requireSession(req, res, 'admin');
    if (!session) return;
    return handleEditData(req, res, session);
  }
  if (req.method === 'GET' && pathname === '/api/session') {
    const session = await getSession(req);
    return session ? sendJson(res, 200, { user: session.user }) : sendJson(res, 401, { error: '未登录' });
  }
  if (req.method === 'POST' && pathname === '/api/logout') {
    const session = await getSession(req);
    if (session) {
      if (!requireCsrf(req, res, session)) return;
      addAuditActivity(session.user.username, 'logout', '退出登录', req, { target: session.user.username });
      await deleteSession(session.sid);
      await saveAppData();
    }
    clearSessionCookie(res, isSecureRequest(req));
    return sendJson(res, 200, { success: true });
  }
  if (req.method === 'GET' && pathname === '/api/users') {
    if (!(await requireSession(req, res, 'admin'))) return;
    const users = await readUsersWithStorage();
    return sendJson(res, 200, users.map(publicUser));
  }
  if (req.method === 'POST' && pathname === '/api/users') {
    const session = await requireSession(req, res, 'admin');
    if (!session) return;
    return handleUserUpdate(req, res, session);
  }
  if ((req.method === 'GET' || req.method === 'POST') && pathname === '/api/teams') {
    const session = await requireSession(req, res);
    if (!session) return;
    return req.method === 'GET' ? handleTeamList(req, res, session) : handleTeamSave(req, res, session);
  }
  if ((req.method === 'GET' || req.method === 'POST') && pathname === '/api/activities') {
    const session = await requireSession(req, res);
    if (!session) return;
    return req.method === 'GET' ? handleActivityList(req, res, session) : handleActivityCreate(req, res, session);
  }
  if (req.method === 'GET' || req.method === 'POST') {
    if (pathname === '/api/announcements') {
      const session = await requireSession(req, res);
      if (!session) return;
      return handleAnnouncement(req, res, session);
    }
  }
  if (req.method === 'POST' && pathname === '/api/profile') {
    const session = await requireSession(req, res);
    if (!session) return;
    const result = await handleProfileUpdate(req, res, session);
    addAuditActivity(session.user.username, 'profile', '更新个人资料', req, { target: session.user.username });
    incrementMetric('profileUpdateCount');
    await saveAppData();
    return result;
  }
  if (req.method === 'POST' && pathname === '/api/account') {
    const session = await requireSession(req, res);
    if (!session) return;
    return handleAccountUpdate(req, res, session);
  }
  if (req.method === 'POST' && pathname === '/api/chat') {
    const session = await requireSession(req, res);
    if (!session) return;
    return handleChat(req, res, session);
  }
  if (req.method === 'POST' && pathname === '/api/export-xlsx') {
    const session = await requireSession(req, res);
    if (!session) return;
    const body = await readJsonBody(req);
    if (typeof body.data !== 'string' || !body.filename) return sendJson(res, 400, { error: '缺少导出数据或文件名' });
    const id = crypto.randomBytes(16).toString('hex');
    exportStore.set(id, { data: Buffer.from(body.data, 'base64'), filename: String(body.filename).slice(0, 160), owner: session.user.username, time: Date.now() });
    addAuditActivity(session.user.username, 'export', '导出团队架构', req, { target: body.filename });
    incrementMetric('exportCount');
    await saveAppData();
    return sendJson(res, 200, { id });
  }
  if (req.method === 'GET' && pathname === '/api/export-xlsx') {
    const session = await requireSession(req, res);
    if (!session) return;
    const id = url.searchParams.get('id');
    const entry = exportStore.get(id);
    if (!entry || entry.owner !== session.user.username || Date.now() - entry.time > 300000) {
      if (entry && Date.now() - entry.time > 300000) exportStore.delete(id);
      return sendText(res, 404, '导出已过期或无权访问');
    }
    exportStore.delete(id);
    const filename = encodeURIComponent(entry.filename);
    res.writeHead(200, { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="${filename}"; filename*=UTF-8''${filename}`, 'Cache-Control': 'no-store' });
    return res.end(entry.data);
  }

  if (req.method !== 'GET' || pathname.startsWith('/api/')) return sendText(res, 404, 'Not Found');
  const blockedFiles = new Set(['/assets/users.json', '/assets/server.js', '/assets/app-data.json', '/assets/edit-data.json', '/package.json', '/package-lock.json', '/render.yaml', '/DEPLOYMENT.md', '/.gitignore', '/monitor-server.sh', '/start-server.sh', '/watch-server.sh', '/test-admin.js', '/test-full.js']);
  if (blockedFiles.has(pathname) || pathname === '/dist' || pathname.startsWith('/dist/')) return sendText(res, 404, 'Not Found');
  const protectedPages = new Set(['/index.html', '/admin.html', '/edit.html']);
  if (protectedPages.has(pathname) && !(await getSession(req))) {
    res.writeHead(302, { Location: '/login.html' });
    return res.end();
  }
  const relative = pathname === '/' ? '/login.html' : pathname;
  const filePath = path.resolve(DIR, `.${decodeURIComponent(relative)}`);
  if (filePath !== DIR && !filePath.startsWith(`${DIR}${path.sep}`)) return sendText(res, 403, 'Forbidden');
  try {
    const data = await fs.promises.readFile(filePath);
    res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream', 'Cache-Control': pathname.endsWith('.html') ? 'no-store' : 'public, max-age=3600' });
    return res.end(data);
  } catch (error) {
    return sendText(res, 404, 'Not Found');
  }
}

(async () => {
  try {
    await migratePlaintextUsers();
    await loadAppData();
    await loadEditData();
  } catch (error) {
    console.error('[Users] 初始化失败:', error.message);
    process.exit(1);
  }
  setInterval(() => {
    const now = Date.now();
    for (const [sid, session] of sessions) if (session.expiresAt <= now) sessions.delete(sid);
    for (const [id, entry] of exportStore) if (now - entry.time > 300000) exportStore.delete(id);
  }, 60 * 1000).unref();
  http.createServer((req, res) => {
    route(req, res).catch(error => {
      console.error('[Server] 请求失败:', error.message);
      if (!res.headersSent) sendJson(res, error.statusCode || 500, { error: error.statusCode ? error.message : '服务器内部错误' });
      else res.end();
    });
  }).listen(PORT, '0.0.0.0', () => {
    console.log(`✅ 安全加固后的服务器已启动：http://localhost:${PORT}`);
  });
})();
