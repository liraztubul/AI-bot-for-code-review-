// Local folder upload: validation, POST /upload-folder, viewer routes, reviews, schema, delete, client parity.
// Offline: MOCK_AI, in-memory Project / UploadedFolder / Message, stubbed auth and GitHub, loopback port.
const { S, SERVER, quietLogs } = require('./helpers/offline');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

process.env.MOCK_AI = '1';

const KB200 = 200 * 1024;
const MB5 = 5 * 1024 * 1024;
const ERR_DATA = 'The folder data is missing or not valid.';
const ERR_PATH = 'The folder contains an invalid file path.';
const ERR_EMPTY = 'No reviewable code files found in this folder.';
const ERR_BIG = 'The folder is too large to upload.';
const ERR_GONE = 'The uploaded code was not found. Upload the folder again.';

/* ---------- in-memory models ---------- */

const clone = (v) => JSON.parse(JSON.stringify(v));
const query = (value) => ({
  lean() { return this; }, select() { return this; },
  exec: () => Promise.resolve(value),
  then: (ok, fail) => Promise.resolve(value).then(ok, fail)
});

let nextId = 0;
const newId = () => (++nextId).toString(16).padStart(24, '0');
const failSave = { Project: false, UploadedFolder: false };

function memoryModel(name) {
  const store = new Map();
  const matches = (doc, filter = {}) => Object.entries(filter).every(([k, v]) => String(doc[k]) === String(v));
  const all = (filter) => [...store.values()].filter(d => matches(d, filter));
  const remove = (doc) => { if (doc) store.delete(String(doc._id)); return doc || null; };
  class Model {
    constructor(data = {}) { Object.assign(this, { _id: newId() }, data); }
    async save() {
      if (failSave[name]) throw new Error(`${name} save failed (test)`);
      store.set(String(this._id), this);
      return this;
    }
    async deleteOne() { remove(this); return { deletedCount: 1 }; }
    static create(data) { return new Model(data).save(); }
    static findById(id) { return query(store.get(String(id)) || null); }
    static findOne(filter) { return query(all(filter)[0] || null); }
    static exists(filter) { const d = all(filter)[0]; return query(d ? { _id: d._id } : null); }
    static findByIdAndDelete(id) { return query(remove(store.get(String(id)))); }
    static findOneAndDelete(filter) { return query(remove(all(filter)[0])); }
    static deleteOne(filter) { const d = remove(all(filter)[0]); return query({ deletedCount: d ? 1 : 0 }); }
    static deleteMany(filter) { const ds = all(filter); ds.forEach(remove); return query({ deletedCount: ds.length }); }
  }
  Model.store = store;
  return Model;
}

const Projects = memoryModel('Project');
const Folders = memoryModel('UploadedFolder');
const Messages = memoryModel('Message');

const stubModule = (rel, exports) => {
  const file = S(rel);
  require.cache[file] = { id: file, filename: file, loaded: true, exports };
};

// The real schemas are captured before the stubs replace them (no database connection needed).
const RealProject = require(S('models/Project.js'));
const hasFolderModel = fs.existsSync(S('models/UploadedFolder.js'));
const RealFolder = hasFolderModel ? require(S('models/UploadedFolder.js')) : null;

stubModule('models/Project.js', Projects);
stubModule('models/Message.js', Messages);
if (hasFolderModel) stubModule('models/UploadedFolder.js', Folders);
stubModule('middleware/auth.js', {
  protectLecturerRoute: [(req, res, next) => (req.headers['x-lecturer'] ? next() : res.status(401).json({ error: 'Unauthorized' }))]
});

/* ---------- GitHub stub (installed before any service destructures it) ---------- */

const gh = require(S('services/github.js'));
const ghCalls = [];
let ghTree = [];
gh.getRepoContext = async (url) => { ghCalls.push(`context ${url}`); const info = gh.parseGithubUrl(url); return info && { ...info, branch: info.branch || 'main' }; };
gh.fetchRepoTree = async () => { ghCalls.push('tree'); return ghTree; };
gh.githubFetch = async (url) => {
  ghCalls.push(`fetch ${url}`);
  return { ok: true, headers: { get: () => 'text/plain; charset=utf-8' }, text: async () => `content of ${url}` };
};

// Lazy: each test fails on its own while services/projectSource.js does not exist.
const source = () => require(S('services/projectSource.js'));
const validate = async (payload) => source().validateFolderUpload(payload);

/* ---------- app ---------- */

const emitted = [];
const io = { to: (room) => ({ emit: (event, data) => emitted.push({ room, event, data }) }) };
let server, base, logs, ipCounter = 0;

test.before(async () => {
  logs = quietLogs();
  const express = require(require.resolve('express', { paths: [SERVER] }));
  const app = express();
  app.set('trust proxy', true); // lets each request pick its own IP, so rate limits do not leak between tests
  app.set('io', io);
  app.use(express.json());
  for (const r of ['routes/projects.js', 'routes/github.js', 'routes/analysis.js']) app.use('/api/projects', require(S(r)));
  server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = `http://127.0.0.1:${server.address().port}/api/projects`;
});
test.after(async () => {
  logs.restore();
  delete process.env.MOCK_AI;
  await new Promise(r => { server.close(r); server.closeAllConnections(); });
});
test.beforeEach(() => {
  for (const m of [Projects, Folders, Messages]) m.store.clear();
  emitted.length = 0; ghCalls.length = 0; ghTree = [];
  failSave.Project = false; failSave.UploadedFolder = false;
  require(S('services/reviewGuard.js')).resetGuard();
});

async function request(url, { method = 'GET', body, headers = {}, ip } = {}) {
  const n = ++ipCounter;
  const r = await fetch(`${base}${url}`, { method, body, headers: { 'X-Forwarded-For': ip || `10.0.${n >> 8}.${n & 255}`, ...headers } });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: r.status, body: json, text, type: r.headers.get('content-type') || '' };
}
const uploadRaw = (value, opts = {}, field = 'folder') => {
  const form = new FormData();
  form.append(field, value);
  return request('/upload-folder', { method: 'POST', body: form, ...opts });
};
const upload = (payload, opts) => uploadRaw(JSON.stringify(payload), opts);
const postJson = (url, body) => request(url, { method: 'POST', body: body && JSON.stringify(body), headers: body ? { 'Content-Type': 'application/json' } : {} });

/* ---------- data ---------- */

const file = (p, content = 'const a = 1;\n') => ({ path: p, content });
const payload = (files, extra = {}) => ({ folderName: 'my-app', files, skippedFiles: [], ...extra });
const paths = (list) => list.map(f => f.path);
const byPath = (list) => [...list].sort((a, b) => (a.path < b.path ? -1 : 1));
const num = (i) => String(i).padStart(3, '0');
const codeLines = Array.from({ length: 30 }, (_, i) => `code ${i}`).join('\n');

async function seedFolder(files, skippedFiles = [], extra = {}) {
  const project = await new Projects({ source: 'folder', folderName: 'my-app', analysisResults: [], ...extra }).save();
  await new Folders({ projectId: project._id, files, skippedFiles }).save();
  return project;
}
const seedGithub = (url) => new Projects({ githubUrl: url, analysisResults: [] }).save(); // no "source": an old record

/* ---------- validateFolderUpload ---------- */

test('validate: a valid folder returns folderName, files and skippedFiles', async () => {
  const r = await validate(payload([file('src/app.js', 'x'), file('package.json', '{}'), file('empty.py', '')]));
  assert.strictEqual(r.error, undefined);
  assert.strictEqual(r.folderName, 'my-app');
  assert.deepStrictEqual(byPath(r.files).map(f => [f.path, f.content]), [['empty.py', ''], ['package.json', '{}'], ['src/app.js', 'x']]);
  assert.deepStrictEqual(r.skippedFiles, []);
});

test('validate: skippedFiles may be absent; folderName is trimmed; 255 characters is allowed', async () => {
  const r = await validate({ folderName: '  my-app  ', files: [file('a.js')] });
  assert.strictEqual(r.folderName, 'my-app');
  assert.deepStrictEqual(r.skippedFiles, []);
  assert.strictEqual((await validate(payload([file('a.js')], { folderName: 'n'.repeat(255) }))).folderName.length, 255);
});

const badData = {
  'no payload': undefined,
  'null payload': null,
  'a string payload': 'nope',
  'missing folderName': { files: [file('a.js')] },
  'folderName not a string': payload([file('a.js')], { folderName: 5 }),
  'blank folderName': payload([file('a.js')], { folderName: '   ' }),
  'folderName of 256 characters': payload([file('a.js')], { folderName: 'n'.repeat(256) }),
  'files missing': { folderName: 'x' },
  'files not an array': payload({ path: 'a.js', content: '' }),
  'null item': payload([null]),
  'item without path': payload([{ content: 'x' }]),
  'item without content': payload([{ path: 'a.js' }]),
  'content not a string': payload([{ path: 'a.js', content: 7 }]),
  'path not a string': payload([{ path: 7, content: '' }]),
  'skippedFiles not an array': payload([file('a.js')], { skippedFiles: 'b.js' }),
  'skippedFiles item null': payload([file('a.js')], { skippedFiles: [null] }),
  'skippedFiles item without path': payload([file('a.js')], { skippedFiles: [{ reason: 'file_limit' }] }),
  'skippedFiles unknown reason': payload([file('a.js')], { skippedFiles: [{ path: 'b.js', reason: 'download_failed' }] })
};
for (const [name, value] of Object.entries(badData)) {
  test(`validate 400 (data): ${name}`, async () => {
    assert.deepStrictEqual(await validate(value), { status: 400, error: ERR_DATA });
  });
}

const badPaths = {
  empty: '', absolute: '/a.js', 'drive letter': 'C:/a.js', backslash: 'src\\a.js', 'double slash': 'src//a.js',
  'trailing slash': 'src/a.js/', 'dot part': 'src/./a.js', 'leading dot part': './a.js', 'dot-dot part': 'src/../a.js',
  'leading dot-dot': '../a.js', 'over 1024 characters': 'a'.repeat(1022) + '.js'
};
for (const [name, p] of Object.entries(badPaths)) {
  test(`validate 400 (path): ${name}`, async () => {
    assert.deepStrictEqual(await validate(payload([file('ok.js'), file(p)])), { status: 400, error: ERR_PATH });
  });
}

test('validate 400 (path): duplicated paths', async () => {
  assert.deepStrictEqual(await validate(payload([file('a.js', '1'), file('a.js', '2')])), { status: 400, error: ERR_PATH });
});

test('validate: a path of exactly 1024 characters and names containing dots are allowed', async () => {
  const r = await validate(payload([file('a'.repeat(1021) + '.js'), file('.eslintrc.js'), file('src/a..b.js')]));
  assert.strictEqual(r.error, undefined);
  assert.strictEqual(r.files.length, 3);
});

test('validate 400 (nothing to review): empty list, or only files the filter drops', async () => {
  assert.deepStrictEqual(await validate(payload([])), { status: 400, error: ERR_EMPTY });
  assert.deepStrictEqual(await validate(payload([file('README.md'), file('node_modules/a.js'), file('yarn.lock')])), { status: 400, error: ERR_EMPTY });
});

test('validate 400 (nothing to review): every code file is over the size limit', async () => {
  assert.deepStrictEqual(await validate(payload([file('big.js', 'a'.repeat(KB200 + 1))])), { status: 400, error: ERR_EMPTY });
});

test('validate: the filter is applied again and dropped files are not reported', async () => {
  const dropped = ['README.md', 'logo.png', 'node_modules/x/i.js', 'a/node_modules/i.js', '.git/hook.js', 'dist/a.js', 'build/a.js',
    'package-lock.json', 'pnpm-lock.yaml', 'a.min.js', 'a.js.map', 'data.json'];
  const r = await validate(payload([...dropped.map(p => file(p)), file('src/app.js'), file('web/package.json', '{}')]));
  assert.deepStrictEqual(paths(r.files).sort(), ['src/app.js', 'web/package.json']);
  assert.deepStrictEqual(r.skippedFiles, []);
});

test('validate: exactly 200 KB per file is kept, one byte more is file_too_large', async () => {
  const r = await validate(payload([file('ok.js', 'a'.repeat(KB200)), file('big.js', 'a'.repeat(KB200 + 1))]));
  assert.deepStrictEqual(paths(r.files), ['ok.js']);
  assert.deepStrictEqual(r.skippedFiles, [{ path: 'big.js', reason: 'file_too_large' }]);
});

test('validate: sizes are UTF-8 bytes, not characters', async () => {
  const twoByte = '\u00e9'; // 2 bytes in UTF-8
  const r = await validate(payload([file('ok.js', twoByte.repeat(KB200 / 2)), file('big.js', twoByte.repeat(KB200 / 2) + 'a')]));
  assert.deepStrictEqual(paths(r.files), ['ok.js']);
  assert.deepStrictEqual(r.skippedFiles, [{ path: 'big.js', reason: 'file_too_large' }]);
});

test('validate: 5 MB total - a file that does not fit is skipped, a later one that fits exactly is taken', async () => {
  const full = 'a'.repeat(KB200);
  const rest = MB5 - 25 * KB200;
  const files = [
    file('h.js', 'a'.repeat(rest)), file('g.js', 'a'.repeat(rest + 1)), file('i.js', 'a'),
    ...Array.from({ length: 25 }, (_, i) => file(`f${num(i)}.js`, full))
  ];
  const r = await validate(payload(files));
  assert.deepStrictEqual(paths(r.files), [...Array.from({ length: 25 }, (_, i) => `f${num(i)}.js`), 'h.js']);
  assert.strictEqual(r.files.reduce((s, f) => s + Buffer.byteLength(f.content), 0), MB5);
  assert.deepStrictEqual(byPath(r.skippedFiles), [{ path: 'g.js', reason: 'file_too_large' }, { path: 'i.js', reason: 'file_too_large' }]);
});

test('validate: 300 files are kept; the lowest-priority file beyond that is file_limit', async () => {
  const js = Array.from({ length: 300 }, (_, i) => file(`f${num(i)}.js`, 'x'));
  const exact = await validate(payload(js));
  assert.strictEqual(exact.files.length, 300);
  assert.deepStrictEqual(exact.skippedFiles, []);
  const over = await validate(payload([file('a.css', 'x'), ...js]));
  assert.strictEqual(over.files.length, 300);
  assert.deepStrictEqual(over.skippedFiles, [{ path: 'a.css', reason: 'file_limit' }]);
});

test('validate: a too-large file does not count toward the 300', async () => {
  const js = Array.from({ length: 300 }, (_, i) => file(`f${num(i)}.js`, 'x'));
  const r = await validate(payload([file('a.js', 'a'.repeat(KB200 + 1)), ...js]));
  assert.strictEqual(r.files.length, 300);
  assert.deepStrictEqual(r.skippedFiles, [{ path: 'a.js', reason: 'file_too_large' }]);
});

test('validate: skippedFiles reported by the browser are merged with the server\'s', async () => {
  const fromBrowser = [{ path: 'huge.js', reason: 'file_too_large' }, { path: 'late.css', reason: 'file_limit' }];
  const r = await validate(payload([file('a.js'), file('big.js', 'a'.repeat(KB200 + 1))], { skippedFiles: fromBrowser }));
  assert.deepStrictEqual(byPath(r.skippedFiles), byPath([...fromBrowser, { path: 'big.js', reason: 'file_too_large' }]));
});

/* ---------- POST /upload-folder ---------- */

test('POST /upload-folder -> 201, project and code saved separately, lecturers notified (body over 100 KB)', async () => {
  const big = 'a'.repeat(150 * 1024);
  const skipped = [{ path: 'huge.js', reason: 'file_too_large' }];
  const r = await upload(payload([file('src/app.js', big), file('README.md')], { skippedFiles: skipped }));
  assert.strictEqual(r.status, 201, r.text.slice(0, 200));
  assert.strictEqual(r.body.message, 'Folder uploaded successfully');
  assert.strictEqual(Projects.store.size, 1);
  const project = Projects.store.get(String(r.body.projectId));
  assert.strictEqual(project.source, 'folder');
  assert.strictEqual(project.folderName, 'my-app');
  assert.strictEqual(project.githubUrl, undefined);
  assert.strictEqual(project.files, undefined, 'code is not stored on the Project');
  assert.strictEqual(Folders.store.size, 1);
  const [folder] = Folders.store.values();
  assert.strictEqual(String(folder.projectId), String(r.body.projectId));
  assert.deepStrictEqual(clone(folder.files).map(f => [f.path, f.content]), [['src/app.js', big]]);
  assert.deepStrictEqual(clone(folder.skippedFiles).map(s => [s.path, s.reason]), [['huge.js', 'file_too_large']]);
  assert.deepStrictEqual(emitted.map(e => `${e.room}:${e.event}`), ['lecturers:projectCreated']);
  assert.strictEqual(String(emitted[0].data._id), String(r.body.projectId));
  assert.strictEqual(emitted[0].data.files, undefined);
});

test('POST /upload-folder accepts a folder over 1 MB', async () => {
  const r = await upload(payload(Array.from({ length: 10 }, (_, i) => file(`f${i}.js`, 'a'.repeat(KB200)))));
  assert.strictEqual(r.status, 201, r.text.slice(0, 200));
  assert.strictEqual([...Folders.store.values()][0].files.length, 10);
});

const badUploads = {
  'no "folder" field': [() => uploadRaw('x', {}, 'other'), ERR_DATA],
  'a JSON body instead of multipart': [() => postJson('/upload-folder', payload([file('a.js')])), ERR_DATA],
  'bad JSON': [() => uploadRaw('{not json'), ERR_DATA],
  'JSON null': [() => uploadRaw('null'), ERR_DATA],
  'an unsafe path': [() => upload(payload([file('../a.js')])), ERR_PATH],
  'no code files': [() => upload(payload([file('README.md')])), ERR_EMPTY]
};
for (const [name, [send, message]] of Object.entries(badUploads)) {
  test(`POST /upload-folder 400: ${name}; nothing is saved`, async () => {
    const r = await send();
    assert.strictEqual(r.status, 400, r.text.slice(0, 200));
    assert.strictEqual(r.body.error, message);
    assert.strictEqual(Projects.store.size, 0);
    assert.strictEqual(Folders.store.size, 0);
    assert.strictEqual(emitted.length, 0);
  });
}

test('POST /upload-folder 413: a field over 12 MB', async () => {
  const r = await uploadRaw('a'.repeat(12 * 1024 * 1024 + 1));
  assert.strictEqual(r.status, 413, r.text.slice(0, 200));
  assert.strictEqual(r.body.error, ERR_BIG);
  assert.strictEqual(Projects.store.size, 0);
});

test('POST /upload-folder: if storing the code fails, the new Project is removed and no event is sent', async () => {
  failSave.UploadedFolder = true;
  const r = await upload(payload([file('a.js')]));
  assert.ok(r.status >= 500, `status ${r.status}`);
  assert.ok(r.body && r.body.error);
  assert.strictEqual(Projects.store.size, 0);
  assert.strictEqual(Folders.store.size, 0);
  assert.strictEqual(emitted.length, 0);
});

test('POST /upload-folder 429: the 31st upload from one IP in the window', async () => {
  const opts = { ip: '10.9.9.9' };
  for (let i = 0; i < 30; i++) assert.strictEqual((await uploadRaw('bad', opts)).status, 400, `request ${i + 1}`);
  const r = await upload(payload([file('a.js')]), opts);
  assert.strictEqual(r.status, 429);
  assert.strictEqual(r.body.error, 'Too many uploads from this network. Please wait a few minutes and try again.');
  assert.strictEqual(Projects.store.size, 0);
});

/* ---------- loaders and viewer routes ---------- */

const viewerFiles = [file('src/lib/deep.js', 'deep'), file('index.html', '<p>\u05e9\u05dc\u05d5\u05dd</p>'), file('src/app.js', 'app'), file('package.json', '{}')];

test('loadFlatTree (folder): folders and files with byte sizes, parents before children', async () => {
  const project = await seedFolder(viewerFiles);
  const tree = await source().loadFlatTree(project);
  assert.deepStrictEqual(paths(tree).sort(), ['index.html', 'package.json', 'src', 'src/app.js', 'src/lib', 'src/lib/deep.js']);
  for (const item of tree) {
    const stored = viewerFiles.find(f => f.path === item.path);
    assert.strictEqual(item.type, stored ? 'blob' : 'tree', item.path);
    if (stored) assert.strictEqual(item.size, Buffer.byteLength(stored.content), item.path);
  }
  const at = (p) => paths(tree).indexOf(p);
  assert.ok(at('src') < at('src/app.js') && at('src') < at('src/lib') && at('src/lib') < at('src/lib/deep.js'), paths(tree).join());
  assert.strictEqual(ghCalls.length, 0);
});

test('GET tree (folder project) -> nested tree, no GitHub call', async () => {
  const project = await seedFolder(viewerFiles);
  const r = await request(`/${project._id}/github/tree`);
  assert.strictEqual(r.status, 200, r.text.slice(0, 200));
  const shape = (nodes) => [...nodes].sort((a, b) => (a.name < b.name ? -1 : 1))
    .map(n => (n.type === 'folder' ? { name: n.name, path: n.path, children: shape(n.children) } : { name: n.name, path: n.path }));
  assert.deepStrictEqual(shape(r.body), [
    { name: 'index.html', path: 'index.html' },
    { name: 'package.json', path: 'package.json' },
    { name: 'src', path: 'src', children: [
      { name: 'app.js', path: 'src/app.js' },
      { name: 'lib', path: 'src/lib', children: [{ name: 'deep.js', path: 'src/lib/deep.js' }] }
    ] }
  ]);
  assert.strictEqual(ghCalls.length, 0);
});

test('GET file (folder project) -> stored content as text/plain', async () => {
  const project = await seedFolder(viewerFiles);
  for (const f of viewerFiles) {
    const r = await request(`/${project._id}/github/file?path=${encodeURIComponent(f.path)}`);
    assert.strictEqual(r.status, 200, f.path);
    assert.ok(r.type.startsWith('text/plain'), `${f.path}: ${r.type}`);
    assert.strictEqual(r.text, f.content);
  }
  assert.strictEqual(ghCalls.length, 0);
});

test('GET file (folder project): a missing file, a folder path or another project\'s file -> 404', async () => {
  const project = await seedFolder(viewerFiles);
  await seedFolder([file('secret.js', 'secret')]);
  for (const p of ['nope.js', 'src', 'secret.js', '../secret.js']) {
    const r = await request(`/${project._id}/github/file?path=${encodeURIComponent(p)}`);
    assert.strictEqual(r.status, 404, p);
    assert.strictEqual(r.body.error, 'Failed to fetch file content', p);
  }
});

test('folder project whose stored code is missing -> 404 on tree, file and analyze', async () => {
  const project = await new Projects({ source: 'folder', folderName: 'my-app', analysisResults: [] }).save();
  for (const send of [
    () => request(`/${project._id}/github/tree`),
    () => request(`/${project._id}/github/file?path=a.js`),
    () => postJson(`/${project._id}/analyze`)
  ]) {
    const r = await send();
    assert.strictEqual(r.status, 404);
    assert.strictEqual(r.body.error, ERR_GONE);
  }
  assert.strictEqual(ghCalls.length, 0);
});

test('GitHub project (no "source" field) still works through tree and file, with a subpath', async () => {
  const project = await seedGithub('https://github.com/a/b/tree/dev/pkg/app');
  ghTree = [
    { type: 'tree', path: 'pkg' }, { type: 'tree', path: 'pkg/app' }, { type: 'tree', path: 'pkg/app/src' },
    { type: 'blob', path: 'pkg/app/src/x.js', size: 3 }, { type: 'blob', path: 'outside.js', size: 1 }
  ];
  const tree = await request(`/${project._id}/github/tree`);
  assert.strictEqual(tree.status, 200);
  assert.deepStrictEqual(tree.body, [{ name: 'src', path: 'src', type: 'folder', children: [{ name: 'x.js', path: 'src/x.js', type: 'file', size: 3 }] }]);
  const got = await request(`/${project._id}/github/file?path=src/x.js`);
  assert.strictEqual(got.status, 200);
  assert.strictEqual(got.text, 'content of https://raw.githubusercontent.com/a/b/dev/pkg/app/src/x.js');
});

test('loadReviewFiles (folder): at most 100 files; the rest and the upload-time skips are reported', async () => {
  const files = [file('z.css', 'x'), ...Array.from({ length: 100 }, (_, i) => file(`f${num(i)}.js`, 'x'))];
  const atUpload = [{ path: 'huge.js', reason: 'file_too_large' }];
  const project = await seedFolder(files, atUpload);
  const r = await source().loadReviewFiles(project);
  assert.strictEqual(r.codeFiles.length, 100);
  assert.deepStrictEqual(r.codeFiles[0], { path: 'f000.js', content: 'x' });
  assert.deepStrictEqual(byPath(r.skippedFiles), [...atUpload, { path: 'z.css', reason: 'file_limit' }]);
  assert.strictEqual(ghCalls.length, 0);
});

/* ---------- reviews on a folder project ---------- */

test('/analyze and /second-review on a folder project (MOCK_AI): no GitHub call, skippedFiles in argumentLog', async () => {
  const skipped = [{ path: 'huge.js', reason: 'file_too_large' }];
  const project = await seedFolder([file('src/app.js', codeLines), file('src/util.js', codeLines)], skipped);
  const first = await postJson(`/${project._id}/analyze`);
  assert.strictEqual(first.status, 200, first.text.slice(0, 200));
  assert.strictEqual(first.body.analysisResults.length, 13);
  assert.strictEqual(first.body.argumentLog.filesIncluded, 2);
  assert.deepStrictEqual(first.body.argumentLog.skippedFiles, skipped);
  assert.strictEqual(first.body.argumentLog.filesTotal, 3);
  const second = await postJson(`/${project._id}/second-review`, { general: 'Out of scope.' });
  assert.strictEqual(second.status, 200, second.text.slice(0, 200));
  assert.strictEqual(second.body.criteria.length, 13);
  assert.strictEqual(second.body.meta.files, 2);
  assert.strictEqual(ghCalls.length, 0, ghCalls.join(' | '));
});

/* ---------- schema, delete, client parity ---------- */

test('Project schema: source defaults to github; githubUrl is required only for github', () => {
  assert.strictEqual(new RealProject({ githubUrl: 'https://github.com/a/b' }).source, 'github');
  assert.ok(new RealProject({}).validateSync()?.errors.githubUrl, 'github project without a URL');
  assert.ok(new RealProject({ source: 'github' }).validateSync()?.errors.githubUrl);
  const folder = new RealProject({ source: 'folder', folderName: 'my-app' });
  assert.strictEqual(folder.validateSync(), undefined);
  assert.strictEqual(folder.folderName, 'my-app');
  assert.ok(new RealProject({ source: 'zip', githubUrl: 'https://github.com/a/b' }).validateSync()?.errors.source);
});

test('UploadedFolder schema: unique indexed projectId, files and skippedFiles', () => {
  assert.ok(RealFolder, 'models/UploadedFolder.js does not exist');
  const { schema } = RealFolder;
  assert.ok(schema.path('projectId').options.unique || schema.indexes().some(([k, o]) => k.projectId && o.unique));
  assert.ok(schema.path('files'));
  assert.ok(schema.path('skippedFiles'));
});

test('DELETE project: needs a lecturer, and removes only that project\'s uploaded code', async () => {
  const project = await seedFolder([file('a.js')]);
  const other = await seedFolder([file('b.js')]);
  const anonymous = await request(`/${project._id}`, { method: 'DELETE' });
  assert.strictEqual(anonymous.status, 401);
  assert.strictEqual(Folders.store.size, 2);
  const r = await request(`/${project._id}`, { method: 'DELETE', headers: { 'x-lecturer': '1' } });
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual([...Projects.store.keys()], [String(other._id)]);
  assert.deepStrictEqual([...Folders.store.values()].map(f => String(f.projectId)), [String(other._id)]);
});

test('client folderFiles.js has the same filter lists and limits as the server', async () => {
  const client = await import(pathToFileURL(path.join(SERVER, '..', 'client', 'src', 'utils', 'folderFiles.js')).href);
  const server = require(S('services/codeFiles.js'));
  for (const name of ['CODE_EXTENSIONS', 'SKIP_DIRS', 'LOCK_FILES']) {
    assert.deepStrictEqual([...client[name]].sort(), [...server[name]].sort(), name);
  }
  assert.ok([...client.SKIP_DIRS].includes('.git'));
  assert.deepStrictEqual([client.MAX_FILE_BYTES, client.MAX_FILES, client.MAX_TOTAL_BYTES], [KB200, 300, MB5]);
});

test('validate: a path used both as a file and as a folder -> 400', async () => {
  const files = [{ path: 'src/a.js', content: '1' }, { path: 'src/a.js/b.js', content: '2' }];
  assert.deepStrictEqual(await validate({ folderName: 'x', files }), { status: 400, error: ERR_PATH });
});

test('validate: the list of skipped files is bounded', async () => {
  const files = [{ path: 'a.js', content: '1' }];
  const skipped = (n, path = 'b.js') => Array.from({ length: n }, () => ({ path, reason: 'file_limit' }));
  assert.strictEqual((await validate({ folderName: 'x', files, skippedFiles: skipped(50000) })).error, undefined);
  const over = await validate({ folderName: 'x', files, skippedFiles: skipped(50001) }); // compare fields: a diff of 50,000 items is slow
  assert.strictEqual(over.status, 413);
  assert.strictEqual(over.error, 'The folder is too large to upload.');
  assert.deepStrictEqual(await validate({ folderName: 'x', files, skippedFiles: skipped(1, 'b'.repeat(1025)) }), { status: 400, error: ERR_DATA });
});

test('validate: thousands of very deep paths do not block the server', async () => {
  const deep = (levels) => Array.from({ length: 5000 }, (_, i) => ({ path: 'a/'.repeat(levels) + i + '.js', content: '1' }));
  const started = performance.now();
  assert.strictEqual((await validate({ folderName: 'x', files: deep(99) })).files.length, 300, '100 parts are allowed');
  assert.strictEqual((await validate({ folderName: 'x', files: deep(100) })).error, ERR_PATH);
  assert.strictEqual((await validate({ folderName: 'x', files: deep(500) })).error, ERR_PATH);
  assert.ok(performance.now() - started < 2000, 'took too long');
});
