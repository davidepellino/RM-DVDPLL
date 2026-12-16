import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const dicomParser = require('dicom-parser');
const root = path.dirname(fileURLToPath(import.meta.url));
const dataRoot = path.join(root, 'data');
const command = process.argv[2];
async function walk(dir) {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  return (await Promise.all(entries.map(e => e.isDirectory() ? walk(path.join(dir, e.name)) : path.join(dir, e.name)))).flat();
}
if (command === 'import') {
  const source = process.argv[3];
  if (!source) throw new Error('Uso: npm run import -- <cartella DICOM>');
  await fs.mkdir(dataRoot, { recursive: true });
  let manifest;
  try { manifest = JSON.parse(await fs.readFile(path.join(dataRoot, 'manifest.json'), 'utf8')); }
  catch { manifest = { patient: {}, studies: [], series: [] }; }
  let added = 0;
  for (const file of await walk(path.resolve(source))) {
    const bytes = await fs.readFile(file);
    if (bytes.length < 132 || bytes.toString('ascii', 128, 132) !== 'DICM') continue;
    const ds = dicomParser.parseDicom(bytes);
    if (!ds.elements.x7fe00010) continue;
    const uid = ds.string('x0020000e');
    const studyUID = ds.string('x0020000d');
    const id = crypto.createHash('sha256').update(ds.string('x00080018') || bytes).digest('hex').slice(0, 24);
    if (manifest.series.some(s => s.files.some(f => f.id === id))) continue;
    const frames = Number(ds.string('x00280008') || 1);
    const rows = ds.uint16('x00280010'), columns = ds.uint16('x00280011');
    const bits = ds.uint16('x00280100');
    const syntax = ds.string('x00020010');
    const supported = ['1.2.840.10008.1.2', '1.2.840.10008.1.2.1'].includes(syntax) && [8, 16].includes(bits) && ds.uint16('x00280002') === 1;
    if (supported && ds.elements.x7fe00010.length < rows * columns * frames * bits / 8) throw new Error('Dati pixel incompleti: ' + path.basename(file));
    manifest.patient = { name: (ds.string('x00100010') || 'Paziente').replace(/\^/g, ' '), birthDate: ds.string('x00100030') || '' };
    if (!manifest.studies.some(s => s.uid === studyUID)) manifest.studies.push({ uid: studyUID, description: ds.string('x00081030') || 'Esame DICOM', date: ds.string('x00080020') || '' });
    let series = manifest.series.find(s => s.uid === uid);
    if (!series) {
      series = { uid, studyUID, number: Number(ds.string('x00200011') || 0), description: ds.string('x0008103e') || 'Serie', modality: ds.string('x00080060') || '', files: [] };
      manifest.series.push(series);
    }
    await fs.copyFile(file, path.join(dataRoot, id + '.dcm'));
    series.files.push({ id, url: 'data/' + id + '.dcm', instance: Number(ds.string('x00200013') || 0), frames, rows, columns, bits, supported });
    series.files.sort((a, b) => a.instance - b.instance);
    added++;
  }
  manifest.series.sort((a, b) => a.number - b.number);
  await fs.writeFile(path.join(dataRoot, 'manifest.json'), JSON.stringify(manifest, null, 2));
  console.log(JSON.stringify({ added, series: manifest.series.map(s => ({ description: s.description, files: s.files.length, frames: s.files.reduce((n, f) => n + f.frames, 0) })) }));
} else if (command === 'build') {
  const dist = path.join(root, 'dist');
  await fs.mkdir(path.join(dist, 'vendor'), { recursive: true });
  for (const name of ['index.html', 'app.js', 'style.css']) await fs.copyFile(path.join(root, name), path.join(dist, name));
  await fs.copyFile(require.resolve('dicom-parser/dist/dicomParser.min.js'), path.join(dist, 'vendor/dicomParser.min.js'));
  await fs.copyFile(require.resolve('dicom-parser/LICENSE'), path.join(dist, 'vendor/DICOM-PARSER-LICENSE.txt'));
  let manifest;
  try { manifest = JSON.parse(await fs.readFile(path.join(dataRoot, 'manifest.json'), 'utf8')); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    await fs.copyFile(path.join(root, 'study.enc.json'), path.join(dist, 'study.enc.json'));
    console.log('Build completata usando il pacchetto esame già cifrato.');
    process.exit(0);
  }
  const files = {};
  for (const series of manifest.series) for (const file of series.files) files[file.url] = (await fs.readFile(path.join(root, file.url))).toString('base64');
  let passphrase;
  try { passphrase = (await fs.readFile(path.join(root, '.share-key'), 'utf8')).trim(); }
  catch { passphrase = crypto.randomBytes(24).toString('base64url'); await fs.writeFile(path.join(root, '.share-key'), passphrase); }
  const salt = crypto.randomBytes(16), iv = crypto.randomBytes(12);
  const key = crypto.pbkdf2Sync(passphrase, salt, 210000, 32, 'sha256');
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify({ manifest, files })), cipher.final(), cipher.getAuthTag()]);
  const envelope = { version: 1, iterations: 210000, salt: salt.toString('base64'), iv: iv.toString('base64'), ciphertext: ciphertext.toString('base64') };
  await fs.writeFile(path.join(dist, 'study.enc.json'), JSON.stringify(envelope));
  await fs.writeFile(path.join(root, 'study.enc.json'), JSON.stringify(envelope));
  // Verify the exact encrypted payload before shipping it.
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(ciphertext.subarray(-16));
  const check = JSON.parse(Buffer.concat([decipher.update(ciphertext.subarray(0, -16)), decipher.final()]).toString());
  for (const [url, base64] of Object.entries(check.files)) if (!(await fs.readFile(path.join(root, url))).equals(Buffer.from(base64, 'base64'))) throw new Error('Verifica integrità fallita');
  console.log('Build completata: dati sanitari cifrati; originali verificati byte per byte. Chiave locale in .share-key (esclusa da Git).');
} else if (command === 'serve') {
  const base = process.argv.includes('--dist') ? path.join(root, 'dist') : root;
  const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.dcm': 'application/dicom' };
  const server = http.createServer(async (req, res) => {
    const route = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    if (base === root && route === '/study.enc.json') { res.writeHead(404).end(); return; }
    const allowed = route === '/' || /^\/(index\.html|app\.js|style\.css|study\.enc\.json|vendor\/dicomParser\.min\.js|data\/[a-f0-9]+\.dcm|data\/manifest\.json)$/.test(route);
    if (!allowed) { res.writeHead(404).end(); return; }
    let file = path.join(base, route === '/' ? 'index.html' : route.slice(1));
    if (base === root && route === '/vendor/dicomParser.min.js') file = require.resolve('dicom-parser/dist/dicomParser.min.js');
    try { const bytes = await fs.readFile(file); res.writeHead(200, { 'Content-Type': mime[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }); res.end(bytes); }
    catch { res.writeHead(404).end(); }
  });
  server.listen(Number(process.env.PORT || 4173), '127.0.0.1', () => console.log('Local: http://127.0.0.1:' + server.address().port));
} else throw new Error('Comandi: import, build, serve');
