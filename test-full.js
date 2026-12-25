const fs = require('fs');
const path = require('path');
const http = require('http');

const ROOT = __dirname;
const BASE = process.env.TEST_BASE || 'http://127.0.0.1:5000';
let passed = 0;
let failed = 0;
let csrfToken = '';

function request(method, route, body, cookie, headers = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(route, BASE);
    const payload = body === undefined ? null : JSON.stringify(body);
    const isWrite = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method);
    const req = http.request({
      hostname: url.hostname,
      port: url.port || 80,
      path: url.pathname + url.search,
      method,
      headers: {
        ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
        ...(cookie ? { Cookie: cookie } : {}),
        ...(isWrite && route !== '/api/login' ? { Origin: BASE, ...(csrfToken ? { 'X-CSRF-Token': csrfToken } : {}) } : {}),
        ...headers
      }
    }, res => {
      let raw = '';
      res.on('data', chunk => raw += chunk);
      res.on('end', () => {
        let data = raw;
        try { data = JSON.parse(raw); } catch (_) {}
        resolve({ status: res.statusCode, data, headers: res.headers });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function check(name, fn) {
  try { await fn(); passed++; console.log(`PASS ${name}`); }
  catch (error) { failed++; console.log(`FAIL ${name}: ${error.message}`); }
}

function assert(condition, message) { if (!condition) throw new Error(message); }
function read(name) { return fs.readFileSync(path.join(ROOT, name), 'utf8'); }

async function main() {
  console.log(`Testing ${BASE}`);
  await check('健康检查', async () => {
    const r = await request('GET', '/health');
    assert(r.status === 200 && r.data.status === 'ok', `status=${r.status}`);
    assert(r.data.version, 'missing version');
  });
  await check('就绪检查', async () => {
    const r = await request('GET', '/ready');
    assert(r.status === 200 && r.data.status === 'ready', `status=${r.status}`);
  });
  await check('未登录不能访问用户接口', async () => {
    const r = await request('GET', '/api/users');
    assert(r.status === 401, `status=${r.status}`);
  });
  await check('未登录不能访问团队接口', async () => {
    const r = await request('GET', '/api/teams');
    assert(r.status === 401, `status=${r.status}`);
  });
  await check('敏感文件不可公开访问', async () => {
    for (const route of ['/assets/users.json', '/assets/server.js', '/assets/app-data.json', '/package.json', '/render.yaml']) {
      const r = await request('GET', route);
      assert(r.status === 404, `${route} status=${r.status}`);
    }
  });
  await check('登录成功并设置安全Cookie', async () => {
    const r = await request('POST', '/api/login', { username: 'admin', password: '123456' });
    assert(r.status === 200, `status=${r.status}`);
    const cookie = (r.headers['set-cookie'] || []).find(v => v.startsWith('sb_session='));
    assert(cookie && cookie.includes('HttpOnly') && cookie.includes('SameSite=Lax'), 'cookie flags missing');
  });

  const login = await request('POST', '/api/login', { username: 'admin', password: '123456' });
  const cookie = (login.headers['set-cookie'] || [])[0]?.split(';')[0];
  await check('获取 CSRF Token', async () => {
    const r = await request('GET', '/api/csrf', undefined, cookie);
    assert(r.status === 200 && r.data.token, `status=${r.status}`);
    csrfToken = r.data.token;
  });
  await check('缺少 CSRF Token 的写请求被拒绝', async () => {
    const r = await request('POST', '/api/teams', { team: { level1Directors: [], level2Directors: [] } }, cookie, { 'X-CSRF-Token': '' });
    assert(r.status === 403, `status=${r.status}`);
  });
  await check('管理员可访问用户接口且不返回密码', async () => {
    const r = await request('GET', '/api/users', undefined, cookie);
    assert(r.status === 200 && Array.isArray(r.data), `status=${r.status}`);
    assert(r.data.every(user => !('password' in user) && !('passwordHash' in user)), 'password leaked');
  });
  await check('团队数据可服务端保存并读取', async () => {
    const team = { level1Directors: [{ id: 't1', name: '测试董事' }], level2Directors: [], selectedL1Id: null, teamLabel: '安全测试团队' };
    const saved = await request('POST', '/api/teams', { team }, cookie);
    assert(saved.status === 200 && saved.data.success, `save status=${saved.status}`);
    const listed = await request('GET', '/api/teams', undefined, cookie);
    assert(listed.status === 200 && listed.data.teams.some(item => item.teamLabel === '安全测试团队'), 'team missing');
  });
  await check('公告可服务端持久化', async () => {
    const created = await request('POST', '/api/announcements', { title: '测试公告', content: '公告内容' }, cookie);
    assert(created.status === 200 && created.data.success, `status=${created.status}`);
    const listed = await request('GET', '/api/announcements', undefined, cookie);
    assert(listed.status === 200 && listed.data.announcements.some(item => item.title === '测试公告'), 'announcement missing');
  });
  await check('跨站写请求被拒绝', async () => {
    const r = await request('POST', '/api/activities', { action: 'chat', detail: 'x' }, cookie, { Origin: 'https://evil.example' });
    assert(r.status === 403, `status=${r.status}`);
  });
  await check('服务端统计接口可用', async () => {
    const r = await request('GET', '/api/stats', undefined, cookie);
    assert(r.status === 200 && r.data.users && r.data.metrics, `status=${r.status}`);
  });
  await check('页面不再使用旧认证实现', async () => {
    for (const name of ['login.html', 'index.html', 'admin.html', 'edit.html']) {
      const html = read(name);
      assert(!html.includes('mock_token_') && !html.includes("localStorage.getItem('auth_token'") && !html.includes("localStorage.getItem('auth_user'"), `${name} contains legacy auth`);
    }
  });

  console.log(`\n结果: ${passed} 通过, ${failed} 失败`);
  process.exitCode = failed ? 1 : 0;
}

main().catch(error => { console.error(error); process.exitCode = 1; });
