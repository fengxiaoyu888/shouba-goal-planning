const http = require('http');
const BASE = process.env.TEST_BASE || 'http://127.0.0.1:5000';
let passed = 0;
let failed = 0;
let csrfToken = '';

function request(method, route, body, cookie, headers = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(route, BASE);
    const payload = body === undefined ? null : JSON.stringify(body);
    const req = http.request({ hostname: url.hostname, port: url.port || 80, path: url.pathname + url.search, method,
      headers: { ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}), ...(cookie ? { Cookie: cookie } : {}), ...(method !== 'GET' && route !== '/api/login' ? { Origin: BASE, ...(csrfToken ? { 'X-CSRF-Token': csrfToken } : {}) } : {}), ...headers }
    }, res => { let raw = ''; res.on('data', c => raw += c); res.on('end', () => { let data = raw; try { data = JSON.parse(raw); } catch (_) {} resolve({ status: res.statusCode, data, headers: res.headers }); }); });
    req.on('error', reject); if (payload) req.write(payload); req.end();
  });
}
function assert(condition, message) { if (!condition) throw new Error(message); }
async function check(name, fn) { try { await fn(); passed++; console.log(`PASS ${name}`); } catch (e) { failed++; console.log(`FAIL ${name}: ${e.message}`); } }

(async () => {
  const login = await request('POST', '/api/login', { username: 'admin', password: '123456' });
  const cookie = (login.headers['set-cookie'] || [])[0]?.split(';')[0];
  const csrf = await request('GET', '/api/csrf', undefined, cookie);
  csrfToken = csrf.data.token;
  await check('管理员登录成功', () => assert(login.status === 200 && cookie && csrf.status === 200 && csrfToken, `status=${login.status}`));
  await check('管理员访问用户列表', async () => { const r = await request('GET', '/api/users', undefined, cookie); assert(r.status === 200 && Array.isArray(r.data), `status=${r.status}`); });
  await check('用户列表不含密码字段', async () => { const r = await request('GET', '/api/users', undefined, cookie); assert(r.data.every(u => !u.password && !u.passwordHash), 'password leaked'); });
  await check('用户列表至少保留一个管理员', async () => { const r = await request('GET', '/api/users', undefined, cookie); assert(r.data.some(u => u.role === 'admin' && u.status === 'active'), 'no active admin'); });
  await check('管理员读取审计日志', async () => { const r = await request('GET', '/api/activities', undefined, cookie); assert(r.status === 200 && Array.isArray(r.data.activities), `status=${r.status}`); });
  await check('管理员发布公告', async () => { const r = await request('POST', '/api/announcements', { title: '后台测试公告', content: '测试内容' }, cookie); assert(r.status === 200 && r.data.success, `status=${r.status}`); });
  await check('退出后Cookie失效', async () => { const r = await request('POST', '/api/logout', undefined, cookie); assert(r.status === 200, `status=${r.status}`); const session = await request('GET', '/api/session', undefined, cookie); assert(session.status === 401, `session=${session.status}`); });
  console.log(`\n结果: ${passed} 通过, ${failed} 失败`);
  process.exitCode = failed ? 1 : 0;
})().catch(e => { console.error(e); process.exitCode = 1; });
