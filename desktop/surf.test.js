'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const rootDir = path.join(__dirname, '..');

test('Plan C surf UI is wired into sidebar, pages, mutual drawer, preload, and IPC trust boundary', () => {
  const html = fs.readFileSync(path.join(rootDir, 'ui', 'index.html'), 'utf8');
  for (const snippet of [
    'href="surf.css"',
    'src="surf.js"',
    'data-page="surf"',
    'id="page-surf"',
    'id="surf-prefs-panel"',
    'id="surf-drawer"',
    'id="surf-drawer-netizen-box"',
    'id="surf-drawer-thread-box"',
    'id="surf-share-bar"',
    'id="surf-drawer-chat-btn"',
    'id="surf-drawer-open-btn"',
    'class="page-stage"',
  ]) {
    assert.equal(html.includes(snippet), true, `missing ${snippet} in ui/index.html`);
  }

  const sidebarJs = fs.readFileSync(path.join(rootDir, 'ui', 'sidebar-order.js'), 'utf8');
  assert.match(sidebarJs, /daily:\s*\['chat',\s*'surf',\s*'memory',\s*'pet'\]/);

  const agentDrawerJs = fs.readFileSync(path.join(rootDir, 'ui', 'agent-drawer.js'), 'utf8');
  assert.match(agentDrawerJs, /whaleSurf\?\.closeDrawer/);

  const surfJs = fs.readFileSync(path.join(rootDir, 'ui', 'surf.js'), 'utf8');
  assert.match(surfJs, /whaleAgentDrawer\?\.close/);
  assert.match(surfJs, /updateCardFooterInPlace/);
  assert.match(surfJs, /surf-thinking-shimmer/);
  assert.match(surfJs, /mention_target/);
  assert.equal(/innerHTML/.test(surfJs), false, 'ui/surf.js must not use innerHTML');

  const appJs = fs.readFileSync(path.join(rootDir, 'ui', 'app.js'), 'utf8');
  assert.match(appJs, /surf:\s*'冲浪播报'/);
  assert.match(appJs, /options\.surfCard|whaleChatAttachSurfCard/);
  assert.match(appJs, /burst\.enqueue\(text,\s*\{\s*row,\s*attachments,\s*quote,\s*surfCard\s*\}\)/);
  assert.match(appJs, /clearSurfShare\(\)/);

  const preloadJs = fs.readFileSync(path.join(rootDir, 'desktop', 'preload.js'), 'utf8');
  for (const fn of ['surfFeed', 'surfRefresh', 'surfItem', 'surfComment', 'surfSummarize', 'surfReply', 'surfSaveSettings', 'surfTick']) {
    assert.equal(preloadJs.includes(`${fn}:`), true, `missing ${fn} in desktop/preload.js`);
  }

  const ipcChatJs = fs.readFileSync(path.join(rootDir, 'desktop', 'ipc-chat.js'), 'utf8');
  for (const channel of ['surf:feed', 'surf:refresh', 'surf:item', 'surf:comment', 'surf:summarize', 'surf:reply', 'surf:settings', 'surf:tick']) {
    const marker = `ipcMain.handle('${channel}'`;
    const idx = ipcChatJs.indexOf(marker);
    assert.notEqual(idx, -1, `missing ${channel} in desktop/ipc-chat.js`);
    const next = ipcChatJs.indexOf('\n  ipcMain.handle(', idx + marker.length);
    const slice = ipcChatJs.slice(idx, next === -1 ? ipcChatJs.length : next);
    assert.match(slice, /isTrustedMainFrame\(event\)/, `${channel} must enforce isTrustedMainFrame`);
  }
  assert.match(ipcChatJs, /payload\?\.surfCard/);
  assert.match(ipcChatJs, /surf_card/);

  const ipcAppJs = fs.readFileSync(path.join(rootDir, 'desktop', 'ipc-app.js'), 'utf8');
  const extIdx = ipcAppJs.indexOf("ipcMain.handle('app:open-external'");
  const extSlice = ipcAppJs.slice(extIdx, extIdx + 360);
  assert.match(extSlice, /protocol !== 'https:' && url\.protocol !== 'http:'/);

  const appWindowsJs = fs.readFileSync(path.join(rootDir, 'desktop', 'app-windows.js'), 'utf8');
  assert.match(appWindowsJs, /autoHideMenuBar:\s*true/);
  assert.match(appWindowsJs, /titleBarStyle:\s*'hidden'/);
});

test('chat-burst allows card-only surfCard sends and dispatches surfCard cleanly', async () => {
  const { createBurst } = require(path.join(rootDir, 'ui', 'chat-burst.js'));
  const dispatched = [];
  const burst = createBurst({
    context: () => 'p_test',
    dispatch: async (items) => {
      dispatched.push(items);
      return true;
    },
    quietMs: 5000,
  });

  const ok = burst.enqueue('', { surfCard: { item_id: 's1', title: '测试热点卡片' } });
  assert.equal(ok, true);
  await burst.flush();
  assert.equal(dispatched.length, 1);
  assert.equal(dispatched[0][0].surfCard.title, '测试热点卡片');
  burst.dispose();
});
