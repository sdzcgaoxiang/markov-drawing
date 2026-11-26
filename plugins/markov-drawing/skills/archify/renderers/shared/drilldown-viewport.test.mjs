import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ChromeVisualBrowser, findChrome } from '../../bin/visual-check.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const chrome = findChrome();

test('local drilldowns restore the origin camera and both scroll containers', { skip: !chrome }, async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'archify-drilldown-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const output = path.join(dir, 'drilldown-overview.html');
  for (const [type, example, target] of [
    ['architecture', 'drilldown-overview', output],
    ['dataflow', 'drilldown-api', path.join(dir, 'drilldown-api-dataflow.html')],
  ]) {
    execFileSync(process.execPath, ['bin/archify.mjs', 'render', type, 'examples/' + example + '.' + type + '.json', target], { cwd: root });
  }
  // Force both inner axes and the document to scroll on any desktop viewport.
  const css = '<style>body{min-height:1800px!important}.diagram-container{height:360px!important;overflow:auto!important}' +
    '.diagram-container>svg{min-width:1360px!important;min-height:620px!important;flex-shrink:0!important}</style>';
  writeFileSync(output, readFileSync(output, 'utf8').replace('</head>', css + '</head>'));

  const browser = new ChromeVisualBrowser(chrome);
  t.after(() => browser.close());
  const session = await browser.sessionPromise;
  const command = (name, args) => browser.cdp.send(name, args, session);
  async function evaluate(expression) {
    const reply = await command('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    assert.ok(!reply.exceptionDetails, reply.exceptionDetails?.exception?.description);
    return reply.result.value;
  }
  async function navigate(action) {
    const committed = browser.cdp.waitFor('Page.frameNavigated', session);
    await Promise.all([committed, action()]);
    await evaluate(`(async () => {
      if (document.readyState !== 'complete') await new Promise(resolve => addEventListener('load', resolve, { once: true }));
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      await Archify.layoutStability.whenStable();
    })()`);
  }
  await command('Emulation.setDeviceMetricsOverride', { width: 1050, height: 650, deviceScaleFactor: 1, mobile: false });
  await command('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  const url = pathToFileURL(output);
  url.searchParams.set('theme', 'light');
  const read = `(() => {
    const c = document.querySelector('.diagram-container');
    return { focus: Archify.focus.active(), ...Archify.view.state(), pageX: scrollX, pageY: scrollY, left: c.scrollLeft, top: c.scrollTop };
  })()`;
  for (const returnMethod of ['explicit', 'browser']) {
    await navigate(() => command('Page.navigate', { url: url.href }));
    await evaluate(`(() => {
      document.querySelector('svg [data-node-id="api"]').dispatchEvent(new MouseEvent('click', { bubbles: true }));
      Archify.view.centerAt(530, 210, { scale: 1.5, instant: true });
      scrollTo(0, 246);
      document.querySelector('.diagram-container').scrollTo(63, 47);
    })()`);
    const before = await evaluate(read);
    assert.ok(before.x < 0 && before.y < 0 && before.scale === 1.5);
    assert.deepEqual([before.pageY, before.left, before.top], [246, 63, 47]);
    await navigate(() => evaluate("document.querySelector('.semantic-passport-drilldown').click()"));
    assert.equal(await evaluate("new URLSearchParams(location.search).get('from')"), 'drilldown-overview.html?theme=light#focus=api');
    if (returnMethod === 'explicit') {
      await navigate(() => evaluate("document.getElementById('btn-parent-back').click()"));
    } else {
      const history = await command('Page.getNavigationHistory');
      await navigate(() => command('Page.navigateToHistoryEntry', { entryId: history.entries[history.currentIndex - 1].id }));
    }
    assert.deepEqual(await evaluate(read), before, returnMethod);
    assert.equal(await evaluate('location.hash'), '#focus=api');
  }
});
