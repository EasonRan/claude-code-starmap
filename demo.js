// Demo mode: builds a fake ~/.claude in a temp folder, keeps writing fake agent activity into it,
// and starts the starmap on top of it. Nothing touches your real ~/.claude.
//   npm run demo   →  http://localhost:4321
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');

const BASE = path.join(os.tmpdir(), 'claude-code-starmap-demo');
const HOME = path.join(BASE, 'home');
const WORK = path.join(BASE, 'work');
fs.rmSync(BASE, { recursive: true, force: true });

// ---- fake workspaces with files ----
const REPOS = {
  'shop-web': ['src/App.tsx', 'src/pages/Checkout.tsx', 'src/pages/Cart.tsx', 'src/pages/Product.tsx', 'src/components/Button.tsx', 'src/components/PriceTag.tsx', 'src/hooks/useCart.ts', 'src/api/client.ts', 'src/api/orders.ts', 'src/styles/theme.css', 'docs/architecture.md', 'docs/lessons.md', 'README.md', 'CLAUDE.md', 'package.json', 'tests/checkout.test.ts', 'tests/cart.test.ts'],
  'payments-api': ['server/index.ts', 'server/routes/charge.ts', 'server/routes/refund.ts', 'server/db/schema.sql', 'server/db/migrate.ts', 'server/stripe.ts', 'server/auth.ts', 'notes/postmortem-0912.md', 'notes/retro.md', 'README.md', 'CLAUDE.md', 'tests/charge.test.ts'],
  'data-notebooks': ['etl/load.py', 'etl/clean.py', 'etl/join.py', 'reports/weekly.py', 'reports/churn.py', 'docs/metrics.md', 'README.md'],
};
for (const [repo, files] of Object.entries(REPOS)) {
  for (const f of files) {
    const p = path.join(WORK, repo, f);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, '// demo\n');
  }
  // extra filler files so clusters look alive
  for (let i = 0; i < 120; i++) {
    const p = path.join(WORK, repo, ['lib', 'utils', 'modules', 'assets'][i % 4], `part${i}.ts`);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, '');
  }
}
const projDir = repo => path.join(HOME, '.claude', 'projects', path.join(WORK, repo).replace(/[^a-zA-Z0-9]/g, '-'));

// ---- fake memory with [[links]] ----
const MEM = [
  ['prefer-small-prs', 'Keep PRs under 300 lines; split refactors from features', ['tests-before-merge', 'review-checklist']],
  ['tests-before-merge', 'Run the full test suite before every merge', ['prefer-small-prs', 'flaky-checkout-test']],
  ['flaky-checkout-test', 'checkout.test.ts is flaky on CI: retry once, then investigate', ['tests-before-merge']],
  ['review-checklist', 'Review: types, error paths, logs, migrations', ['prefer-small-prs', 'migrations-are-forever']],
  ['migrations-are-forever', 'Never edit a shipped migration; add a new one', ['review-checklist', 'stripe-idempotency']],
  ['stripe-idempotency', 'Always send an idempotency key on charges', ['migrations-are-forever', 'refund-rules']],
  ['refund-rules', 'Refunds over $500 need a second approval', ['stripe-idempotency']],
  ['user-likes-short-answers', 'User prefers short, direct answers', ['review-checklist']],
  ['metrics-definitions', 'Weekly active = 1+ order in 7 days', ['churn-report']],
  ['churn-report', 'Churn report runs Mondays from reports/churn.py', ['metrics-definitions']],
];
const memDir = path.join(projDir('shop-web'), 'memory');
fs.mkdirSync(memDir, { recursive: true });
for (const [id, desc, links] of MEM) fs.writeFileSync(path.join(memDir, id + '.md'), `---\nname: ${id}\ndescription: ${desc}\nmetadata:\n  type: feedback\n---\n\n${desc}.\n\nRelated: ${links.map(l => `[[${l}]]`).join(' ')}\n`);

// ---- sessions ----
const uuid = () => 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, () => (Math.random() * 16 | 0).toString(16));
function mkSession(repo, title, agents = []) {
  const dir = projDir(repo); fs.mkdirSync(dir, { recursive: true });
  const sid = uuid();
  const file = path.join(dir, sid + '.jsonl');
  const s = { repo, sid, file, cwd: path.join(WORK, repo), subs: [] };
  write(s, { type: 'custom-title', customTitle: title });
  write(s, { type: 'user', message: { role: 'user', content: title } });
  for (const a of agents) {
    const aid = 'agent-' + uuid().slice(0, 8);
    const sd = path.join(dir, sid, 'subagents'); fs.mkdirSync(sd, { recursive: true });
    fs.writeFileSync(path.join(sd, aid + '.meta.json'), JSON.stringify({ description: a }));
    s.subs.push({ ...s, file: path.join(sd, aid + '.jsonl'), title: a });
    fs.writeFileSync(path.join(sd, aid + '.jsonl'), '');
  }
  return s;
}
function write(s, obj) {
  fs.appendFileSync(s.file, JSON.stringify({ ...obj, cwd: s.cwd, sessionId: s.sid, timestamp: new Date().toISOString() }) + '\n');
}
const SESS = [
  mkSession('shop-web', 'Fix checkout total rounding', ['Search all price formatting']),
  mkSession('payments-api', 'Add refund endpoint', ['Write refund tests']),
  mkSession('data-notebooks', 'Weekly churn report'),
];

// ---- activity loop ----
const pick = a => a[Math.random() * a.length | 0];
const memPath = id => path.join(memDir, id + '.md');
function step(s) {
  const files = REPOS[s.repo];
  const f = path.join(s.cwd, pick(files));
  const roll = Math.random();
  let name, input;
  if (roll < 0.08) { name = 'Read'; input = { file_path: memPath(pick(MEM)[0]) }; }
  else if (roll < 0.36) { name = 'Read'; input = { file_path: s.last && Math.random() < 0.12 ? s.last : f }; }  // some re-reads → waste
  else if (roll < 0.52) { name = 'Edit'; input = { file_path: f, old_string: 'a', new_string: 'b' }; }
  else if (roll < 0.68) { name = 'Bash'; input = { command: pick(['npm test', 'git status', 'npm run build', 'npm run lint', 'git diff --stat', 'pytest -q', 'npm test -- cart', 'sleep 5 && npm test']), description: pick(['Run tests', 'Check status', 'Build', 'Run tests again']) }; }
  else if (roll < 0.82) { name = 'Grep'; input = { pattern: pick(['formatPrice', 'refund', 'TODO', 'churn', 'roundTo', 'idempotency', 'weekly_active', 'Checkout']), path: s.cwd }; }
  else if (roll < 0.9) { name = 'WebSearch'; input = { query: pick(['stripe refund api idempotency', 'pandas merge on date', 'react number rounding']) }; }
  else { name = 'TodoWrite'; input = { todos: [] }; }
  if (name === 'Read') s.last = input.file_path;
  const id = 'toolu_' + uuid().replace(/-/g, '').slice(0, 20);
  if (Math.random() < 0.3) write(s, { type: 'assistant', message: { role: 'assistant', content: [{ type: 'thinking', thinking: '' }] } });
  write(s, { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } });
  const err = Math.random() < 0.06;
  setTimeout(() => write(s, { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, is_error: err, content: 'x'.repeat(Math.random() * 4000 | 0) }] } }), 400 + Math.random() * 2600);
}
function loop(s, min, max) { step(s); setTimeout(() => loop(s, min, max), min + Math.random() * (max - min)); }
SESS.forEach((s, i) => { loop(s, 1200 + i * 500, 3200 + i * 900); s.subs.forEach(a => loop(a, 1500, 4000)); });
setInterval(() => { const s = pick(SESS); write(s, { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: pick(['Found the rounding bug in PriceTag.', 'Tests pass now.', 'Refund route is wired up.', 'Report looks right, checking totals.']) }] } }); }, 9000);

// ---- start the starmap on top of the fake home ----
const srv = spawn(process.execPath, [path.join(__dirname, 'server.js')], { env: { ...process.env, HOME, USERPROFILE: HOME, STARMAP_CONFIG: 'none' }, stdio: 'inherit' });
const stop = () => { srv.kill(); fs.rmSync(BASE, { recursive: true, force: true }); process.exit(0); };
process.on('SIGINT', stop); process.on('SIGTERM', stop);
console.log('demo data in', BASE, '(deleted on exit)');
