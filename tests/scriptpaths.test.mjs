// Firefox resolves a relative script path in contentScripts.register / tabs.executeScript against the
// calling page (background/), not the extension root: 'content/x.js' would load background/content/x.js
// and fail. Every script file passed from extension code must be absolute ('/content/x.js').
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const files = ['background', 'popup', 'dashboard', 'options', 'lib'].flatMap((d) => fs.readdirSync(path.join(ROOT, d)).filter((f) => f.endsWith('.js')).map((f) => path.join(d, f)));

test('script files passed to Firefox APIs are absolute and exist', () => {
  let seen = 0;
  for (const f of files) {
    for (const m of fs.readFileSync(path.join(ROOT, f), 'utf8').matchAll(/\bfile:\s*['"`]([^'"`]+)['"`]/g)) {
      seen++;
      assert.ok(m[1].startsWith('/'), `${f}: "${m[1]}" must start with / (Firefox resolves it against the calling page)`);
      assert.ok(fs.existsSync(path.join(ROOT, m[1])), `${f}: ${m[1]} does not exist`);
    }
  }
  assert.ok(seen >= 6, `expected the injector and tech glance paths, found ${seen}`);
});
