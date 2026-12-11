// Claude Code Starmap — a local, read-only live view of what your Claude Code agents are doing.
// Reads ~/.claude/projects/**.jsonl (only the tail, then only new bytes). Never writes to Claude's files.
// Listens on 127.0.0.1 only.
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');

// ---------- config ----------
function loadConfig() {
  if (process.env.STARMAP_CONFIG === 'none') return {};
  const tries = [process.env.STARMAP_CONFIG, path.join(os.homedir(), '.config', 'claude-code-starmap', 'config.json'), path.join(__dirname, 'starmap.config.json')].filter(Boolean);
  for (const f of tries) { try { const c = JSON.parse(fs.readFileSync(f, 'utf8')); console.log('config:', f); return c; } catch {} }
  return {};
}
const CFG = loadConfig();
const PORT = +(process.env.PORT || CFG.port || 4321);
const HOME = os.homedir();
const PROJ_ROOT = path.join(HOME, '.claude', 'projects');
const ACTIVE_MS = (CFG.activeHours || 2) * 3600 * 1000;
const TAIL_BYTES = 256 * 1024;
const ROOT = __dirname;
const MAX_WS = CFG.maxWorkspaces || 10;

// ---------- workspaces (one per ~/.claude/projects/<dir>) ----------
let workspaces = []; // {dir, cwd, name, id, mtime}
function cwdOf(dir) {
  let files = [];
  try { files = fs.readdirSync(dir).filter(n => n.endsWith('.jsonl')).map(n => ({ n, m: fs.statSync(path.join(dir, n)).mtimeMs })).sort((a, b) => b.m - a.m); } catch { return null; }
  for (const f of files.slice(0, 3)) {
    try { const fd = fs.openSync(path.join(dir, f.n), 'r'); const b = Buffer.alloc(65536); const k = fs.readSync(fd, b, 0, 65536, 0); fs.closeSync(fd);
      const m = b.toString('utf8', 0, k).match(/"cwd":"((?:[^"\\]|\\.)*)"/); if (m) return JSON.parse('"' + m[1] + '"'); } catch {}
  }
  return null;
}
function loadWorkspaces() {
  let dirs = [];
  try { dirs = fs.readdirSync(PROJ_ROOT, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name); } catch {}
  if (CFG.projects && CFG.projects.length) dirs = dirs.filter(d => CFG.projects.includes(d));
  const out = [];
  for (const d of dirs) {
    const full = path.join(PROJ_ROOT, d);
    let mtime = 0; try { for (const n of fs.readdirSync(full)) if (n.endsWith('.jsonl')) mtime = Math.max(mtime, fs.statSync(path.join(full, n)).mtimeMs); } catch {}
    if (!mtime) continue;
    const cwd = cwdOf(full);
    if (!cwd || /\/scratch-workspaces?\//.test(cwd) && !CFG.projects) continue; // skip throwaway scratch dirs
    out.push({ dir: full, cwd, name: path.basename(cwd), mtime });
  }
  out.sort((a, b) => b.mtime - a.mtime);
  workspaces = out.slice(0, MAX_WS).map(w => ({ ...w, id: 'w' + require('crypto').createHash('md5').update(w.dir).digest('hex').slice(0, 6) }));
}
loadWorkspaces();

// ---------- topics ----------
// Custom mode: config.topics = [[id, name, regexSource], ...] (regex over paths/commands), one big workspace split into topics.
// Auto mode: each workspace (repo / folder you run Claude in) is one topic.
const CUSTOM = Array.isArray(CFG.topics) && CFG.topics.length ? CFG.topics.map(([id, name, re]) => [id, name, new RegExp(re, 'i')]) : null;
function topicsList() {
  const base = CUSTOM ? CUSTOM.map(([id, name]) => ({ id, name })) : workspaces.map(w => ({ id: w.id, name: w.name }));
  return [{ id: 'memory', name: 'memory' }, ...base, { id: 'other', name: 'other' }];
}
function wsOfPath(p) {
  if (!p) return null;
  let best = null;
  for (const w of workspaces) if ((p === w.cwd || p.startsWith(w.cwd + '/')) && (!best || w.cwd.length > best.cwd.length)) best = w;
  return best;
}
function topicOf(text, fallback) {
  if (!text) return fallback || null;
  if (/\/memory\/[^/]+\.md|MEMORY\.md/.test(text)) return 'memory';
  if (CUSTOM) { for (const [id, , re] of CUSTOM) if (re.test(text)) return id; return fallback || null; }
  const m = String(text).match(/\/[^\s'"`]+/g) || [];
  for (const p of m) { const w = wsOfPath(p); if (w) return w.id; }
  return fallback || null;
}
// stable key for a file, shared by the doc map and live events
function keyOf(fp) {
  const w = wsOfPath(fp); if (!w) return null;
  const rel = path.relative(w.cwd, fp);
  return CUSTOM ? rel : w.name + '/' + rel;
}

// ---------- tool name -> verb key (UI translates) ----------
function verbOf(name) {
  if (!name) return 'tool';
  const n = name.toLowerCase();
  if (n === 'read' || n === 'notebookread') return 'read';
  if (n === 'edit' || n === 'multiedit' || n === 'notebookedit') return 'edit';
  if (n === 'write') return 'write';
  if (n === 'bash') return 'bash';
  if (n === 'grep' || n === 'glob') return 'find';
  if (n === 'websearch') return 'search';
  if (n === 'webfetch') return 'fetch';
  if (n === 'agent' || n === 'task') return 'agent';
  if (n === 'skill') return 'skill';
  if (n === 'sendmessage') return 'message';
  if (n === 'toolsearch') return 'toolsearch';
  if (n.includes('update_plan') || n === 'todowrite') return 'plan';
  if (n.includes('browser') || n.includes('chrome') || n.includes('playwright')) return 'browser';
  if (n.startsWith('mcp__')) return 'mcp';
  return 'tool';
}
function short(s, n = 40) {
  if (!s) return '';
  s = String(s).replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n) + '…' : s;
}
function describe(name, input, sessTopic) {
  input = input || {};
  const fp = input.file_path || input.notebook_path || (typeof input.path === 'string' && /\.\w+$/.test(input.path) ? input.path : null);
  const target =
    input.description || input.action_summary ||
    (fp && path.basename(fp)) ||
    input.query || input.pattern ||
    (input.url && (() => { try { return new URL(input.url).host; } catch { return input.url; } })()) ||
    input.skill || input.command || input.prompt || input.title || '';
  const topicText = [fp, input.command, input.pattern, input.path, input.description, input.prompt].filter(Boolean).join(' ');
  const mem = fp && memByPath.has(fp) ? memByPath.get(fp) : /\/memory\/[^/]+\.md$/.test(fp || '') ? path.basename(fp, '.md') : null;
  return { vk: verbOf(name), target: short(target, 46), topic: mem ? 'memory' : topicOf(topicText, sessTopic), path: fp ? keyOf(fp) : null, isMemory: mem, fp };
}

// ---------- waste detector: where the agent spins its wheels ----------
// reread  = read the same file (same range) again with no edit to it in between
// rerun   = ran the exact same shell command again within 10 min
// research= same search / grep / tool lookup again within 30 min
// wait    = sleep / polling loops
// retry   = called the same tool right after it failed
function wasteOf(s, agentId, name, input, info, ts) {
  const W = s.wst[agentId] = s.wst[agentId] || { reads: new Map(), cmds: new Map(), finds: new Map(), lastErrTool: null };
  const vk = info.vk;
  let wk = null, key = null, n = 1;
  if (vk === 'edit' || vk === 'write') { for (const [k, r] of W.reads) if (k.startsWith(info.fp + '#')) r.changed = true; }
  if (vk === 'read' && info.fp) {
    key = info.fp + '#' + (input.offset || 0) + ':' + (input.limit || 0);
    const r = W.reads.get(key);
    if (r && !r.changed && ts - r.ts < 30 * 60e3) { wk = 'reread'; n = r.n + 1; }
    W.reads.set(key, { n: r && !r.changed ? r.n + 1 : 1, ts, changed: false });
  } else if (vk === 'bash' && input.command) {
    const c = String(input.command).trim();
    if (/(^|[;&|\s])sleep\s+\d/.test(c)) wk = 'wait';
    key = c.replace(/\s+/g, ' ');
    const r = W.cmds.get(key);
    if (!wk && r && ts - r.ts < 10 * 60e3) { wk = 'rerun'; n = r.n + 1; }
    W.cmds.set(key, { n: r ? r.n + 1 : 1, ts });
  } else if (['find', 'search', 'toolsearch', 'fetch'].includes(vk)) {
    key = vk + ':' + (input.pattern || input.query || input.url || '') + '@' + (input.path || '');
    const r = W.finds.get(key);
    if (r && ts - r.ts < 30 * 60e3) { wk = 'research'; n = r.n + 1; }
    W.finds.set(key, { n: r ? r.n + 1 : 1, ts });
  }
  if (!wk && W.lastErrTool && W.lastErrTool === name) wk = 'retry';
  W.lastErrTool = null;
  if (W.reads.size > 400) W.reads.clear();
  if (W.cmds.size > 400) W.cmds.clear();
  if (W.finds.size > 400) W.finds.clear();
  if (wk) {
    s.wasteN++;
    const tk = wk + '|' + (info.target || '');
    const t = s.wasteTop.get(tk) || { wk, target: info.target || '', n: 0 };
    t.n++; s.wasteTop.set(tk, t);
  }
  return wk ? { wk, n } : null;
}

// ---------- sessions ----------
const sessions = new Map();
const files = new Map();
const sidFile = new Map();
let toolCountToday = 0;
const clients = new Set();

function getSession(sid, ws) {
  let s = sessions.get(sid);
  if (!s) {
    s = { sid, ws, title: '', firstText: '', lastTs: 0, events: [], agents: new Map(), topic: null, wst: {}, wasteN: 0, toolN: 0, wasteTop: new Map(), toolName: new Map() };
    sessions.set(sid, s);
  }
  return s;
}
function broadcast(obj) {
  const data = `data: ${JSON.stringify(obj)}\n\n`;
  for (const res of clients) res.write(data);
}

// Claude desktop app session index (macOS / Windows), only to get titles and an "open in app" link. Optional.
const CCD_DIRS = [path.join(HOME, 'Library', 'Application Support', 'Claude', 'claude-code-sessions'), path.join(process.env.APPDATA || '', 'Claude', 'claude-code-sessions')];
let ccd = new Map();
function loadCcd() {
  const m = new Map();
  function walk(dir, depth) {
    let ents = []; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = path.join(dir, e.name);
      if (e.isDirectory() && depth < 2) walk(p, depth + 1);
      else if (e.isFile() && /^local_.*\.json$/.test(e.name)) {
        try { const d = JSON.parse(fs.readFileSync(p, 'utf8')); if (d.cliSessionId && !d.isArchived) m.set(d.cliSessionId, { localId: d.sessionId, title: d.title }); } catch {}
      }
    }
  }
  for (const d of CCD_DIRS) walk(d, 0);
  ccd = m;
}
loadCcd(); setInterval(loadCcd, 15000);

// ---------- read-only chat transcript of one session ----------
function chatOf(sid) {
  const f = sidFile.get(sid); if (!f) return [];
  let buf; try { const st = fs.statSync(f); const n = Math.min(st.size, 4 * 1024 * 1024); const fd = fs.openSync(f, 'r'); buf = Buffer.alloc(n); fs.readSync(fd, buf, 0, n, st.size - n); fs.closeSync(fd); } catch { return []; }
  const out = [];
  for (const line of buf.toString('utf8').split('\n')) {
    let d; try { d = JSON.parse(line); } catch { continue; }
    if (d.isSidechain || d.isCompactSummary || d.isMeta) continue;
    const ts = Date.parse(d.timestamp || '') || 0;
    const c = d.message && d.message.content;
    if (d.type === 'user') {
      let t = typeof c === 'string' ? c : Array.isArray(c) ? c.filter(x => x.type === 'text').map(x => x.text).join('\n') : '';
      if (!t || /^<(system-reminder|local-command|command-|task-notification|side-sessions|cross-session)/.test(t.trim()) || /^This session is being continued/.test(t.trim())) continue;
      t = t.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();
      if (t) out.push({ role: 'user', text: t.slice(0, 3000), ts });
    } else if (d.type === 'assistant' && Array.isArray(c)) {
      const t = c.filter(x => x.type === 'text').map(x => x.text).join('\n').trim();
      if (t) out.push({ role: 'ai', text: t.slice(0, 6000), ts });
      if (CFG.relay && CFG.relay.replyTo) for (const x of c) if (x.type === 'tool_use' && /SendMessage|send_message/.test(x.name) && x.input && x.input.message && new RegExp(CFG.relay.replyTo).test(String(x.input.to || x.input.session_id || ''))) out.push({ role: 'ai', text: String(x.input.message).slice(0, 6000), ts });
    }
  }
  return out.slice(-40);
}

function sessionView(s) {
  const app = ccd.get(s.sid);
  return {
    sid: s.sid,
    localId: app ? app.localId : null,
    title: (app && app.title) || s.title || short(s.firstText, 18) || s.sid.slice(0, 8),
    lastTs: s.lastTs,
    topic: s.topic,
    toolN: s.toolN, wasteN: s.wasteN,
    wasteTop: [...s.wasteTop.values()].sort((a, b) => b.n - a.n).slice(0, 6),
    agents: [...s.agents.values()].map(a => ({ id: a.id, title: a.title, lastTs: a.lastTs, done: a.done })),
    last: [...s.events].reverse().find(e => e.vk) || null,
  };
}

function handleLine(line, f, live) {
  let d;
  try { d = JSON.parse(line); } catch { return; }
  const s = getSession(f.sid, f.ws);
  if (d.type === 'custom-title' && d.customTitle) { s.title = d.customTitle; return; }
  const ts = d.timestamp ? Date.parse(d.timestamp) : 0;
  const msg = d.message;
  if (!msg) return;
  const content = msg.content;
  const agentId = f.agentId || 'main';
  const wsTopic = CUSTOM ? null : (f.ws && f.ws.id);
  if (f.agentId) { const a = s.agents.get(f.agentId); if (a && ts) a.lastTs = Math.max(a.lastTs, ts); }
  if (d.type === 'user' && Array.isArray(content)) {
    for (const c of content) if (c.type === 'tool_result' && c.tool_use_id) {
      const body = typeof c.content === 'string' ? c.content : Array.isArray(c.content) ? c.content.map(x => x.text || '').join('') : '';
      if (c.is_error) { const W = s.wst[agentId] = s.wst[agentId] || { reads: new Map(), cmds: new Map(), finds: new Map(), lastErrTool: null }; W.lastErrTool = s.toolName.get(c.tool_use_id) || null; }
      push(s, { ts, agent: agentId, kind: 'result', id: c.tool_use_id, err: !!c.is_error, size: body.length }, live);
    }
    return;
  }
  if (d.type === 'user' && typeof content === 'string' && !f.agentId) {
    if (!content.startsWith('<')) {
      if (!s.firstText) s.firstText = content;
      push(s, { ts, agent: agentId, kind: 'user', vk: 'user', target: short(content, 46), topic: topicOf(content, wsTopic) }, live);
    }
    return;
  }
  if (d.type !== 'assistant' || !Array.isArray(content)) return;
  for (const c of content) {
    if (c.type === 'tool_use') {
      const info = describe(c.name, c.input, wsTopic);
      const waste = wasteOf(s, agentId, c.name, c.input || {}, info, ts || Date.now());
      s.toolN++; s.toolName.set(c.id, c.name); if (s.toolName.size > 2000) s.toolName.clear();
      delete info.fp;
      push(s, { ts, agent: agentId, kind: 'tool', tool: c.name, id: c.id, ...info, ...(waste || {}) }, live);
      if (live) toolCountToday++;
    } else if (c.type === 'thinking') {
      push(s, { ts, agent: agentId, kind: 'think' }, live);
    } else if (c.type === 'text' && c.text && c.text.trim().length > 6) {
      push(s, { ts, agent: agentId, kind: 'say', vk: 'say', target: short(c.text, 46), topic: topicOf(c.text, wsTopic) }, live);
    }
  }
}
function push(s, ev, live) {
  ev.sid = s.sid;
  if (ev.ts) s.lastTs = Math.max(s.lastTs, ev.ts);
  if (ev.topic) s.topic = ev.topic;
  s.events.push(ev);
  if (s.events.length > 200) s.events.shift();
  if (live) broadcast({ type: 'event', ev, session: sessionView(s) });
}

function readNew(fp, f) {
  let st;
  try { st = fs.statSync(fp); } catch { return; }
  if (st.size < f.offset) f.offset = 0;
  if (st.size === f.offset) return;
  const fd = fs.openSync(fp, 'r');
  const len = st.size - f.offset;
  const buf = Buffer.alloc(len);
  fs.readSync(fd, buf, 0, len, f.offset);
  fs.closeSync(fd);
  f.offset = st.size;
  const text = (f.partial || '') + buf.toString('utf8');
  const lines = text.split('\n');
  f.partial = lines.pop();
  for (const l of lines) if (l) handleLine(l, f, f.live);
}
function track(fp, sid, agentId, ws) {
  if (files.has(fp)) return files.get(fp);
  const st = fs.statSync(fp);
  const f = { offset: Math.max(0, st.size - TAIL_BYTES), sid, agentId, ws, partial: '', live: false };
  files.set(fp, f);
  readNew(fp, f);
  f.partial = '';
  f.live = true;
  return f;
}
function scan() {
  const now = Date.now();
  for (const ws of workspaces) {
    let entries = [];
    try { entries = fs.readdirSync(ws.dir); } catch { continue; }
    for (const name of entries) {
      if (!name.endsWith('.jsonl')) continue;
      const fp = path.join(ws.dir, name);
      let st; try { st = fs.statSync(fp); } catch { continue; }
      if (now - st.mtimeMs > ACTIVE_MS && !files.has(fp)) continue;
      const sid = name.replace('.jsonl', '');
      sidFile.set(sid, fp);
      const isNew = !files.has(fp);
      const s = getSession(sid, ws);
      if (!s.topic && !CUSTOM) s.topic = ws.id;
      const f = track(fp, sid, null, ws);
      if (!isNew) readNew(fp, f);
      const subDir = path.join(ws.dir, sid, 'subagents');
      let subs = [];
      try { subs = fs.readdirSync(subDir).filter(x => x.endsWith('.jsonl')); } catch {}
      for (const sn of subs) {
        const sfp = path.join(subDir, sn);
        let sst; try { sst = fs.statSync(sfp); } catch { continue; }
        if (now - sst.mtimeMs > ACTIVE_MS && !files.has(sfp)) continue;
        const aid = sn.replace('.jsonl', '');
        let meta = {};
        try { meta = JSON.parse(fs.readFileSync(path.join(subDir, aid + '.meta.json'), 'utf8')); } catch {}
        if (!s.agents.has(aid)) {
          s.agents.set(aid, { id: aid, title: meta.description || 'subagent', lastTs: sst.mtimeMs, done: !!meta.finished });
          if (s.events.length) broadcast({ type: 'session', session: sessionView(s) });
        } else s.agents.get(aid).done = !!meta.finished;
        readNew(sfp, track(sfp, sid, aid, ws));
      }
      if (isNew) broadcast({ type: 'session', session: sessionView(s) });
    }
  }
}

// ---------- memory stars ----------
// Sources, all read-only:
//  1. Claude Code auto-memory: ~/.claude/projects/<project>/memory/*.md
//  2. CLAUDE.md instructions: ~/.claude/CLAUDE.md and <workspace>/CLAUDE.md
//  3. any extra folders of .md notes you list in config.memoryDirs (e.g. an Obsidian vault)
let memIndex = new Map();   // id -> { file, ws }
let memByPath = new Map();  // abs path -> id
function slug(s) { return String(s).replace(/[^\w.\-\u4e00-\u9fff]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'x'; }
function memSources() {
  const src = [];
  for (const w of workspaces) {
    let names = []; const dir = path.join(w.dir, 'memory');
    try { names = fs.readdirSync(dir).filter(n => n.endsWith('.md') && n !== 'MEMORY.md'); } catch {}
    for (const n of names) src.push({ id: n.replace(/\.md$/, ''), file: path.join(dir, n), ws: w, kind: 'memory' });
    const cm = path.join(w.cwd, 'CLAUDE.md');
    if (fs.existsSync(cm)) src.push({ id: 'CLAUDE.md-' + slug(w.name), file: cm, ws: w, kind: 'claude-md', label: 'CLAUDE.md · ' + w.name });
  }
  const g = path.join(HOME, '.claude', 'CLAUDE.md');
  if (fs.existsSync(g)) src.push({ id: 'CLAUDE.md-global', file: g, ws: null, kind: 'claude-md', label: 'CLAUDE.md · global' });
  for (const d of CFG.memoryDirs || []) {
    const dir = typeof d === 'string' ? d.replace(/^~(?=\/|$)/, HOME) : String(d.path || '').replace(/^~(?=\/|$)/, HOME);
    const walk = (p, depth) => { let ents = []; try { ents = fs.readdirSync(p, { withFileTypes: true }); } catch { return; }
      for (const e of ents) { if (e.name.startsWith('.') || src.length > 3000) continue; const f = path.join(p, e.name);
        if (e.isDirectory() && depth < 3) walk(f, depth + 1); else if (e.name.endsWith('.md')) src.push({ id: e.name.replace(/\.md$/, ''), file: f, ws: null, kind: 'note' }); } };
    walk(dir, 0);
  }
  const seen = new Set();
  return src.filter(x => { if (seen.has(x.id)) return false; seen.add(x.id); return true; });
}
function memories() {
  const out = []; const idx = new Map(), byPath = new Map();
  for (const m of memSources()) {
    try {
      const full = fs.readFileSync(m.file, 'utf8');
      const t = full.slice(0, 1500);
      const body = t.replace(/^---[\s\S]*?---/, '').trim();
      const first = (body.split('\n').find(l => l.trim()) || '').replace(/^#+\s*/, '');
      const desc = m.label || (t.match(/^description:\s*(.*)$/m) || [])[1] || first || m.id;
      const type = m.kind === 'memory' ? ((t.match(/^\s*type:\s*(\w+)/m) || [])[1] || 'memory') : m.kind;
      const links = [...new Set([...full.matchAll(/\[\[([^\]|#]+)/g)].map(x => x[1].trim()))];
      const tp = CUSTOM ? topicOf(m.id + ' ' + desc + ' ' + full.slice(0, 600)) : (m.ws ? m.ws.id : null);
      out.push({ id: m.id, desc: short(desc, 60), type, topic: tp === 'memory' ? null : tp, links });
      idx.set(m.id, m); byPath.set(m.file, m.id);
    } catch {}
  }
  memIndex = idx; memByPath = byPath;
  return out;
}
memories(); setInterval(memories, 60000);
function memBody(id) {
  const m = memIndex.get(id); if (!m) return null;
  try { return fs.readFileSync(m.file, 'utf8').slice(0, 8000); } catch { return null; }
}

// ---------- workspace files (names only, never contents) ----------
const SKIP = new Set(['node_modules', '.git', 'vendor', 'dist', 'build', 'target', '.venv', 'venv', '__pycache__', '.next', 'out', 'coverage', 'logs', 'tool-results', 'frames', 'renders', ...(CFG.skipDirs || [])]);
const EXP_RE = new RegExp(CFG.experienceRegex || '(^|/)(knowledge|docs?|notes|lessons|learnings|postmortems?|retro|_knowledge|references)(/|$)|README|CLAUDE\\.md|AGENTS\\.md|经验|复盘|方法论|总纲|规矩|错题', 'i');
let docsCache = null, docsAt = 0;
function docs() {
  if (docsCache && Date.now() - docsAt < 10 * 60e3) return docsCache;
  const out = [];
  const LIMIT = CFG.maxFiles || 20000;
  let wsStart = 0;
  function walk(dir, depth, base, wsTopic) {
    if (depth > 6 || out.length - wsStart > LIMIT) return;
    let ents = [];
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (e.name.startsWith('.') || SKIP.has(e.name)) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p, depth + 1, base, wsTopic);
      else if (/\.(md|mdx|txt|html|py|js|ts|tsx|jsx|json|go|rs|java|kt|swift|rb|php|c|cc|cpp|h|cs|vue|svelte|css|yml|yaml|toml|sh)$/.test(e.name) && out.length - wsStart < LIMIT) {
        const k = keyOf(p); if (!k) continue;
        out.push({ p: k, t: CUSTOM ? topicOf(k) : wsTopic, x: EXP_RE.test(k) ? 1 : 0 });
      }
    }
  }
  // auto mode: cap each workspace so one giant repo doesn't drown the rest (experience docs kept first)
  const PER_WS = CFG.maxFilesPerWorkspace || (CUSTOM ? LIMIT : 2500);
  for (const w of workspaces) {
    const roots = CUSTOM && CFG.docRoots ? CFG.docRoots.map(r => path.join(w.cwd, r)) : [w.cwd];
    const start = wsStart = out.length;
    for (const r of roots) walk(r, 0, w.cwd, w.id);
    const mine = out.splice(start);
    if (mine.length > PER_WS) { mine.sort((a, b) => b.x - a.x || a.p.split('/').length - b.p.split('/').length); mine.length = PER_WS; }
    out.push(...mine);
  }
  docsCache = out; docsAt = Date.now();
  return out;
}

// ---------- optional relay inbox (off by default; see README) ----------
function sentFor(sid) {
  if (!CFG.relay) return [];
  const dir = CFG.relay.dir || ROOT;
  const read = n => { try { return fs.readFileSync(path.join(dir, n), 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch { return []; } };
  const status = new Map(read('sent.jsonl').map(x => [x.id, x.status]));
  return read('inbox.jsonl').filter(x => x.sid === sid).slice(-10).map(x => ({ id: x.id, text: x.text, ts: x.ts, status: status.get(x.id) || 'waiting' }));
}

// ---------- HTTP ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' };
function json(res, obj, code = 200) { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(obj)); }
http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  // only answer requests addressed to this machine (blocks DNS-rebinding pages)
  const host = (req.headers.host || '').split(':')[0];
  if (!['localhost', '127.0.0.1', '[::1]'].includes(host)) { res.writeHead(403); return res.end(); }
  if (url.pathname === '/events') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.write(`data: ${JSON.stringify({ type: 'snapshot', sessions: [...sessions.values()].filter(s => s.events.length && Date.now() - s.lastTs < ACTIVE_MS).map(s => ({ ...sessionView(s), events: s.events.slice(-40) })), toolCountToday })}\n\n`);
    clients.add(res);
    req.on('close', () => clients.delete(res));
    return;
  }
  if (url.pathname === '/meta') return json(res, { title: CFG.title || null, lang: CFG.lang || null, topics: topicsList(), folderNames: CFG.folderNames || {}, relay: !!CFG.relay, relayTip: (CFG.relay && CFG.relay.tip) || null, userName: CFG.userName || null });
  if (url.pathname === '/chat') {
    const sid = url.searchParams.get('sid') || '';
    if (!/^[0-9a-f-]{36}$/.test(sid)) { res.writeHead(400); return res.end(); }
    const app = ccd.get(sid), s = sessions.get(sid);
    return json(res, { sid, localId: app ? app.localId : null, title: app ? app.title : (s && s.title) || null, messages: chatOf(sid), sent: sentFor(sid), waste: s ? { toolN: s.toolN, wasteN: s.wasteN, top: sessionView(s).wasteTop } : null });
  }
  if (url.pathname === '/send' && req.method === 'POST') {
    if (!CFG.relay) { res.writeHead(404); return res.end(); }
    let body = '';
    req.on('data', c => { body += c; if (body.length > 20000) req.destroy(); });
    req.on('end', () => {
      let d; try { d = JSON.parse(body); } catch { res.writeHead(400); return res.end(); }
      const app = ccd.get(d.sid || '');
      const text = String(d.text || '').trim().slice(0, 4000);
      if (!app || !text) { res.writeHead(400); return res.end('no target'); }
      const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      fs.appendFileSync(path.join(CFG.relay.dir || ROOT, 'inbox.jsonl'), JSON.stringify({ id, sid: d.sid, localId: app.localId, title: app.title, text, ts: Date.now() }) + '\n');
      json(res, { id });
    });
    return;
  }
  if (url.pathname === '/docs') return json(res, docs());
  if (url.pathname === '/memories') return json(res, memories());
  if (url.pathname === '/mem') { const b = memBody(url.searchParams.get('id') || ''); return b == null ? json(res, { error: 'not found' }, 404) : json(res, { body: b }); }
  const p = url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname);
  const fp = p.startsWith('/three/') ? path.join(ROOT, 'node_modules', 'three', p.slice(7)) : path.join(ROOT, 'public', p);
  if (!path.resolve(fp).startsWith(ROOT + path.sep)) { res.writeHead(403); return res.end(); }
  fs.readFile(fp, (err, buf) => {
    if (err) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(fp)] || 'application/octet-stream' });
    res.end(buf);
  });
}).listen(PORT, '127.0.0.1', () => {
  console.log(`Claude Code Starmap → http://localhost:${PORT}`);
  console.log(`watching ${workspaces.length} workspace(s): ${workspaces.map(w => w.name).join(', ') || '(none yet — run Claude Code somewhere first)'}`);
});

scan();
setInterval(scan, 1000);
setInterval(() => { const n = workspaces.length; loadWorkspaces(); if (workspaces.length !== n) docsCache = null; }, 60000);
setInterval(() => broadcast({ type: 'tick', now: Date.now(), toolCountToday }), 5000);
