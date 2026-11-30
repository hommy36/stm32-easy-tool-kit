const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
require('../out/i18n').setLanguage('en');
const fileApi = require('../out/build/fileApi');
const { BuildService, BuildCancelled } = require('../out/build/service');
const { repairForError } = require('../out/ui/presentation');

function selection(source, binary) {
  return { sourceDirectory: source, binaryDirectory: binary, configurePreset: 'Debug', configuration: 'Debug',
    generator: 'Ninja', cleanFirst: false, packageOnly: false, optimization: 'default' };
}
function tools(version) {
  return [{ id: 'cmake', version, root: process.cwd(), source: 'external', executables: { cmake: path.resolve('cmake.exe') } },
    { id: 'ninja', version: '1.12.1', root: process.cwd(), source: 'external', executables: { ninja: path.resolve('ninja.exe') } }];
}
function buildModel(source, binary) {
  return { sourceDirectory: source, binaryDirectory: binary, targets: [], cmakeInputFiles: [], cache: new Map(), indexToken: 'index-1.json:1:1' };
}

async function harness(t, options = {}) {
  const root = await fs.mkdtemp(path.resolve('.cache/build-cache-'));
  const source = path.join(root, 'project'), binary = path.join(source, 'build', 'Debug');
  await fs.mkdir(binary, { recursive: true });
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const home = typeof options.home === 'function' ? options.home({ root, source }) : options.home ?? path.join(root, 'elsewhere');
  await fs.writeFile(path.join(binary, 'CMakeCache.txt'),
    `CMAKE_HOME_DIRECTORY:INTERNAL=${home}\nCMAKE_GENERATOR:INTERNAL=Ninja\n`);
  const calls = [], logs = [], prompts = [];
  const original = fileApi.readBuildModel;
  fileApi.readBuildModel = async () => buildModel(source, binary);
  t.after(() => { fileApi.readBuildModel = original; });
  const service = new BuildService(tools(options.version ?? '3.31.8'), (_stream, text) => logs.push(text), () => {},
    async () => { throw new Error('unexpected runner use'); }, async () => [],
    async (stale, current) => { prompts.push([stale, current]); return options.confirm ?? true; });
  service.execute = async (_cwd, args) => { calls.push(args); return ''; };
  return { root, source, binary, calls, logs, prompts, service };
}

test('a cache from another source directory is rebuilt with --fresh after confirmation', async t => {
  const f = await harness(t);
  const model = await f.service.configure(selection(f.source, f.binary), new AbortController().signal);
  assert.equal(model.sourceDirectory, f.source);
  assert.deepEqual(f.prompts, [[path.join(f.root, 'elsewhere'), f.source]]);
  assert.equal(f.calls.length, 1);
  assert.ok(f.calls[0].includes('--fresh'));
  assert.match(f.logs.join(''), /reconfiguring the build directory/i);
});

test('declining the confirmation cancels without running CMake', async t => {
  const f = await harness(t, { confirm: false });
  await assert.rejects(f.service.configure(selection(f.source, f.binary), new AbortController().signal),
    error => error instanceof BuildCancelled);
  assert.equal(f.prompts.length, 1);
  assert.equal(f.calls.length, 0);
});

test('case and separator differences do not look like a foreign cache', async t => {
  const f = await harness(t, { home: ({ source }) => source.replace(/\\/g, '/').toUpperCase() });
  await f.service.configure(selection(f.source, f.binary), new AbortController().signal);
  assert.equal(f.prompts.length, 0);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].includes('--fresh'), false);
});

test('CMake older than 3.24 keeps the error instead of guessing', async t => {
  const f = await harness(t, { version: '3.20.0' });
  await assert.rejects(f.service.configure(selection(f.source, f.binary), new AbortController().signal), /Reconfigure the project/);
  assert.equal(f.prompts.length, 0);
  assert.equal(f.calls.length, 0);
});

test('build refuses a foreign cache and points at reconfiguring', async t => {
  const f = await harness(t);
  await assert.rejects(f.service.build(selection(f.source, f.binary), { id: 'app', name: 'app', configuration: 'Debug' },
    new AbortController().signal), /Reconfigure the project/);
  assert.equal(f.calls.length, 0);
});

test('the cache message offers the configure action', () => {
  assert.equal(repairForError('The build directory cache belongs to another source directory (D:/old). Reconfigure the project.'), 'setup');
  assert.equal(repairForError('构建目录的缓存属于另一个源码目录（D:/old），请重新配置工程'), 'setup');
});
