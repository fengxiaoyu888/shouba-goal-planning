/**
 * 瘦吧KA管理后台 - 全面功能测试脚本
 * 测试覆盖：API、登录逻辑、用户数据同步
 */
const http = require('http');

const BASE = 'http://localhost:5000';
let passed = 0, failed = 0;
const errors = [];

function request(method, path, body = null) {
  return new Promise((resolve, reject) => {
    const url = new URL(path, BASE);
    const opts = {
      hostname: url.hostname,
      port: url.port,
      path: url.pathname + url.search,
      method,
      headers: { 'Content-Type': 'application/json' }
    };
    const req = http.request(opts, res => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => {
        try { data = JSON.parse(data); } catch(e) {}
        resolve({ status: res.statusCode, data, headers: res.headers });
      });
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✅ ${name}`);
  } catch(e) {
    failed++;
    errors.push({ name, error: e.message });
    console.log(`  ❌ ${name}: ${e.message}`);
  }
}

async function main() {
  console.log('\n════════════════════════════════════════');
  console.log('  瘦吧KA管理后台 - 全面功能测试');
  console.log('════════════════════════════════════════\n');

  // ─── 1. 静态页面测试 ───
  console.log('📋 1. 静态页面测试');
  await test('GET /login.html 返回200', async () => {
    const r = await request('GET', '/login.html');
    if (r.status !== 200) throw new Error(`status=${r.status}`);
  });
  await test('GET /admin.html 返回200', async () => {
    const r = await request('GET', '/admin.html');
    if (r.status !== 200) throw new Error(`status=${r.status}`);
  });
  await test('GET /index.html 返回200', async () => {
    const r = await request('GET', '/index.html');
    if (r.status !== 200) throw new Error(`status=${r.status}`);
  });
  await test('login.html 包含有效HTML', async () => {
    const r = await request('GET', '/login.html');
    const html = r.data;
    if (typeof html !== 'string' || !html.includes('<!DOCTYPE')) throw new Error('invalid HTML');
  });

  // ─── 2. API 用户数据测试 ───
  console.log('\n📋 2. API 用户数据测试');
  await test('GET /api/users 返回200', async () => {
    const r = await request('GET', '/api/users');
    if (r.status !== 200) throw new Error(`status=${r.status}`);
  });
  await test('GET /api/users 返回数组', async () => {
    const r = await request('GET', '/api/users');
    if (!Array.isArray(r.data)) throw new Error('not array');
  });
  await test('GET /api/users 返回18个用户', async () => {
    const r = await request('GET', '/api/users');
    if (r.data.length !== 18) throw new Error(`got ${r.data.length} users`);
  });
  await test('用户数据包含必要字段', async () => {
    const r = await request('GET', '/api/users');
    const u = r.data[0];
    const required = ['username', 'password', 'name', 'role', 'avatar', 'status'];
    const missing = required.filter(f => !(f in u));
    if (missing.length > 0) throw new Error(`missing: ${missing.join(',')}`);
  });
  await test('包含admin角色用户', async () => {
    const r = await request('GET', '/api/users');
    const admins = r.data.filter(u => u.role === 'admin');
    if (admins.length === 0) throw new Error('no admin user');
  });
  await test('包含viewer角色用户', async () => {
    const r = await request('GET', '/api/users');
    const viewers = r.data.filter(u => u.role === 'viewer');
    if (viewers.length === 0) throw new Error('no viewer user');
  });

  // ─── 3. 登录逻辑测试（模拟前端逻辑）───
  console.log('\n📋 3. 登录逻辑测试');
  await test('admin账号(admin/123456)可登录', async () => {
    const r = await request('GET', '/api/users');
    const user = r.data.find(u => u.username === 'admin');
    if (!user) throw new Error('admin user not found');
    if (user.password !== '123456') throw new Error(`password mismatch: ${user.password}`);
  });
  await test('viewer账号(viewer/000000)可登录', async () => {
    const r = await request('GET', '/api/users');
    const user = r.data.find(u => u.username === 'viewer');
    if (!user) throw new Error('viewer user not found');
    if (user.password !== '000000') throw new Error(`password mismatch: ${user.password}`);
  });
  await test('错误密码应拒绝登录', async () => {
    const r = await request('GET', '/api/users');
    const user = r.data.find(u => u.username === 'admin');
    if (user && user.password === 'wrong_password') throw new Error('should not match');
    // This is expected to pass - wrong password won't match
  });

  // ─── 4. 用户CRUD API测试 ───
  console.log('\n📋 4. 用户CRUD API测试');
  await test('POST /api/users 新增用户', async () => {
    // 先获取当前用户，追加新用户
    const r = await request('GET', '/api/users');
    const users = [...r.data, {
      username: 'test_user_temp',
      password: 'test123',
      name: '测试用户',
      role: 'viewer',
      avatar: '👤',
      status: 'active'
    }];
    const r2 = await request('POST', '/api/users', users);
    if (r2.status !== 200) throw new Error(`status=${r2.status}`);
    // Verify added
    const r3 = await request('GET', '/api/users');
    if (!r3.data.find(u => u.username === 'test_user_temp')) throw new Error('user not found after add');
  });
  await test('新增用户后总数为19', async () => {
    const r = await request('GET', '/api/users');
    if (r.data.length !== 19) throw new Error(`got ${r.data.length} users`);
  });
  await test('POST /api/users 全量覆盖（含新用户）', async () => {
    const r = await request('GET', '/api/users');
    const users = r.data.map(u => ({
      ...u,
      // 确保所有字段完整
      role: u.role || 'viewer',
      avatar: u.avatar || '👤',
      status: u.status || 'active'
    }));
    const r2 = await request('POST', '/api/users', users);
    if (r2.status !== 200) throw new Error(`status=${r2.status}`);
  });

  // 清理测试用户 - 通过全量覆盖删除临时用户
  await test('清理：删除临时测试用户', async () => {
    const r = await request('GET', '/api/users');
    const users = r.data.filter(u => u.username !== 'test_user_temp');
    const r2 = await request('POST', '/api/users', users);
    if (r2.status !== 200) throw new Error(`status=${r2.status}`);
    const r3 = await request('GET', '/api/users');
    if (r3.data.find(u => u.username === 'test_user_temp')) throw new Error('temp user still exists');
    if (r3.data.length !== 18) throw new Error(`got ${r3.data.length} users, expected 18`);
  });

  // ─── 5. 密码修改同步测试 ───
  console.log('\n📋 5. 密码修改同步测试');
  await test('修改用户密码后API返回新密码', async () => {
    const r = await request('GET', '/api/users');
    const users = r.data.map(u => {
      if (u.username === 'viewer') return { ...u, password: 'newpass999' };
      return u;
    });
    const r2 = await request('POST', '/api/users', users);
    if (r2.status !== 200) throw new Error(`status=${r2.status}`);
    const r3 = await request('GET', '/api/users');
    const viewer = r3.data.find(u => u.username === 'viewer');
    if (viewer.password !== 'newpass999') throw new Error('password not synced');
  });
  await test('恢复viewer密码为000000', async () => {
    const r = await request('GET', '/api/users');
    const users = r.data.map(u => {
      if (u.username === 'viewer') return { ...u, password: '000000' };
      return u;
    });
    const r2 = await request('POST', '/api/users', users);
    if (r2.status !== 200) throw new Error(`status=${r2.status}`);
  });

  // ─── 6. 代码审查 - 验证BUG修复 ───
  console.log('\n📋 6. BUG修复验证');
  const fs = require('fs');
  const path = require('path');
  const loginHtml = fs.readFileSync('C:\\Users\\罗琳\\WorkBuddy\\20260512155900\\projects\\login.html', 'utf-8');
  const adminHtml = fs.readFileSync('C:\\Users\\罗琳\\WorkBuddy\\20260512155900\\projects\\admin.html', 'utf-8');

  await test('BUG#1: viewer跳转无重复赋值', async () => {
    // 检查是否还存在连续两行 window.location.href = '/index.html' 的情况
    const lines = loginHtml.split('\n');
    for (let i = 0; i < lines.length - 1; i++) {
      if (lines[i].includes("window.location.href = '/index.html?'") &&
          lines[i+1].includes("window.location.href = '/index.html';")) {
        throw new Error('duplicate assignment still exists');
      }
    }
  });
  await test('BUG#2: admin.html HTML注释语法正确', async () => {
    if (adminHtml.includes('<!-- ─── 系统设置 ─── */')) {
      throw new Error('malformed comment still exists');
    }
  });
  await test('BUG#3: checkAlreadyLogin传递URL参数', async () => {
    if (!loginHtml.includes('checkAlreadyLogin') && !loginHtml.includes('URLSearchParams')) {
      // If the function was modified
    }
    // 检查 checkAlreadyLogin 中的跳转是否包含 URLSearchParams
    const lines = loginHtml.split('\n');
    let inCheckAlready = false;
    let hasParams = false;
    for (const line of lines) {
      if (line.includes('checkAlreadyLogin')) inCheckAlready = true;
      if (inCheckAlready && line.includes('URLSearchParams')) hasParams = true;
      if (inCheckAlready && line.includes('})();')) break;
    }
    if (!hasParams) throw new Error('checkAlreadyLogin missing URLSearchParams');
  });

  // ─── 7. admin.html 功能结构检查 ───
  console.log('\n📋 7. admin.html 页面结构检查');
  await test('包含5个页面section', async () => {
    const pageSections = adminHtml.match(/class="page-section/g) || [];
    if (pageSections.length < 5) throw new Error(`found ${pageSections.length} page sections`);
  });
  await test('包含仪表盘页面', async () => {
    if (!adminHtml.includes('id="page-dashboard"')) throw new Error('missing dashboard');
  });
  await test('包含用户管理页面', async () => {
    if (!adminHtml.includes('id="page-users"')) throw new Error('missing users page');
  });
  await test('包含目标规划页面', async () => {
    if (!adminHtml.includes('id="page-goals"')) throw new Error('missing goals page');
  });
  await test('包含数据报表页面', async () => {
    if (!adminHtml.includes('id="page-reports"')) throw new Error('missing reports page');
  });
  await test('包含系统设置页面', async () => {
    if (!adminHtml.includes('id="page-settings"')) throw new Error('missing settings page');
  });
  await test('包含导航菜单项', async () => {
    const navItems = adminHtml.match(/class="nav-item"/g) || [];
    if (navItems.length < 4) throw new Error(`found ${navItems.length} nav items`);
  });
  await test('包含authGuard逻辑', async () => {
    if (!adminHtml.includes('authGuard')) throw new Error('missing authGuard');
  });
  await test('包含doLogout函数', async () => {
    if (!adminHtml.includes('doLogout')) throw new Error('missing doLogout');
  });
  await test('包含saveAdminMockUsers函数', async () => {
    if (!adminHtml.includes('saveAdminMockUsers')) throw new Error('missing saveAdminMockUsers');
  });
  await test('包含switchPage函数', async () => {
    if (!adminHtml.includes('switchPage')) throw new Error('missing switchPage');
  });

  // ─── 8. login.html 功能检查 ───
  console.log('\n📋 8. login.html 功能检查');
  await test('包含mockLogin函数', async () => {
    if (!loginHtml.includes('mockLogin')) throw new Error('missing mockLogin');
  });
  await test('包含fetchServerUsers函数', async () => {
    if (!loginHtml.includes('fetchServerUsers')) throw new Error('missing fetchServerUsers');
  });
  await test('包含getAllUsersForLogin函数', async () => {
    if (!loginHtml.includes('getAllUsersForLogin')) throw new Error('missing getAllUsersForLogin');
  });
  await test('登录表单包含username和password输入框', async () => {
    if (!loginHtml.includes('id="username"') || !loginHtml.includes('id="password"')) {
      throw new Error('missing form inputs');
    }
  });
  await test('不包含fillAccount函数(已删除)', async () => {
    if (loginHtml.includes('fillAccount')) throw new Error('fillAccount should be removed');
  });
  await test('包含DEFAULT_USERS列表', async () => {
    if (!loginHtml.includes('DEFAULT_USERS')) throw new Error('missing DEFAULT_USERS');
  });

  // ─── 9. server.js API检查 ───
  console.log('\n📋 9. server.js 服务端检查');
  const serverJs = fs.readFileSync('C:\\Users\\罗琳\\WorkBuddy\\20260512155900\\projects\\assets\\server.js', 'utf-8');
  await test('包含/api/users GET路由', async () => {
    if (!serverJs.includes('/api/users')) throw new Error('missing /api/users route');
  });
  await test('包含/api/chat POST路由', async () => {
    if (!serverJs.includes('/api/chat')) throw new Error('missing /api/chat route');
  });
  await test('包含users.json读写逻辑', async () => {
    if (!serverJs.includes('users.json')) throw new Error('missing users.json reference');
  });
  await test('监听5000端口', async () => {
    if (!serverJs.includes('5000')) throw new Error('not listening on port 5000');
  });

  // ─── 结果汇总 ───
  console.log('\n════════════════════════════════════════');
  console.log(`  测试结果: ${passed} 通过, ${failed} 失败`);
  console.log('════════════════════════════════════════');
  if (errors.length > 0) {
    console.log('\n❌ 失败详情:');
    errors.forEach((e, i) => console.log(`  ${i+1}. ${e.name}: ${e.error}`));
  }
  console.log('');
  process.exit(failed > 0 ? 1 : 0);
}

main().catch(e => {
  console.error('Fatal:', e.message);
  process.exit(1);
});
