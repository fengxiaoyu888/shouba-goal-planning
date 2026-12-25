const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = Number(process.env.PORT || 5000);
const DIR = path.resolve(__dirname, '..');
const USERS_FILE = path.join(DIR, 'assets', 'users.json');
const SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const sessions = new Map();
const loginAttempts = new Map();
const exportStore = new Map();
const chatAttempts = new Map();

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

function createSession(user) {
  const sid = crypto.randomBytes(32).toString('base64url');
  sessions.set(sid, { user: publicUser(user), expiresAt: Date.now() + SESSION_TTL_MS });
  return sid;
}

function getSession(req) {
  const sid = parseCookies(req).sb_session;
  if (!sid) return null;
  const session = sessions.get(sid);
  if (!session) return null;
  if (session.expiresAt <= Date.now()) {
    sessions.delete(sid);
    return null;
  }
  session.expiresAt = Date.now() + SESSION_TTL_MS;
  return { sid, ...session };
}

function requireSession(req, res, role) {
  const session = getSession(req);
  if (!session) {
    sendJson(res, 401, { error: '未登录或登录已过期' });
    return null;
  }
  if (role && session.user.role !== role) {
    sendJson(res, 403, { error: '没有权限执行此操作' });
    return null;
  }
  return session;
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

function securityHeaders(req, res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; font-src 'self' data:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'");
  if (isSecureRequest(req)) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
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

async function readUsersWithStorage() {
  const apiKey = process.env.JSONBIN_API_KEY || '';
  const binId = process.env.JSONBIN_BIN_ID || '';
  if (apiKey && binId) {
    try {
      const response = await jsonbinRequest('GET', `/v3/b/${binId}/latest`);
      if (response.ok && response.data && Array.isArray(response.data.record)) return response.data.record;
    } catch (error) {
      console.error('[Users] jsonbin.io 读取失败:', error.message);
    }
  }
  return readUsers();
}

async function writeUsersWithStorage(users) {
  const apiKey = process.env.JSONBIN_API_KEY || '';
  const binId = process.env.JSONBIN_BIN_ID || '';
  if (apiKey && binId) {
    try {
      const response = await jsonbinRequest('PUT', `/v3/b/${binId}`, users);
      if (response.ok) return;
      console.error('[Users] jsonbin.io 写入失败, status:', response.status);
    } catch (error) {
      console.error('[Users] jsonbin.io 写入异常:', error.message);
    }
  }
  await writeUsers(users);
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
  const users = await readUsersWithStorage();
  const user = users.find(item => item.username === username);
  if (!user || user.status === 'inactive' || !verifyPassword(password, user.passwordHash)) {
    return sendJson(res, 401, { error: '账号或密码错误' });
  }
  loginAttempts.delete(ip);
  user.lastLogin = Date.now();
  await writeUsersWithStorage(users);
  const sid = createSession(user);
  setSessionCookie(res, sid, isSecureRequest(req));
  return sendJson(res, 200, { user: publicUser(user) });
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
    const passwordHash = password ? hashPassword(password) : (previous && previous.passwordHash);
    if (!passwordHash) throw Object.assign(new Error(`账号 ${username} 缺少密码`), { statusCode: 400 });
    next.push({
      username,
      passwordHash,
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
  sessions.set(session.sid, { ...session, user: publicUser(next.find(user => user.username === session.user.username) || next[0]) });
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
  sessions.set(session.sid, { ...session, user: nextUser });
  return sendJson(res, 200, { success: true, user: nextUser });
}

async function handleAccountUpdate(req, res, session) {
  const body = await readJsonBody(req);
  const oldPassword = String(body.oldPassword || '');
  const newPassword = String(body.newPassword || '');
  const requestedUsername = String(body.newUsername || '').trim();
  if (!oldPassword || (!newPassword && !requestedUsername)) return sendJson(res, 400, { error: '请输入旧密码以及新账号或新密码' });
  if (newPassword && newPassword.length < 8) return sendJson(res, 400, { error: '新密码至少需要 8 位' });
  const users = await readUsersWithStorage();
  const current = users.find(user => user.username === session.user.username);
  if (!current || !verifyPassword(oldPassword, current.passwordHash)) return sendJson(res, 401, { error: '旧密码错误' });
  const newUsername = requestedUsername || current.username;
  if (!validateUsername(newUsername)) return sendJson(res, 400, { error: '新账号只能包含中文、字母、数字、下划线、短横线或点，长度 2-32 位' });
  if (newUsername !== current.username && users.some(user => user.username === newUsername)) return sendJson(res, 409, { error: '该账号已被使用' });
  current.username = newUsername;
  if (newPassword) current.passwordHash = hashPassword(newPassword);
  await writeUsersWithStorage(users);
  const nextSessionUser = publicUser(current);
  sessions.set(session.sid, { ...session, user: nextSessionUser });
  return sendJson(res, 200, { success: true, user: nextSessionUser });
}

async function handleChat(req, res, session) {
  const ip = clientIp(req);
  if (isRateLimited(chatAttempts, `${session.user.username}:${ip}`, 30, 10 * 60 * 1000)) {
    return sendJson(res, 429, { error: 'AI 请求过于频繁，请稍后再试' });
  }
  const apiKey = process.env.ZHIPU_API_KEY || '';
  if (!apiKey) return sendJson(res, 503, { error: 'AI 服务尚未配置，请联系管理员' });
  const body = await readJsonBody(req);
  const userMessage = String(body.message || '').slice(0, 6000);
  const history = Array.isArray(body.history) ? body.history.slice(-20).map(item => ({ role: item.role, content: String(item.content || '').slice(0, 6000) })) : [];
  const messages = [
    { role: 'system', content: '你是“瘦吧AI智能顾问”，专门为瘦吧科技的董事服务商提供咨询。请用简洁、专业、友好的中文回答；不确定的政策细节请明确说明。' },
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
      if (proxyRes.statusCode !== 200) sendJson(res, proxyRes.statusCode || 502, { error: 'AI 服务请求失败' });
      else res.end();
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

  if (req.method === 'OPTIONS') {
    res.writeHead(204, { 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type' });
    return res.end();
  }
  if (req.method === 'POST' && pathname === '/api/login') return handleLogin(req, res);
  if (req.method === 'GET' && pathname === '/api/session') {
    const session = getSession(req);
    return session ? sendJson(res, 200, { user: session.user }) : sendJson(res, 401, { error: '未登录' });
  }
  if (req.method === 'POST' && pathname === '/api/logout') {
    const session = getSession(req);
    if (session) sessions.delete(session.sid);
    clearSessionCookie(res, isSecureRequest(req));
    return sendJson(res, 200, { success: true });
  }
  if (req.method === 'GET' && pathname === '/api/users') {
    if (!requireSession(req, res, 'admin')) return;
    const users = await readUsersWithStorage();
    return sendJson(res, 200, users.map(publicUser));
  }
  if (req.method === 'POST' && pathname === '/api/users') {
    const session = requireSession(req, res, 'admin');
    if (!session) return;
    return handleUserUpdate(req, res, session);
  }
  if (req.method === 'POST' && pathname === '/api/profile') {
    const session = requireSession(req, res);
    if (!session) return;
    return handleProfileUpdate(req, res, session);
  }
  if (req.method === 'POST' && pathname === '/api/account') {
    const session = requireSession(req, res);
    if (!session) return;
    return handleAccountUpdate(req, res, session);
  }
  if (req.method === 'POST' && pathname === '/api/chat') {
    const session = requireSession(req, res);
    if (!session) return;
    return handleChat(req, res, session);
  }
  if (req.method === 'POST' && pathname === '/api/export-xlsx') {
    const session = requireSession(req, res);
    if (!session) return;
    const body = await readJsonBody(req);
    if (typeof body.data !== 'string' || !body.filename) return sendJson(res, 400, { error: '缺少导出数据或文件名' });
    const id = crypto.randomBytes(16).toString('hex');
    exportStore.set(id, { data: Buffer.from(body.data, 'base64'), filename: String(body.filename).slice(0, 160), owner: session.user.username, time: Date.now() });
    return sendJson(res, 200, { id });
  }
  if (req.method === 'GET' && pathname === '/api/export-xlsx') {
    const session = requireSession(req, res);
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
  const blockedFiles = new Set(['/assets/users.json', '/assets/server.js', '/package.json', '/package-lock.json', '/render.yaml', '/DEPLOYMENT.md', '/.gitignore', '/monitor-server.sh', '/start-server.sh', '/watch-server.sh', '/test-admin.js', '/test-full.js']);
  if (blockedFiles.has(pathname) || pathname === '/dist' || pathname.startsWith('/dist/')) return sendText(res, 404, 'Not Found');
  const protectedPages = new Set(['/index.html', '/admin.html', '/edit.html']);
  if (protectedPages.has(pathname) && !getSession(req)) {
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
