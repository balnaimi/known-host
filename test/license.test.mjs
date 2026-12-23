import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import test from 'node:test';

const read = (file) => fs.readFile(file, 'utf8');

test('the project is licensed under GPL-3.0-or-later', async () => {
  const pkg = JSON.parse(await read('package.json'));
  const lock = JSON.parse(await read('package-lock.json'));
  const license = await read('LICENSE');
  const notice = await read('NOTICE');
  assert.equal(pkg.license, 'GPL-3.0-or-later');
  assert.equal(lock.packages[''].license, 'GPL-3.0-or-later');
  assert.match(license, /^GNU GENERAL PUBLIC LICENSE\nVersion 3, 29 June 2007\n/);
  assert.match(license, /GNU General Public License/);
  assert.match(notice, /^known-host\nCopyright \(C\) 2026 balnaimi\n/);
  assert.match(notice, /either version 3 of the License, or\n\(at your option\) any later version/);
  assert.match(notice, /full text of the GNU General Public License version 3 is in LICENSE/);
});

test('README, website, and AppImage packaging advertise the GPL license', async () => {
  const readme = await read('README.md');
  const site = await read('docs/index.html');
  const siteEn = JSON.parse(await read('docs/locales/en.json'));
  const siteAr = JSON.parse(await read('docs/locales/ar.json'));
  const build = await read('build-appimage.sh');
  const notice = await read('NOTICE');

  assert.match(readme, /License: GPL-3\.0-or-later/);
  assert.match(readme, /\[GPL-3\.0-or-later\]\(LICENSE\)/);
  assert.match(readme, /\[NOTICE\]\(NOTICE\)/);
  assert.match(notice, /GPL-3\.0-or-later|any later version/);
  assert.match(site, /hero\.meta\.license/);
  for (const locale of [siteEn, siteAr]) {
    assert.match(locale['hero.meta.license'], /GPL-3\.0-or-later/);
    assert.match(locale['hood.license.label'], /GPL-3\.0-or-later/);
    assert.match(locale['footer.license'], /GPL-3\.0-or-later/);
    assert.equal(locale['hero.meta.mit'], undefined);
  }
  assert.match(build, /cp package\.json server\.mjs LICENSE NOTICE "\$APP_ROOT\/"/);
  assert.match(build, /LICENSE NOTICE "\$APPDIR\/usr\/share\/licenses\/\$APP_NAME\/"/);
});
