const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 5000;
const DIR = path.join(__dirname, '..');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css':  'text/css',
  '.js':   'application/javascript',
  '.json': 'application/json',
  '.png':  'image/png',
  '.jpg':  'image/jpeg',
  '.svg':  'image/svg+xml',
};

// ── Excel 导出临时存储（模块级别，跨请求共享）──
const exportStore = new Map();

http.createServer((req, res) => {
  // ── 代理：POST /api/chat → 转发到智谱 GLM API ──
  if (req.method === 'POST' && req.url === '/api/chat') {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      let parsed;
      try { parsed = JSON.parse(body); }
      catch(e) { res.writeHead(400); return res.end(JSON.stringify({error:'Invalid JSON'})); }

      const userMessage = parsed.message || '';
      const history = Array.isArray(parsed.history) ? parsed.history : [];

      const ZHIPU_API_KEY = '21fa7626969b4d9ab20b004267237a40.ganY6E2mkDqnVSnO';
      const SYSTEM_PROMPT = [
        '你是"瘦吧AI智能顾问"，专门为瘦吧科技的董事服务商提供咨询。',
        '你的职责包括：',
        '1. 解答关于瘦吧KA目标规划系统的使用问题',
        '2. 帮助理解积分计算、补贴规则、级别评定等内容',
        '3. 提供销售策略和团队建设建议',
        '4. 回答关于购车补贴、旅游名额等激励政策的问题',
        '',
        '注意事项：',
        '- 用简洁、专业、友好的中文回答',
        '- 如果不确定具体政策细节，请诚实告知并建议联系公司确认',
        '- 回答支持Markdown格式排版'
      ].join('\n');

      const messages = [
        { role: 'system', content: SYSTEM_PROMPT },
        ...history,
        { role: 'user', content: userMessage }
      ];

      const payload = JSON.stringify({
        model: 'glm-4-flash',
        messages: messages,
        stream: true,
        temperature: 0.7,
        max_tokens: 2048,
      });

      const options = {
        hostname: 'open.bigmodel.cn',
        path: '/api/paas/v4/chat/completions',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${ZHIPU_API_KEY}`,
          'Content-Length': Buffer.byteLength(payload),
        },
      };

      const proxyReq = https.request(options, (proxyRes) => {
        console.log('[AI] 智谱响应状态:', proxyRes.statusCode);
        if (proxyRes.statusCode !== 200) {
          let errBody = '';
          proxyRes.on('data', c => { errBody += c; });
          proxyRes.on('end', () => {
            console.log('[AI] 智谱错误响应:', errBody);
            res.writeHead(proxyRes.statusCode, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
            res.end(errBody);
          });
          return;
        }
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Access-Control-Allow-Origin': '*',
          'Cache-Control': 'no-cache',
          'X-Accel-Buffering': 'no',
        });
        proxyRes.pipe(res);
      });
      proxyReq.on('error', (err) => {
        console.error('[AI] 代理请求失败:', err.message);
        res.writeHead(502);
        res.end(JSON.stringify({ error: err.message }));
      });
      proxyReq.write(payload);
      proxyReq.end();
    });
    return;
  }

  // ── Excel 导出（服务端下载，绕过 iframe 沙箱限制）──
  if (req.method === 'POST' && req.url === '/api/export-xlsx') {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      try {
        const { data: b64, filename } = JSON.parse(body);
        if (!b64 || !filename) throw new Error('缺少数据或文件名');
        const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
        exportStore.set(id, { data: Buffer.from(b64, 'base64'), filename, time: Date.now() });
        // 清理超过 5 分钟的旧数据
        const now = Date.now();
        for (const [k, v] of exportStore) { if (now - v.time > 300000) exportStore.delete(k); }
        res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
        res.end(JSON.stringify({ id }));
      } catch(e) {
        res.writeHead(400, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
        res.end(JSON.stringify({ error: e.message }));
      }
    });
    return;
  }

  if (req.method === 'GET' && req.url.startsWith('/api/export-xlsx')) {
    const urlObj = new URL(req.url, 'http://localhost');
    const id = urlObj.searchParams.get('id');
    const entry = exportStore.get(id);
    if (!entry) { res.writeHead(404); return res.end('导出已过期，请重新导出'); }
    exportStore.delete(id);
    const safeName = encodeURIComponent(entry.filename);
    res.writeHead(200, {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="${safeName}"; filename*=UTF-8''${safeName}`,
      'Access-Control-Allow-Origin': '*',
    });
    res.end(entry.data);
    return;
  }

  // ── OPTIONS 预检请求 ──
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    });
    return res.end();
  }

  // ── 用户数据 API（主：jsonbin.io 云端存储，兜底：本地文件）──
  const USERS_FILE = path.join(DIR, 'assets', 'users.json');
  const JSONBIN_API_KEY = process.env.JSONBIN_API_KEY || '';
  const JSONBIN_BIN_ID = process.env.JSONBIN_BIN_ID || '';

  function jsonbinRequest(method, apiPath, body) {
    return new Promise((resolve, reject) => {
      const opts = {
        hostname: 'api.jsonbin.io',
        path: apiPath,
        method: method,
        headers: {
          'X-Master-Key': JSONBIN_API_KEY,
          'Content-Type': 'application/json',
          'X-Bin-Versioning': 'false',
        },
      };
      const hreq = https.request(opts, (hres) => {
        let raw = '';
        hres.on('data', c => { raw += c; });
        hres.on('end', () => {
          try {
            resolve({ ok: hres.statusCode >= 200 && hres.statusCode < 300, status: hres.statusCode, data: JSON.parse(raw) });
          } catch(e) {
            resolve({ ok: false, status: hres.statusCode, data: null });
          }
        });
      });
      hreq.on('error', reject);
      if (body) hreq.write(JSON.stringify(body));
      hreq.end();
    });
  }

  async function readUsers() {
    if (JSONBIN_API_KEY && JSONBIN_BIN_ID) {
      try {
        const resp = await jsonbinRequest('GET', `/v3/b/${JSONBIN_BIN_ID}/latest`);
        if (resp.ok && resp.data && resp.data.record) {
          console.log('[Users] 从 jsonbin.io 读取成功,', resp.data.record.length, '条记录');
          return resp.data.record;
        }
      } catch(e) { console.error('[Users] jsonbin.io 读取失败:', e.message); }
    }
    // 兜底：读本地文件
    return new Promise((resolve, reject) => {
      fs.readFile(USERS_FILE, (err, data) => {
        if (err) return reject(err);
        try { resolve(JSON.parse(data)); } catch(e) { reject(e); }
      });
    });
  }

  async function writeUsers(users) {
    if (JSONBIN_API_KEY && JSONBIN_BIN_ID) {
      try {
        const resp = await jsonbinRequest('PUT', `/v3/b/${JSONBIN_BIN_ID}`, users);
        if (resp.ok) {
          console.log('[Users] 写入 jsonbin.io 成功,', users.length, '条记录');
          return;
        }
        console.error('[Users] jsonbin.io 写入失败, status:', resp.status);
      } catch(e) { console.error('[Users] jsonbin.io 写入异常:', e.message); }
    }
    // 兜底：写本地文件
    return new Promise((resolve, reject) => {
      fs.writeFile(USERS_FILE, JSON.stringify(users, null, 2), (err) => {
        if (err) return reject(err);
        console.log('[Users] 写入本地文件成功,', users.length, '条记录');
        resolve();
      });
    });
  }

  if (req.method === 'GET' && req.url === '/api/users') {
    readUsers().then(users => {
      const data = JSON.stringify(users);
      res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
      res.end(data);
    }).catch(err => {
      console.error('[API] GET /api/users error:', err.message);
      res.writeHead(500);
      res.end('Error reading users');
    });
    return;
  }

  if (req.method === 'POST' && req.url === '/api/users') {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', async () => {
      try {
        const users = JSON.parse(body);
        if (!Array.isArray(users)) throw new Error('Invalid format');
        await writeUsers(users);
        res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
        res.end(JSON.stringify({ success: true, count: users.length }));
      } catch(e) {
        console.error('[API] POST /api/users error:', e.message);
        res.writeHead(400, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
        res.end(JSON.stringify({ error: e.message }));
      }
    });
    return;
  }

  let urlPath = req.url.split('?')[0]; // 去掉查询参数
  urlPath = urlPath === '/' ? '/index.html' : urlPath;
  const filePath = path.join(DIR, decodeURIComponent(urlPath));

  // 安全检查：防止目录遍历
  if (!filePath.startsWith(DIR)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }

  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404);
      return res.end('Not Found');
    }
    const ext = path.extname(filePath);
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    res.end(data);
  });
}).listen(PORT, () => {
  console.log(`✅ 本地服务器已启动：http://localhost:${PORT}`);
  console.log('按 Ctrl+C 停止服务器');
});
