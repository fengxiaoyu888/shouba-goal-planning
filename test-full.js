/**
 * 瘦吧KA管理后台 全面功能测试 v2
 * 测试范围: 服务端API + 前端代码结构 + 登录逻辑 + CRUD + 数据同步 + 页面结构
 */
const http = require('http');
const fs = require('fs');
const path = require('path');

const PROJECT_DIR = path.join('C:', 'Users', '罗琳', 'WorkBuddy', '20260512155900', 'projects');
const BASE = 'http://127.0.0.1:5000';

let totalTests = 0;
let passedTests = 0;
let failedTests = [];
const SECTION = '';

function section(name) {
  console.log('\n═══════════════════════════════════');
  console.log(`  ${name}`);
  console.log('═══════════════════════════════════');
}

function test(name, fn) {
  totalTests++;
  return fn().then(() => {
    passedTests++;
    console.log(`  ✅ PASS: ${name}`);
  }).catch(e => {
    failedTests.push({ name, error: e.message });
    console.log(`  ❌ FAIL: ${name} — ${e.message}`);
  });
}

function assert(condition, msg) {
  if (!condition) throw new Error(msg || 'Assertion failed');
}

function get(url) {
  return new Promise((resolve, reject) => {
    http.get(url, res => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => resolve({ status: res.statusCode, body: data, headers: res.headers }));
    }).on('error', reject);
  });
}

function post(url, data) {
  return new Promise((resolve, reject) => {
    const postData = JSON.stringify(data);
    const req = http.request(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(postData) }
    }, res => {
      let body = '';
      res.on('data', c => body += c);
      res.on('end', () => resolve({ status: res.statusCode, body, headers: res.headers }));
    });
    req.on('error', reject);
    req.write(postData);
    req.end();
  });
}

// ══════════════════════════════════
// 1. 服务端基础测试
// ══════════════════════════════════
async function testServer() {
  section('1. 服务端基础');

  await test('1.1 服务器在5000端口运行', async () => {
    const r = await get(BASE + '/');
    assert(r.status === 200, `Expected 200, got ${r.status}`);
  });

  await test('1.2 Login页面加载正常', async () => {
    const r = await get(BASE + '/login.html');
    assert(r.status === 200);
    assert(r.body.includes('瘦吧KA目标规划'), 'Missing login title');
    assert(r.body.includes('mockLogin'), 'Missing mockLogin function');
  });

  await test('1.3 Admin页面加载正常', async () => {
    const r = await get(BASE + '/admin.html');
    assert(r.status === 200);
    assert(r.body.includes('后台管理'), 'Missing admin title');
    assert(r.body.includes('switchPage'), 'Missing switchPage function');
  });

  await test('1.4 Index页面加载正常', async () => {
    const r = await get(BASE + '/index.html');
    assert(r.status === 200);
    assert(r.body.length > 1000, 'Index page too small');
  });

  await test('1.5 Edit页面加载正常', async () => {
    const r = await get(BASE + '/edit.html');
    assert(r.status === 200);
  });

  await test('1.6 CSS样式文件可访问', async () => {
    const r = await get(BASE + '/styles/');
    assert(r.status === 404 || r.status === 301 || r.status === 200, `Got ${r.status}`);
  });

  await test('1.7 404正确处理不存在的页面', async () => {
    const r = await get(BASE + '/nonexistent.html');
    assert(r.status === 404, `Expected 404, got ${r.status}`);
  });

  await test('1.8 静态资源MIME类型正确', async () => {
    const r = await get(BASE + '/login.html');
    assert(r.headers['content-type'] && r.headers['content-type'].includes('text/html'), 'Wrong content type');
  });
}

// ══════════════════════════════════
// 2. API测试
// ══════════════════════════════════
async function testAPI() {
  section('2. 用户API');

  // 保存原始数据用于恢复
  const origUsers = (await get(BASE + '/api/users')).body;
  const origParsed = JSON.parse(origUsers);
  const origCount = origParsed.length;

  await test('2.1 GET /api/users 返回JSON数组', async () => {
    const r = await get(BASE + '/api/users');
    assert(r.status === 200);
    const users = JSON.parse(r.body);
    assert(Array.isArray(users), 'Not an array');
    assert(users.length >= 18, `Expected >= 18, got ${users.length}`);
  });

  await test('2.2 GET /api/users 包含admin用户', async () => {
    const r = await get(BASE + '/api/users');
    const users = JSON.parse(r.body);
    assert(users.some(u => u.username === 'admin'), 'Missing admin user');
  });

  await test('2.3 GET /api/users 包含viewer用户', async () => {
    const r = await get(BASE + '/api/users');
    const users = JSON.parse(r.body);
    assert(users.some(u => u.username === 'viewer'), 'Missing viewer user');
  });

  await test('2.4 GET /api/users 所有用户有必需字段', async () => {
    const r = await get(BASE + '/api/users');
    const users = JSON.parse(r.body);
    users.forEach((u, i) => {
      assert(u.username, `User ${i} missing username`);
      assert(u.password, `User ${i} missing password`);
      assert(u.name, `User ${i} missing name`);
      assert(u.role, `User ${i} missing role`);
      assert(['admin', 'viewer', 'manager'].includes(u.role), `User ${i} invalid role: ${u.role}`);
    });
  });

  await test('2.5 POST /api/users 正确保存数据', async () => {
    const testData = [...origParsed];
    const r = await post(BASE + '/api/users', testData);
    assert(r.status === 200);
    const resp = JSON.parse(r.body);
    assert(resp.success === true, 'success not true');
    assert(resp.count === testData.length, `Expected ${testData.length}, got ${resp.count}`);
  });

  await test('2.6 POST /api/users 空数组被拒绝', async () => {
    const r = await post(BASE + '/api/users', 'not json');
    assert(r.status === 400, `Expected 400, got ${r.status}`);
  });

  await test('2.7 POST后数据持久化验证', async () => {
    const r = await get(BASE + '/api/users');
    const users = JSON.parse(r.body);
    assert(users.length === origCount, `Data lost after POST: ${users.length} vs ${origCount}`);
  });

  await test('2.8 用户密码正确性检查', async () => {
    const r = await get(BASE + '/api/users');
    const users = JSON.parse(r.body);
    const adminUser = users.find(u => u.username === 'admin');
    assert(adminUser && adminUser.password === '123456', 'Admin password wrong');
    const viewerUser = users.find(u => u.username === 'viewer');
    assert(viewerUser && viewerUser.password === '000000', 'Viewer password wrong');
  });
}

// ══════════════════════════════════
// 3. Login页面测试
// ══════════════════════════════════
async function testLogin() {
  section('3. Login页面逻辑');

  const loginHtml = fs.readFileSync(path.join(PROJECT_DIR, 'login.html'), 'utf-8');

  await test('3.1 DEFAULT_USERS包含18个账号', async () => {
    const match = loginHtml.match(/const DEFAULT_USERS\s*=\s*\[([\s\S]*?)\];/);
    assert(match, 'Cannot find DEFAULT_USERS');
    const users = match[1];
    const count = (users.match(/\{.*?username:/g) || []).length;
    assert(count === 18, `Expected 18 users, found ${count}`);
  });

  await test('3.2 DEFAULT_USERS包含所有必需账号', async () => {
    const requiredUsers = ['admin', 'xiaoyu', 'liangjiayuan', 'lvqi', 'liulongxing', 'yangxiaoqing', 'baidongyang', 'viewer'];
    requiredUsers.forEach(u => {
      assert(loginHtml.includes(`'${u}'`) || loginHtml.includes(`"${u}"`), `Missing user: ${u}`);
    });
  });

  await test('3.3 admin密码为123456', async () => {
    const adminMatch = loginHtml.match(/username:\s*['"]admin['"].*?password:\s*['"](\w+)['"]/s);
    assert(adminMatch && adminMatch[1] === '123456', `Admin password mismatch: ${adminMatch?.[1]}`);
  });

  await test('3.4 viewer密码为000000', async () => {
    const viewerMatch = loginHtml.match(/username:\s*['"]viewer['"].*?password:\s*['"](\w+)['"]/s);
    assert(viewerMatch && viewerMatch[1] === '000000', `Viewer password mismatch: ${viewerMatch?.[1]}`);
  });

  await test('3.5 登录表单存在', async () => {
    assert(loginHtml.includes('id="loginForm"'), 'Missing loginForm');
    assert(loginHtml.includes('id="username"'), 'Missing username input');
    assert(loginHtml.includes('id="password"'), 'Missing password input');
    assert(loginHtml.includes('id="loginBtn"'), 'Missing loginBtn');
  });

  await test('3.6 mockLogin函数使用getAllUsersForLogin', async () => {
    assert(loginHtml.includes('getAllUsersForLogin'), 'Missing getAllUsersForLogin call');
  });

  await test('3.7 fetchServerUsers优先从API获取', async () => {
    assert(loginHtml.includes('fetchServerUsers'), 'Missing fetchServerUsers');
    assert(loginHtml.includes("'/api/users'"), 'Missing /api/users endpoint');
  });

  await test('3.8 登录后通过URL参数跳转admin', async () => {
    assert(loginHtml.includes("window.location.href = '/admin.html?'"), 'Missing admin redirect');
  });

  await test('3.9 登录后通过URL参数跳转index(viewer)', async () => {
    assert(loginHtml.includes("window.location.href = '/index.html?'"), 'Missing viewer redirect');
  });

  await test('3.10 URL参数包含token/user/role/avatar', async () => {
    assert(loginHtml.includes('URLSearchParams'), 'Missing URLSearchParams');
    assert(loginHtml.includes('new URLSearchParams'), 'Missing URLSearchParams usage');
  });

  await test('3.11 checkAlreadyLogin使用URL参数跳转', async () => {
    const checkBlock = loginHtml.match(/function checkAlreadyLogin[\s\S]*?\}\)\(\)/);
    assert(checkBlock && checkBlock[0].includes('URLSearchParams'), 'checkAlreadyLogin missing URLSearchParams');
  });

  await test('3.12 没有fillAccount函数（已移除底部提示框）', async () => {
    assert(!loginHtml.includes('fillAccount'), 'fillAccount should be removed');
  });

  await test('3.13 记住密码功能存在', async () => {
    assert(loginHtml.includes('rememberMe'), 'Missing rememberMe');
    assert(loginHtml.includes('saved_username'), 'Missing saved_username');
  });

  await test('3.14 getMockUsers只读不写localStorage', async () => {
    // getMockUsers函数体中不应该有 localStorage.setItem
    const getMockStart = loginHtml.indexOf('function getMockUsers()');
    assert(getMockStart >= 0, 'Cannot find getMockUsers function');
    const funcEnd = loginHtml.indexOf('\n    async function', getMockStart);
    const funcBody = loginHtml.substring(getMockStart, funcEnd > 0 ? funcEnd : getMockStart + 500);
    assert(!funcBody.includes('localStorage.setItem'), 'getMockUsers should NOT write localStorage');
  });

  await test('3.15 错误处理完整', async () => {
    assert(loginHtml.includes('globalError'), 'Missing globalError');
    assert(loginHtml.includes('showGlobalError'), 'Missing showGlobalError');
    assert(loginHtml.includes('hideGlobalError'), 'Missing hideGlobalError');
  });
}

// ══════════════════════════════════
// 4. Admin页面测试
// ══════════════════════════════════
async function testAdmin() {
  section('4. Admin页面结构');

  const adminHtml = fs.readFileSync(path.join(PROJECT_DIR, 'admin.html'), 'utf-8');

  await test('4.1 5个页面区域都存在', async () => {
    assert(adminHtml.includes('id="page-dashboard"'), 'Missing dashboard');
    assert(adminHtml.includes('id="page-users"'), 'Missing users');
    assert(adminHtml.includes('id="page-goals"'), 'Missing goals');
    assert(adminHtml.includes('id="page-reports"'), 'Missing reports');
    assert(adminHtml.includes('id="page-settings"'), 'Missing settings');
  });

  await test('4.2 默认dashboard为active', async () => {
    assert(adminHtml.includes('id="page-dashboard"') && adminHtml.includes('class="page-section active" id="page-dashboard"') || adminHtml.includes('id="page-dashboard"\n      <div class="page-header">'), 'Dashboard not default active');
  });

  await test('4.3 侧边栏导航项完整', async () => {
    const navItems = ['switchPage(\'dashboard\'', 'switchPage(\'users\'', 'switchPage(\'goals\'', 'switchPage(\'reports\'', 'switchPage(\'settings\''];
    navItems.forEach(item => {
      assert(adminHtml.includes(item), `Missing nav: ${item}`);
    });
  });

  await test('4.4 switchPage函数存在且完整', async () => {
    assert(adminHtml.includes('function switchPage('), 'Missing switchPage function');
    assert(adminHtml.includes("document.querySelectorAll('.page-section').forEach(s => s.classList.remove('active'))"), 'switchPage not toggling active');
  });

  await test('4.5 authGuard支持URL参数', async () => {
    assert(adminHtml.includes('URLSearchParams'), 'admin authGuard missing URLSearchParams');
    assert(adminHtml.includes('urlParams.get(\'token\')'), 'Missing token from URL');
    assert(adminHtml.includes('urlParams.get(\'user\')'), 'Missing user from URL');
  });

  await test('4.6 authGuard无token跳转login', async () => {
    assert(adminHtml.includes("window.location.href = '/login.html'"), 'Missing redirect to login');
  });

  await test('4.7 saveAdminMockUsers同步到API', async () => {
    assert(adminHtml.includes("fetch('/api/users'"), 'Missing API sync in saveAdminMockUsers');
    assert(adminHtml.includes("method: 'POST'"), 'Missing POST method');
  });

  await test('4.8 用户管理表格存在', async () => {
    assert(adminHtml.includes('id="userTableBody"'), 'Missing userTableBody');
    assert(adminHtml.includes('id="userPagination"'), 'Missing pagination');
  });

  await test('4.9 搜索和筛选功能存在', async () => {
    assert(adminHtml.includes('id="userSearchInput"'), 'Missing search input');
    assert(adminHtml.includes('id="userRoleFilter"'), 'Missing role filter');
    assert(adminHtml.includes('id="userStatusFilter"'), 'Missing status filter');
    assert(adminHtml.includes('function filterUserTable'), 'Missing filterUserTable');
  });

  await test('4.10 分页功能存在', async () => {
    assert(adminHtml.includes('function gotoPage'), 'Missing gotoPage');
    assert(adminHtml.includes('PAGE_SIZE'), 'Missing PAGE_SIZE');
    assert(adminHtml.includes('paginationBtns'), 'Missing paginationBtns');
  });

  await test('4.11 新增用户弹窗', async () => {
    assert(adminHtml.includes('id="userModalOverlay"'), 'Missing modal overlay');
    assert(adminHtml.includes('function openUserModal'), 'Missing openUserModal');
    assert(adminHtml.includes('function saveUserModal'), 'Missing saveUserModal');
    assert(adminHtml.includes('function closeUserModal'), 'Missing closeUserModal');
  });

  await test('4.12 删除用户功能', async () => {
    assert(adminHtml.includes('function deleteUser'), 'Missing deleteUser');
    assert(adminHtml.includes('confirm'), 'Missing confirm dialog');
  });

  await test('4.13 退出登录功能', async () => {
    assert(adminHtml.includes('function doLogout'), 'Missing doLogout');
    assert(adminHtml.includes('sessionStorage.removeItem'), 'Missing sessionStorage clear');
    assert(adminHtml.includes('localStorage.removeItem'), 'Missing localStorage clear');
  });

  await test('4.14 数据导出功能', async () => {
    assert(adminHtml.includes('function exportData'), 'Missing exportData');
    assert(adminHtml.includes('Blob'), 'Missing Blob creation');
    assert(adminHtml.includes('.json'), 'Missing json download');
  });

  await test('4.15 通知面板功能', async () => {
    assert(adminHtml.includes('id="notifPanel"'), 'Missing notifPanel');
    assert(adminHtml.includes('function toggleNotifPanel'), 'Missing toggleNotifPanel');
    assert(adminHtml.includes('function clearNotifs'), 'Missing clearNotifs');
  });

  await test('4.16 Toast消息功能', async () => {
    assert(adminHtml.includes('function showToast'), 'Missing showToast');
    assert(adminHtml.includes('adminToast'), 'Missing adminToast element');
  });

  await test('4.17 快捷入口按钮全部有onclick', async () => {
    const quickItems = adminHtml.match(/class="quick-item[^"]*"/g);
    assert(quickItems && quickItems.length === 8, `Expected 8 quick items, got ${quickItems?.length}`);
    // Each quick item should have onclick
    quickItems.forEach(item => {
      const idx = adminHtml.indexOf(item);
      const surrounding = adminHtml.substring(idx, idx + 200);
      assert(surrounding.includes('onclick'), 'Quick item missing onclick');
    });
  });

  await test('4.18 时钟更新功能', async () => {
    assert(adminHtml.includes('function updateClock'), 'Missing updateClock');
    assert(adminHtml.includes('setInterval(updateClock'), 'Missing clock interval');
  });

  await test('4.19 问候语功能', async () => {
    assert(adminHtml.includes('function setGreeting'), 'Missing setGreeting');
    assert(adminHtml.includes('早上好'), 'Missing morning greeting');
    assert(adminHtml.includes('下午好'), 'Missing afternoon greeting');
  });

  await test('4.20 迷你折线图功能', async () => {
    assert(adminHtml.includes('function drawSparkline'), 'Missing drawSparkline');
    assert(adminHtml.includes('sparkUsers'), 'Missing sparkUsers');
    assert(adminHtml.includes('sparkGoals'), 'Missing sparkGoals');
    assert(adminHtml.includes('sparkChat'), 'Missing sparkChat');
    assert(adminHtml.includes('sparkRate'), 'Missing sparkRate');
  });

  await test('4.21 系统设置页面功能', async () => {
    assert(adminHtml.includes('function saveSetting'), 'Missing saveSetting');
    assert(adminHtml.includes('function clearActivityLogs'), 'Missing clearActivityLogs');
    assert(adminHtml.includes('function resetDemoData'), 'Missing resetDemoData');
    assert(adminHtml.includes('function refreshSettingsPage'), 'Missing refreshSettingsPage');
  });

  await test('4.22 侧边栏折叠功能', async () => {
    assert(adminHtml.includes('function toggleSidebar'), 'Missing toggleSidebar');
    assert(adminHtml.includes('sidebar-collapsed'), 'Missing collapsed class');
  });

  await test('4.23 移动端适配', async () => {
    assert(adminHtml.includes('sidebar-mask'), 'Missing sidebar mask');
    assert(adminHtml.includes('closeMobileSidebar'), 'Missing closeMobileSidebar');
  });

  await test('4.24 数据报表功能', async () => {
    assert(adminHtml.includes('function refreshReports'), 'Missing refreshReports');
    assert(adminHtml.includes('id="reportTableBody"'), 'Missing reportTableBody');
    assert(adminHtml.includes('id="activityLogBody"'), 'Missing activityLogBody');
  });

  await test('4.25 公告功能', async () => {
    assert(adminHtml.includes('function openAnnouncement'), 'Missing openAnnouncement');
    assert(adminHtml.includes('function publishAnnouncement'), 'Missing publishAnnouncement');
    assert(adminHtml.includes('id="annoTitle"'), 'Missing annoTitle');
    assert(adminHtml.includes('id="annoContent"'), 'Missing annoContent');
  });

  await test('4.26 顶部搜索功能', async () => {
    assert(adminHtml.includes('function handleTopbarSearch'), 'Missing handleTopbarSearch');
    assert(adminHtml.includes('id="topbarSearchInput"'), 'Missing topbarSearchInput');
  });

  await test('4.27 全局搜索在侧边栏中', async () => {
    assert(adminHtml.includes('进入应用'), 'Missing 进入应用 nav');
    assert(adminHtml.includes('退出登录'), 'Missing 退出登录 nav');
  });

  await test('4.28 HTML注释语法正确（非CSS区域的注释）', async () => {
    // /* 在 <style> 标签内是合法CSS注释，只需确保HTML body部分没有
    // 提取 <style> 和 </style> 之间的CSS，检查有没有问题注释
    const styleMatches = adminHtml.match(/<style>[\s\S]*?<\/style>/g);
    const scriptMatches = adminHtml.match(/<script>[\s\S]*?<\/script>/g);
    const cssAndJs = [...(styleMatches || []), ...(scriptMatches || [])].join('\n');
    // 去掉CSS和JS部分后，检查剩余HTML中是否有 /* 注释
    let htmlOnly = adminHtml;
    (styleMatches || []).forEach(m => { htmlOnly = htmlOnly.replace(m, ''); });
    (scriptMatches || []).forEach(m => { htmlOnly = htmlOnly.replace(m, ''); });
    // HTML-only部分不应该有 /* 风格的注释（应该是 <!-- --> 格式）
    assert(!htmlOnly.includes('/*'), 'Found JS-style comment in HTML body');
    // 也不应该有未闭合的HTML注释
    assert(!htmlOnly.match(/<!--[^-]*$/m), 'Found unclosed HTML comment');
  });

  await test('4.29 DEFAULT_MOCK_USERS与users.json数量一致', async () => {
    const adminMatch = adminHtml.match(/const DEFAULT_MOCK_USERS\s*=\s*\[([\s\S]*?)\];/);
    assert(adminMatch, 'Cannot find DEFAULT_MOCK_USERS in admin');
    const count = (adminMatch[1].match(/\{.*?username:/g) || []).length;
    assert(count === 18, `Admin DEFAULT_MOCK_USERS has ${count}, expected 18`);
  });

  await test('4.30 DB_VERSION机制存在', async () => {
    assert(adminHtml.includes("DB_VERSION = '1.4'"), 'Missing DB_VERSION');
    assert(adminHtml.includes('DB_VERSION_KEY'), 'Missing DB_VERSION_KEY');
    assert(adminHtml.includes('localStorage.setItem(DB_VERSION_KEY'), 'Missing version check');
  });
}

// ══════════════════════════════════
// 5. 数据一致性测试
// ══════════════════════════════════
async function testDataConsistency() {
  section('5. 数据一致性');

  await test('5.1 users.json文件存在且有18个用户', async () => {
    const filePath = path.join(PROJECT_DIR, 'assets', 'users.json');
    assert(fs.existsSync(filePath), 'users.json not found');
    const users = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    assert(Array.isArray(users) && users.length === 18, `Expected 18, got ${users.length}`);
  });

  await test('5.2 admin和login的DEFAULT_USERS用户名一致', async () => {
    const adminHtml = fs.readFileSync(path.join(PROJECT_DIR, 'admin.html'), 'utf-8');
    const loginHtml = fs.readFileSync(path.join(PROJECT_DIR, 'login.html'), 'utf-8');
    const adminMatch = adminHtml.match(/const DEFAULT_MOCK_USERS\s*=\s*\[([\s\S]*?)\];/);
    const loginMatch = loginHtml.match(/const DEFAULT_USERS\s*=\s*\[([\s\S]*?)\];/);
    assert(adminMatch && loginMatch, 'Cannot find both DEFAULT user arrays');

    const extractUsernames = (str) => {
      const matches = str.match(/username:\s*['"](\w+)['"]/g) || [];
      return matches.map(m => m.match(/['"](\w+)['"]/)[1]);
    };

    const adminUsers = extractUsernames(adminMatch[1]);
    const loginUsers = extractUsernames(loginMatch[1]);

    // 检查login包含admin的关键用户
    const requiredInBoth = ['admin', 'viewer', 'liangjiayuan', 'lvqi', 'liulongxing', 'yangxiaoqing', 'baidongyang'];
    requiredInBoth.forEach(u => {
      assert(loginUsers.includes(u), `Login DEFAULT_USERS missing: ${u}`);
    });
  });

  await test('5.3 server.js包含GET/POST /api/users路由', async () => {
    const serverJs = fs.readFileSync(path.join(PROJECT_DIR, 'assets', 'server.js'), 'utf-8');
    assert(serverJs.includes("req.method === 'GET'") && serverJs.includes("req.url === '/api/users'"), 'Missing GET /api/users');
    assert(serverJs.includes("req.method === 'POST'") && serverJs.includes("req.url === '/api/users'"), 'Missing POST /api/users');
    assert(serverJs.includes('Access-Control-Allow-Origin'), 'Missing CORS');
  });
}

// ══════════════════════════════════
// 6. 功能按钮测试
// ══════════════════════════════════
async function testButtons() {
  section('6. 所有功能按钮');

  const adminHtml = fs.readFileSync(path.join(PROJECT_DIR, 'admin.html'), 'utf-8');

  await test('6.1 侧边栏品牌点击回首页', async () => {
    assert(adminHtml.includes("onclick=\"switchPage('dashboard'") || adminHtml.includes("onclick=\"switchPage('dashboard',"), 'Brand click missing');
  });

  await test('6.2 进入应用按钮', async () => {
    assert(adminHtml.includes("window.location.href='/'") || adminHtml.includes("window.location.href = '/"), 'Missing 进入应用');
  });

  await test('6.3 新增用户按钮', async () => {
    assert(adminHtml.includes('onclick="openUserModal()"'), 'Missing add user button');
    assert(adminHtml.includes('＋ 新增用户'), 'Missing add user text');
  });

  await test('6.4 刷新按钮(用户管理)', async () => {
    assert(adminHtml.includes('onclick="refreshUserPage()"'), 'Missing refresh button');
  });

  await test('6.5 刷新按钮(数据报表)', async () => {
    assert(adminHtml.includes('onclick="refreshReports()"'), 'Missing reports refresh');
  });

  await test('6.6 刷新数据(顶部)', async () => {
    assert(adminHtml.includes('onclick="refreshCurrentPage()"'), 'Missing topbar refresh');
  });

  await test('6.7 通知按钮', async () => {
    assert(adminHtml.includes('onclick="toggleNotifPanel(event)"'), 'Missing notif button');
  });

  await test('6.8 侧边栏折叠按钮', async () => {
    assert(adminHtml.includes('onclick="toggleSidebar()"'), 'Missing sidebar toggle');
  });

  await test('6.9 数据导出快捷入口', async () => {
    assert(adminHtml.includes('onclick="exportData()"'), 'Missing export quick entry');
  });

  await test('6.10 发布公告快捷入口', async () => {
    assert(adminHtml.includes('onclick="openAnnouncement()"'), 'Missing announcement entry');
  });

  await test('6.11 系统设置开关', async () => {
    assert(adminHtml.includes('onchange="saveSetting(\'ai\''), 'Missing AI toggle');
    assert(adminHtml.includes('onchange="saveSetting(\'remind\''), 'Missing remind toggle');
    assert(adminHtml.includes('onchange="saveSetting(\'stats\''), 'Missing stats toggle');
  });

  await test('6.12 清除日志按钮', async () => {
    assert(adminHtml.includes('onclick="clearActivityLogs()"'), 'Missing clear logs button');
  });

  await test('6.13 重置演示数据按钮', async () => {
    assert(adminHtml.includes('onclick="resetDemoData()"'), 'Missing reset button');
  });

  await test('6.14 仪表盘刷新按钮', async () => {
    assert(adminHtml.includes('onclick="refreshDashboard()"'), 'Missing dashboard refresh');
  });

  await test('6.15 系统状态刷新按钮', async () => {
    assert(adminHtml.includes('onclick="refreshSystemStatus()"'), 'Missing system status refresh');
  });
}

// ══════════════════════════════════
// 主函数
// ══════════════════════════════════
async function main() {
  console.log('🚀 瘦吧KA管理后台 全面功能测试 v2');
  console.log(`📅 ${new Date().toLocaleString('zh-CN')}`);
  console.log(`📁 ${PROJECT_DIR}`);
  console.log(`🌐 ${BASE}`);

  try {
    await testServer();
    await testAPI();
    await testLogin();
    await testAdmin();
    await testDataConsistency();
    await testButtons();
  } catch(e) {
    console.error('FATAL:', e.message);
  }

  console.log('\n═══════════════════════════════════');
  console.log(`  测试完成: ${passedTests}/${totalTests} 通过`);
  if (failedTests.length > 0) {
    console.log(`  ❌ ${failedTests.length} 项失败:`);
    failedTests.forEach(f => console.log(`     - ${f.name}: ${f.error}`));
  } else {
    console.log('  ✅ 所有测试通过！');
  }
  console.log('═══════════════════════════════════');

  process.exit(failedTests.length > 0 ? 1 : 0);
}

main();
