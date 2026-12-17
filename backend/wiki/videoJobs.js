'use strict';
// Kompresja wideo wiki w tle: wgrany film (MP4/MOV/WebM) przekodowujemy ffmpeg-iem do 720p H.264 + AAC (MP4, faststart).
// Zadania ida po jednym (serwer ma 1 procesor), z najnizszym priorytetem. Stan zadania: processing | ready | failed.

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');

const FFMPEG_OK = (() => {
  try {
    return spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0;
  } catch (e) {
    return false;
  }
})();

const JOB_TTL_MS = 60 * 60 * 1000;
const TIMEOUT_MS = 10 * 60 * 1000;
const MAX_WAITING = 6; // zadan w kolejce (razem z trwajacym)

function transcode(srcPath, outPath) {
  return new Promise((resolve, reject) => {
    const vf = "scale='trunc(min(1,min(1280/iw,720/ih))*iw/2)*2':'trunc(min(1,min(1280/iw,720/ih))*ih/2)*2'";
    const args = ['-y', '-nostdin', '-protocol_whitelist', 'file', '-i', srcPath, '-map_metadata', '-1', '-vf', vf,
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '28', '-maxrate', '2500k', '-bufsize', '5000k', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '96k', '-movflags', '+faststart', '-threads', '1', '-f', 'mp4', outPath];
    const linux = process.platform === 'linux';
    const child = spawn(linux ? 'nice' : 'ffmpeg', linux ? ['-n', '19', 'ffmpeg', ...args] : args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    child.stderr.on('data', (d) => { err = (err + d).slice(-600); });
    const timer = setTimeout(() => child.kill('SIGKILL'), TIMEOUT_MS);
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(err || `ffmpeg zakonczyl sie kodem ${code}`));
    });
  });
}

/**
 * createVideoJobs({ tmpDir, outMax, save }) - save(buffer, userId) -> Promise<url>
 * start(userId, buffer) -> id | null (null = za duzo zadan); get(id, userId) -> stan lub null
 */
function createVideoJobs({ tmpDir = path.join(os.tmpdir(), 'wiki-video'), outMax, save }) {
  const jobs = new Map(); // id -> { user, state, url?, error?, at }
  let queue = Promise.resolve();
  let waiting = 0;
  fs.mkdirSync(tmpDir, { recursive: true });
  // pozostalosci po poprzednim uruchomieniu
  for (const f of fs.readdirSync(tmpDir)) fs.unlink(path.join(tmpDir, f), () => {});

  setInterval(() => {
    const now = Date.now();
    for (const [id, j] of jobs) if (j.state !== 'processing' && now - j.at > JOB_TTL_MS) jobs.delete(id);
  }, 10 * 60 * 1000).unref();

  function busy(userId) {
    for (const j of jobs.values()) if (j.user === userId && j.state === 'processing') return true;
    return false;
  }

  function start(userId, buffer) {
    if (waiting >= MAX_WAITING || busy(userId)) return null;
    const id = crypto.randomUUID();
    const src = path.join(tmpDir, `${id}.in`);
    const out = path.join(tmpDir, `${id}.mp4`);
    fs.writeFileSync(src, buffer);
    jobs.set(id, { user: userId, state: 'processing', at: Date.now() });
    waiting++;
    queue = queue.then(async () => {
      try {
        await transcode(src, out);
        const st = await fs.promises.stat(out);
        if (st.size > outMax) throw new Error('po kompresji film nadal jest za duzy');
        const url = await save(await fs.promises.readFile(out), userId);
        jobs.set(id, { user: userId, state: 'ready', url, at: Date.now() });
      } catch (e) {
        console.error('Wiki: kompresja wideo nie powiodla sie:', e.message);
        jobs.set(id, { user: userId, state: 'failed', at: Date.now(), error: 'Nie udało się przetworzyć wideo. Spróbuj innego pliku (MP4 lub WebM) albo krótszego fragmentu.' });
      } finally {
        waiting--;
        await fs.promises.unlink(src).catch(() => {});
        await fs.promises.unlink(out).catch(() => {});
      }
    });
    return id;
  }

  function get(id, userId) {
    const j = jobs.get(id);
    if (!j || j.user !== userId) return null;
    return { state: j.state, ...(j.url ? { url: j.url } : {}), ...(j.error ? { error: j.error } : {}) };
  }

  return { start, get, available: FFMPEG_OK };
}

module.exports = { createVideoJobs, FFMPEG_OK };
