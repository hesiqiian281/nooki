'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const rootDir = path.join(__dirname, '..');
const townRenderer = require('../ui/life-town-renderer');

test('Nooki brand, LimeZu assets, weather picker, preload API, and trusted IPC channels are wired properly', () => {
  const html = fs.readFileSync(path.join(rootDir, 'ui', 'index.html'), 'utf8');
  for (const snippet of [
    '<title>栖隅 · Nooki</title>',
    '<strong>栖隅 · Nooki</strong>',
    'href="life-terrarium.css"',
    'src="life-town-renderer.js"',
    'src="life-terrarium.js"',
    'id="life-terrarium-card"',
    'id="life-terrarium-canvas"',
    'id="life-town-stage"',
    'id="life-town-hud"',
    'id="life-town-canvas"',
    'id="life-town-minimap-wrap"',
    'id="life-town-minimap"',
    'id="life-town-minimap-toggle"',
    'id="life-town-scene-sandbox"',
    'id="life-town-scene-west"',
    'id="life-sandbox-bar"',
    'id="life-sandbox-build-toggle"',
    'id="life-sandbox-blueprint"',
    'id="life-town-visit-btn"',
    'id="life-town-follow-btn"',
    'id="life-town-theater-btn"',
    'id="life-theater-bar"',
    'id="life-theater-interject-btn"',
    'id="life-theater-dismiss-btn"',
    'id="life-town-toast"',
    'id="life-town-toggle-chat"',
    'id="life-town-focus-btn"',
    'id="life-town-polaroid-btn"',
    'id="life-shop-panel"',
    'id="life-mod-panel"',
    'id="life-mod-templates-list"',
    'id="life-mod-archetype"',
    'id="life-mod-visual-preset"',
    'id="life-bottles-invite-btn"',
    'id="life-desk-panel"',
    'id="life-greenhouse-panel"',
    'id="life-bottles-panel"',
    'id="life-polaroid-panel"',
    'id="life-weather-panel"',
    'id="life-world-drawer"',
    'id="life-world-drives"',
    'id="life-world-timeline"',
    'id="sysmon-activity-awareness"',
  ]) {
    assert.equal(html.includes(snippet), true, `missing ${snippet} in ui/index.html`);
  }

  const limezuDir = path.join(rootDir, 'ui', 'assets', 'town', 'limezu');
  for (const asset of [
    'room_builder_16x16.png',
    'interiors_16x16.png',
    'serene_village_16x16.png',
    'whale_custom_sheet.png',
    'lantern_visitor_sheet.png',
    'claude_custom_sheet.png',
    'qwen_custom_sheet.png',
    'grok_custom_sheet.png',
    'prop_lantern.png',
    'prop_claude_book.png',
    'prop_qwen_fan.png',
    'prop_grok_axe.png',
    'whale_idle_16x16.png',
    'whale_run_16x16.png',
    'whale_phone_16x16.png',
    'player_idle_16x16.png',
    'player_run_16x16.png',
    'campfire_16x16.png',
    'water_waves_16x16.png',
  ]) {
    assert.equal(fs.existsSync(path.join(limezuDir, asset)), true, `missing LimeZu asset ${asset}`);
  }

  const preloadJs = fs.readFileSync(path.join(rootDir, 'desktop', 'preload.js'), 'utf8');
  for (const fn of [
    'lifeWorldState',
    'lifeWorldTick',
    'lifeWorldAction',
    'lifeWorldInvite',
    'lifeWorldSandboxOp',
    'lifeWorldTheaterTrigger',
    'lifeWorldTheaterInterject',
    'lifeWorldTheaterDismiss',
    'lifeWorldSubscribe',
    'lifeWorldUnsubscribe',
    'lifeWorldObjects',
    'lifeWorldPluginsReload',
    'lifeWorldPluginsCreate',
    'lifeWorldPluginsTemplates',
    'lifeWorldPluginsInstallTemplate',
    'lifeWorldOpenPluginsDir',
    'lifeWorldShelfAdd',
    'lifeWorldShop',
    'lifeWorldShopBuy',
    'lifeWorldShopGift',
    'lifeWorldThemes',
    'lifeWorldThemeAsset',
    'lifeWorldOpenThemesDir',
    'lifeWorldWeatherLocation',
    'lifeWorldWeatherSetLocation',
    'lifeWorldWeatherSearch',
    'lifeWorldWeatherAutoDetect',
    'lifeWorldDeskPropConsume',
    'lifeWorldFocusStart',
    'lifeWorldFocusComplete',
    'lifeWorldFocusCancel',
    'lifeWorldBottlesThrow',
    'lifeWorldBottlesPick',
    'lifeWorldPolaroidsSave',
    'lifeWorldPolaroidsGet',
    'lifeWorldOpenPolaroidsDir',
    'onLifeWorldState',
  ]) {
    assert.equal(preloadJs.includes(`${fn}:`), true, `missing ${fn} in desktop/preload.js`);
  }

  const ipcChatJs = fs.readFileSync(path.join(rootDir, 'desktop', 'ipc-chat.js'), 'utf8');
  for (const channel of [
    'life-world:state',
    'life-world:tick',
    'life-world:action',
    'life-world:invite',
    'life-world:sandbox-op',
    'life-world:theater-trigger',
    'life-world:theater-interject',
    'life-world:theater-dismiss',
    'life-world:subscribe',
    'life-world:unsubscribe',
    'life-world:objects',
    'life-world:plugins-reload',
    'life-world:plugins-create',
    'life-world:plugins-templates',
    'life-world:plugins-install-template',
    'life-world:open-plugins-dir',
    'life-world:shelf-add',
    'life-world:shop',
    'life-world:shop-buy',
    'life-world:shop-gift',
    'life-world:themes',
    'life-world:theme-asset',
    'life-world:open-themes-dir',
    'life-world:weather-location',
    'life-world:weather-set-location',
    'life-world:weather-search',
    'life-world:weather-autodetect',
    'life-world:desk-prop-consume',
    'life-world:focus-start',
    'life-world:focus-complete',
    'life-world:focus-cancel',
    'life-world:bottles-throw',
    'life-world:bottles-pick',
    'life-world:polaroids-save',
    'life-world:polaroids-get',
    'life-world:open-polaroids-dir',
  ]) {
    const marker = `ipcMain.handle('${channel}'`;
    const idx = ipcChatJs.indexOf(marker);
    assert.notEqual(idx, -1, `missing ${channel} in desktop/ipc-chat.js`);
    const next = ipcChatJs.indexOf('\n  ipcMain.handle(', idx + marker.length);
    const slice = ipcChatJs.slice(idx, next === -1 ? ipcChatJs.length : next);
    assert.match(slice, /isTrustedMainFrame\(event\)/, `${channel} must enforce isTrustedMainFrame`);
  }

  const terrariumJs = fs.readFileSync(path.join(rootDir, 'ui', 'life-terrarium.js'), 'utf8');
  const rendererJs = fs.readFileSync(path.join(rootDir, 'ui', 'life-town-renderer.js'), 'utf8');
  assert.doesNotMatch(terrariumJs, /\.innerHTML\s*=/);
  assert.doesNotMatch(rendererJs, /\.innerHTML\s*=/);
  assert.match(rendererJs, /const drawSize = 32;/);
  assert.match(rendererJs, /drawWaterbirdFountainBase/);
  assert.match(rendererJs, /drawArchedWoodenBridge/);
  assert.match(rendererJs, /drawSandboxAutoTiles/);
  assert.match(rendererJs, /drawLighthouse/);
  assert.match(rendererJs, /drawLanternVisitorFx/);
  assert.match(rendererJs, /drawLanternTrail/);
  assert.match(rendererJs, /resolveSmartTrackerTarget/);
  assert.match(terrariumJs, /requestAnimationFrame/);
  assert.match(terrariumJs, /let viewMode = 'terrarium';/);
  assert.match(terrariumJs, /toggleVisitMode/);
  assert.match(terrariumJs, /syncTheaterPlayback/);
  assert.match(terrariumJs, /interjectCurrentTheater/);
  assert.match(terrariumJs, /lifeWorldTheaterTrigger/);
  assert.match(terrariumJs, /lifeWorldTheaterInterject/);
  assert.match(terrariumJs, /跨屏传讯角/);
  assert.match(terrariumJs, /performedBy/);
  assert.match(terrariumJs, /lifeWorldInvite/);
  assert.match(terrariumJs, /lifeWorldSandboxOp/);
  assert.match(terrariumJs, /document\.hidden/);
  assert.match(terrariumJs, /visibilitychange/);
  assert.match(terrariumJs, /whale:chat-sent/);
  assert.match(terrariumJs, /life-town-chat-collapsed/);
  assert.match(terrariumJs, /whaleAgentDrawer\?\.close/);
  assert.match(terrariumJs, /whaleSurf\?\.closeDrawer/);

  const agentIpcJs = fs.readFileSync(path.join(rootDir, 'desktop', 'dsh-agent', 'ipc.js'), 'utf8');
  assert.match(agentIpcJs, /onWorkLifecycle/);
});

test('4-world Stage 1 topology: 5-wing loft (48x32), Pure Town (48x36), Buildable Sandbox (64x44), West Peninsula (36x27), portals, BFS & smoothGridPath work cleanly', () => {
  assert.equal(townRenderer.SCENES.home.cols, 48);
  assert.equal(townRenderer.SCENES.home.rows, 32);
  assert.equal(townRenderer.SCENES.town.cols, 48);
  assert.equal(townRenderer.SCENES.town.rows, 36);
  assert.equal(townRenderer.SCENES.sandbox.cols, 64);
  assert.equal(townRenderer.SCENES.sandbox.rows, 44);
  assert.equal(townRenderer.SCENES.west_peninsula.cols, 36);
  assert.equal(townRenderer.SCENES.west_peninsula.rows, 27);

  // Verify non-rectangular loft cutout & intact 32x38 tree sprite rects
  assert.equal(townRenderer.HOME_FLOOR_MASK[14][1], 0);
  assert.equal(townRenderer.WALK_GRIDS.home[14][1], 0);
  assert.deepEqual(townRenderer.SV_TREES.olive, [144, 202, 32, 38]);
  assert.deepEqual(townRenderer.SV_TREES.bright, [176, 202, 32, 38]);
  assert.deepEqual(townRenderer.SV_TREES.sage, [208, 202, 32, 38]);
  assert.deepEqual(townRenderer.SV_TREES.teal, [240, 202, 32, 38]);
  assert.deepEqual(townRenderer.SV_TREES.small, [274, 212, 28, 28]);

  // Verify Pure Town has ZERO farm/ranch/mine clutter and has all civic buildings + regional portals!
  const townIds = new Set(townRenderer.SCENES.town.objects.map((o) => o.id));
  for (const forbidden of ['plot:farm_east', 'plot:ranch_south', 'plot:mine_cave']) {
    assert.equal(townIds.has(forbidden), false, `Pure Town must NOT contain rural plot ${forbidden}`);
  }
  for (const required of [
    'portal:to_home',
    'portal:to_sandbox',
    'portal:to_west_peninsula',
    'town:cafe',
    'town:bookstore',
    'town:post_office',
    'town:vinyl_kiosk',
    'town:bulletin',
    'town:board',
    'town:shop',
    'town:neighbor_1',
    'town:neighbor_2',
    'town:bottle_cove',
    'town:ferry_dock',
  ]) {
    assert.equal(townIds.has(required), true, `Pure Town missing ${required}`);
  }

  // Verify all 10 standardized Plot Slots exist with clean scene assignments + 7 Sandbox Blueprints
  const expectedPlots = [
    ['plot:market_stall_1', 'town'],
    ['plot:market_stall_2', 'town'],
    ['plot:plaza_west', 'town'],
    ['plot:fishing_pier', 'west_peninsula'],
    ['plot:mine_cave', 'sandbox'],
    ['plot:farm_east', 'sandbox'],
    ['plot:ranch_south', 'sandbox'],
    ['plot:orchard_ne', 'sandbox'],
    ['plot:meadow_east_1', 'sandbox'],
    ['plot:meadow_east_2', 'sandbox'],
  ];
  for (const [pid, expectedScene] of expectedPlots) {
    assert.ok(townRenderer.PLOT_METADATA[pid], `missing PLOT_METADATA for ${pid}`);
    assert.equal(townRenderer.PLOT_METADATA[pid].scene, expectedScene, `${pid} should belong to ${expectedScene}`);
  }
  assert.equal(townRenderer.EXPANSION_RESERVE_LOTS.length, 8);
  assert.equal(Object.keys(townRenderer.SANDBOX_BLUEPRINTS).length, 19);

  // Verify Dynamic Auto-Lot engine allocates 6 arbitrary custom plot:* Mods inside `sandbox` with ZERO overlap!
  const dynMods = Array.from({ length: 6 }, (_, i) => ({
    object_id: `custom_mod_${i}`,
    is_custom: true,
    scene: 'sandbox',
    name: `自定义设施 ${i + 1}`,
    location: `plot:custom_spot_${i}`,
    visual_preset: 'cottage',
  }));
  const layout = townRenderer.resolveDynamicPlotLayout(dynMods, 'sandbox', null);
  assert.equal(layout.dynamicObjects.length, 6);
  for (let i = 0; i < layout.dynamicObjects.length; i += 1) {
    const a = layout.dynamicObjects[i];
    const [sx, sy] = a.standTile;
    assert.equal(townRenderer.WALK_GRIDS.sandbox[sy][sx], 1, `sandbox dynamic lot ${a.id} standTile (${sx},${sy}) must be walkable`);
    for (let j = i + 1; j < layout.dynamicObjects.length; j += 1) {
      const b = layout.dynamicObjects[j];
      const overlaps = a.tx < b.tx + b.w && a.tx + a.w > b.tx && a.ty < b.ty + b.h && a.ty + a.h > b.ty;
      assert.equal(overlaps, false, `dynamic lots ${a.id} and ${b.id} must NEVER overlap`);
    }
    const hitDyn = townRenderer.hitTestObject('sandbox', (a.tx + 1) * 16, (a.ty + 1) * 16, dynMods, null);
    assert.equal(hitDyn?.plotId, a.plotId);
  }

  // Verify dynamic Sandbox walk grid blocks painted ponds/fences/structures while keeping West Entrance open!
  const sbState = {
    sandbox: {
      tiles: { '12,12': 'pond', '10,16': 'cobble' },
      fences: { '15,15': 'wood' },
      structures: [{ sid: 'st_test', blueprint: 'cottage', name: '测试木屋', tx: 20, ty: 10, w: 4, h: 4 }],
      mod_placements: {},
    },
  };
  assert.equal(townRenderer.isWalkablePx('sandbox', 12 * 16 + 8, 12 * 16 + 8, sbState, []), false);
  assert.equal(townRenderer.isWalkablePx('sandbox', 15 * 16 + 8, 15 * 16 + 8, sbState, []), false);
  assert.equal(townRenderer.isWalkablePx('sandbox', 21 * 16 + 8, 11 * 16 + 8, sbState, []), false);
  assert.equal(townRenderer.isWalkablePx('sandbox', 4 * 16 + 8, 16 * 16 + 8, sbState, []), true);
  assert.equal(townRenderer.getSandboxTileType(sbState, 10 * 16 + 4, 16 * 16 + 4), 'cobble');
  assert.equal(townRenderer.hitTestObject('sandbox', 21 * 16, 11 * 16, [], sbState)?.structureId, 'st_test');

  // Verify bounds & walkable standTiles across ALL 4 worlds!
  for (const sceneId of ['home', 'town', 'sandbox', 'west_peninsula']) {
    const def = townRenderer.SCENES[sceneId];
    const grid = townRenderer.WALK_GRIDS[sceneId];
    assert.equal(grid.length, def.rows);
    assert.equal(grid[0].length, def.cols);
    for (const obj of def.objects) {
      assert.ok(obj.tx >= 0 && obj.tx + obj.w <= def.cols, `${sceneId}:${obj.id} x out of bounds`);
      assert.ok(obj.ty >= 0 && obj.ty + obj.h <= def.rows, `${sceneId}:${obj.id} y out of bounds`);
      const [sx, sy] = obj.standTile;
      assert.equal(grid[sy][sx], 1, `${sceneId}:${obj.id} standTile (${sx},${sy}) must be walkable`);
    }
  }

  // BFS across ALL 5 apartment wings
  const bedSpot = townRenderer.resolveSpotForLocation('home', 'home:bed');
  const deskSpot = townRenderer.resolveSpotForLocation('home', 'home:desk');
  const sofaSpot = townRenderer.resolveSpotForLocation('home', 'home:sofa');
  const doorHome = townRenderer.SCENES.home.doorTile;
  for (const [a, b] of [[bedSpot, deskSpot], [deskSpot, sofaSpot], [sofaSpot, doorHome]]) {
    const p = townRenderer.findGridPath('home', a, b);
    assert.ok(p.length > 0);
    assert.deepEqual(p[p.length - 1], b);
  }

  // BFS across Pure Town (48x38) linking all civic buildings, West Bridge Portal, East Sandbox Archway & South Ferry Dock!
  const doorTown = townRenderer.SCENES.town.doorTile;
  const westBridgeStand = townRenderer.SCENES.town.objects.find((o) => o.id === 'portal:to_west_peninsula').standTile;
  const eastGateStand = townRenderer.SCENES.town.objects.find((o) => o.id === 'portal:to_sandbox').standTile;
  for (const spot of [
    townRenderer.resolveSpotForLocation('town', 'town:cafe'),
    townRenderer.resolveSpotForLocation('town', 'town:post_office'),
    townRenderer.resolveSpotForLocation('town', 'town:vinyl_kiosk'),
    townRenderer.resolveSpotForLocation('town', 'town:neighbor_1'),
    townRenderer.resolveSpotForLocation('town', 'town:neighbor_2'),
    townRenderer.resolveSpotForLocation('town', 'town:bottle_cove'),
    townRenderer.resolveSpotForLocation('town', 'town:ferry_dock'),
    westBridgeStand,
    eastGateStand,
  ]) {
    const p = townRenderer.findGridPath('town', doorTown, spot);
    assert.ok(p.length > 0, `Pure Town BFS failed from door to ${spot}`);
    assert.deepEqual(p[p.length - 1], spot);
  }

  // BFS across West Lighthouse Peninsula (34x26): Bridgehead -> Lighthouse -> Stargaze Deck -> Picnic -> Fishing Pier!
  const penDoor = townRenderer.SCENES.west_peninsula.doorTile;
  for (const spot of [
    townRenderer.resolveSpotForLocation('west_peninsula', 'west:lighthouse'),
    townRenderer.resolveSpotForLocation('west_peninsula', 'west:stargaze_deck'),
    townRenderer.resolveSpotForLocation('west_peninsula', 'west:picnic'),
    townRenderer.resolveSpotForLocation('west_peninsula', 'plot:fishing_pier'),
  ]) {
    const p = townRenderer.findGridPath('west_peninsula', penDoor, spot);
    assert.ok(p.length > 0, `West Peninsula BFS failed to ${spot}`);
    assert.deepEqual(p[p.length - 1], spot);
  }

  // BFS across Sandbox (44x32): West Archway -> North Cliff Mine Cave
  const sbDoor = townRenderer.SCENES.sandbox.doorTile;
  const mineSpot = townRenderer.resolveSpotForLocation('sandbox', 'plot:mine_cave');
  const sbPath = townRenderer.findGridPath('sandbox', sbDoor, mineSpot);
  assert.ok(sbPath.length > 0);
  assert.deepEqual(sbPath[sbPath.length - 1], mineSpot);

  // Verify smoothGridPath shortens stair-step path cleanly
  const bottleSpot = townRenderer.resolveSpotForLocation('town', 'town:bottle_cove');
  const rawDiag = townRenderer.findGridPath('town', doorTown, bottleSpot);
  const smoothDiag = townRenderer.smoothGridPath('town', doorTown, rawDiag);
  assert.ok(smoothDiag.length > 0 && smoothDiag.length < rawDiag.length);
  assert.deepEqual(smoothDiag[smoothDiag.length - 1], bottleSpot);

  // Hit-testing across all 4 scenes!
  assert.equal(townRenderer.hitTestObject('town', 17 * 16, 6 * 16)?.id, 'town:post_office');
  assert.equal(townRenderer.hitTestObject('town', 29 * 16, 6 * 16)?.id, 'town:cafe');
  assert.equal(townRenderer.hitTestObject('town', 38 * 16, 6 * 16)?.id, 'town:vinyl_kiosk');
  assert.equal(townRenderer.hitTestObject('town', 44 * 16, 10 * 16)?.portalTo, 'sandbox');
  assert.equal(townRenderer.hitTestObject('town', 43 * 16, 13 * 16)?.portalTo, 'sandbox');
  assert.equal(townRenderer.hitTestObject('town', 4 * 16, 14 * 16)?.portalTo, 'west_peninsula');
  assert.equal(townRenderer.hitTestObject('town', 33 * 16, 34 * 16)?.id, 'town:ferry_dock');
  assert.equal(townRenderer.hitTestObject('sandbox', 1 * 16, 16 * 16)?.portalTo, 'town');
  assert.equal(townRenderer.hitTestObject('sandbox', 31 * 16, 3 * 16)?.plotId, 'plot:mine_cave');
  assert.equal(townRenderer.hitTestObject('sandbox', 58 * 16, 16 * 16)?.id, 'sandbox:east_trail');
  assert.equal(townRenderer.hitTestObject('west_peninsula', 31 * 16, 13 * 16)?.portalTo, 'town');
  assert.equal(townRenderer.hitTestObject('west_peninsula', 8 * 16, 7 * 16)?.id, 'west:lighthouse');
  assert.equal(townRenderer.hitTestObject('west_peninsula', 11 * 16, 21 * 16)?.plotId, 'plot:fishing_pier');
  assert.equal(townRenderer.hitTestObject('home', 27 * 16, 20 * 16)?.id, 'home:player_desk');

  // 4-period sky lighting
  assert.equal(townRenderer.skyState({ condition: 'clear' }, 7).bucket, 'dawn');
  assert.equal(townRenderer.skyState({ condition: 'clear' }, 12).bucket, 'day');
  assert.equal(townRenderer.skyState({ condition: 'clear' }, 12).sunbeams, true);
  assert.equal(townRenderer.skyState({ condition: 'clear' }, 17.5).bucket, 'dusk');
  assert.equal(townRenderer.skyState({ condition: 'clear' }, 22).bucket, 'night');
  assert.equal(townRenderer.skyState({ condition: 'clear' }, 22).lightOn, true);

  // Milestone 2 Step 1: Cross-screen message desk rename & 260x130 Smart Tracker targeting!
  const deskObj = townRenderer.SCENES.home.objects.find((o) => o.id === 'home:player_desk');
  assert.ok(deskObj && deskObj.label.includes('跨屏传讯角'));
  const rInst = townRenderer.createRenderer();
  const trackHome = rInst.resolveSmartTrackerTarget(
    'home',
    { scene: 'home', x: 200, y: 150, onPhone: true },
    { scene: 'home', location: 'home:sofa' },
    [],
  );
  assert.equal(trackHome.sceneId, 'home');
  assert.equal(trackHome.x, 200);
  assert.equal(trackHome.y, 150);
  assert.equal(trackHome.mode, 'companion');
  assert.equal(trackHome.badge, '📱 回消息中');

  const trackTheater = rInst.resolveSmartTrackerTarget(
    'home',
    { scene: 'home', x: 200, y: 150, onPhone: false },
    { scene: 'home', location: 'home:sofa', active_theater: { active: true, scene: 'town', location: 'town:cafe' } },
    [],
  );
  assert.equal(trackTheater.sceneId, 'town');
  assert.equal(trackTheater.mode, 'theater');
  assert.equal(trackTheater.badge, '🍵 茶话会直播');

  // Milestone 2 Step 3: HD GPT Artwork Assets + 2x Hi-Res Interiors (Qwen Teashop & Claude Library) + Rooftop Badges!
  const hdDir = path.join(rootDir, 'ui', 'assets', 'town', 'hd');
  for (const fname of ['home_hd.png', 'town_hd.png', 'sandbox_hd.png', 'west_hd.png', 'teashop_hd.png', 'library_hd.png']) {
    const p = path.join(hdDir, fname);
    assert.ok(fs.existsSync(p) && fs.statSync(p).size > 20000, `missing HD artwork ${fname}`);
  }
  const bldgDir = path.join(hdDir, 'buildings');
  for (const fname of [
    'ext_whale_loft.png',
    'ext_qwen_teashop.png',
    'ext_claude_library.png',
    'ext_grok_vinyl.png',
    'ext_waterbird_fountain.png',
    'ext_lighthouse.png',
  ]) {
    const p = path.join(bldgDir, fname);
    assert.ok(fs.existsSync(p) && fs.statSync(p).size > 2000, `missing HD building sprite ${fname}`);
  }

  // Teashop (24x16) & Library (24x16) BFS + Hit-Tests
  assert.equal(townRenderer.SCENES.teashop.cols, 24);
  assert.equal(townRenderer.SCENES.teashop.rows, 16);
  assert.equal(townRenderer.SCENES.library.cols, 24);
  assert.equal(townRenderer.SCENES.library.rows, 16);

  const teaDoor = townRenderer.SCENES.teashop.doorTile;
  for (const spot of [
    townRenderer.resolveSpotForLocation('teashop', 'teashop:counter'),
    townRenderer.resolveSpotForLocation('teashop', 'teashop:bar_inside'),
    townRenderer.resolveSpotForLocation('teashop', 'teashop:booths'),
    townRenderer.resolveSpotForLocation('teashop', 'teashop:window'),
  ]) {
    const p = townRenderer.findGridPath('teashop', teaDoor, spot);
    assert.ok(p.length > 0, `Teashop BFS failed to ${spot}`);
    assert.deepEqual(p[p.length - 1], spot);
  }
  assert.equal(townRenderer.hitTestObject('teashop', 4 * 16, 8 * 16)?.id, 'teashop:counter');
  assert.equal(townRenderer.hitTestObject('teashop', 18 * 16, 8 * 16)?.id, 'teashop:booths');
  assert.equal(townRenderer.hitTestObject('teashop', 12 * 16, 14 * 16)?.portalTo, 'town');

  const libDoor = townRenderer.SCENES.library.doorTile;
  for (const spot of [
    [3, 6],
    [8, 6],
    [12, 6],
    [15, 6],
    [8, 8],
  ]) {
    const p = townRenderer.findGridPath('library', libDoor, spot);
    assert.ok(p.length > 0, `Library BFS failed to ${spot}`);
    assert.deepEqual(p[p.length - 1], spot);
  }
  assert.equal(townRenderer.hitTestObject('library', 3 * 16, 3 * 16)?.id, 'library:shelf_workshop');
  assert.equal(townRenderer.hitTestObject('library', 8 * 16, 3 * 16)?.id, 'library:shelf_memory');
  assert.equal(townRenderer.hitTestObject('library', 18 * 16, 3 * 16)?.id, 'library:shelf_chronicle');
  assert.equal(townRenderer.hitTestObject('library', 12 * 16, 14 * 16)?.portalTo, 'town');

  // Verify Step 3 UI modals, trusted IPC, preload & rooftop badge renderer hooks
  const htmlText = fs.readFileSync(path.join(rootDir, 'ui', 'index.html'), 'utf8');
  const preloadText = fs.readFileSync(path.join(rootDir, 'desktop', 'preload.js'), 'utf8');
  const ipcText = fs.readFileSync(path.join(rootDir, 'desktop', 'ipc-chat.js'), 'utf8');
  const rendererText = fs.readFileSync(path.join(rootDir, 'ui', 'life-town-renderer.js'), 'utf8');
  assert.match(htmlText, /id="life-town-scene-teashop"/);
  assert.match(htmlText, /id="life-town-scene-library"/);
  assert.match(htmlText, /id="life-teashop-panel"/);
  assert.match(htmlText, /id="life-library-panel"/);
  assert.match(preloadText, /lifeWorldTeashopMix/);
  assert.match(ipcText, /life-world:teashop-mix/);
  assert.match(rendererText, /function drawRooftopOccupantBadges\(/);

  // Verify layered home bay-window real-time weather/time backdrops & variant mapping
  const homeWinCfg = townRenderer.SCENE_LAYER_CONFIGS?.home?.windowBackdrop;
  assert.ok(homeWinCfg && homeWinCfg.variants, 'home layered config must declare windowBackdrop variants');
  for (const [variantKey, relFile] of Object.entries(homeWinCfg.variants)) {
    const absPath = path.join(rootDir, 'ui', relFile);
    assert.ok(fs.existsSync(absPath) && fs.statSync(absPath).size > 2000, `missing home window backdrop ${variantKey}: ${relFile}`);
  }
  assert.equal(townRenderer.resolveWindowBackdropVariant({ condition: 'clear' }, { bucket: 'day' }), 'day_clear');
  assert.equal(townRenderer.resolveWindowBackdropVariant({ condition: 'clear' }, { bucket: 'dawn' }), 'dawn');
  assert.equal(townRenderer.resolveWindowBackdropVariant({ condition: 'clear' }, { bucket: 'dusk' }), 'dusk');
  assert.equal(townRenderer.resolveWindowBackdropVariant({ condition: 'clear' }, { bucket: 'night' }), 'night_clear');
  assert.equal(townRenderer.resolveWindowBackdropVariant({ condition: 'cloudy' }, { bucket: 'day' }), 'cloudy');
  assert.equal(townRenderer.resolveWindowBackdropVariant({ condition: 'overcast' }, { bucket: 'night' }), 'night_rain');
  assert.equal(townRenderer.resolveWindowBackdropVariant({ condition: 'rain', is_rain: true }, { bucket: 'day' }), 'rain');
  assert.equal(townRenderer.resolveWindowBackdropVariant({ condition: 'rain', is_rain: true }, { bucket: 'night' }), 'night_rain');
  assert.equal(townRenderer.resolveWindowBackdropVariant({ condition: 'snow', is_snow: true }, { bucket: 'night' }), 'snow');

  // Verify layered west_peninsula assets, shared props, beach & shallow-water wading routes!
  const westCfg = townRenderer.SCENE_LAYER_CONFIGS?.west_peninsula;
  assert.ok(westCfg && westCfg.ground && Array.isArray(westCfg.props) && westCfg.props.length >= 25);
  assert.ok(fs.existsSync(path.join(rootDir, 'ui', westCfg.ground)), 'missing west_peninsula layered ground');
  for (const prop of westCfg.props) {
    assert.ok(fs.existsSync(path.join(rootDir, 'ui', prop.file)), `missing west_peninsula prop ${prop.file}`);
  }
  assert.equal(townRenderer.getSurfaceAtTile('west_peninsula', 20, 20), 'sand');
  assert.equal(townRenderer.getSurfaceAtTile('west_peninsula', 17, 21), 'shallow_water');
  assert.equal(townRenderer.getSurfaceAtTile('west_peninsula', 18, 23), 'deep_water');
  assert.equal(townRenderer.getSpeedMultiplierAtPx('west_peninsula', 20 * 16 + 8, 20 * 16 + 8), 1.0);
  const shallowSpd = townRenderer.getSpeedMultiplierAtPx('west_peninsula', 17 * 16 + 8, 21 * 16 + 8);
  const deepSpd = townRenderer.getSpeedMultiplierAtPx('west_peninsula', 18 * 16 + 8, 23 * 16 + 8);
  assert.ok(shallowSpd > 0.8 && shallowSpd < 0.95, `unexpected shallow speed ${shallowSpd}`);
  assert.ok(deepSpd > 0.55 && deepSpd < 0.75 && deepSpd < shallowSpd, `unexpected deep speed ${deepSpd}`);
  // Verify all 3 beach entrances (left-center stepping stones, right-center slope, east ramp) connect cleanly
  const leftBeachPath = townRenderer.findGridPath('west_peninsula', [15, 16], [15, 19]);
  assert.ok(leftBeachPath.length > 0 && leftBeachPath.length <= 5, 'left-center beach entrance should be direct');
  const rightMidBeachPath = townRenderer.findGridPath('west_peninsula', [23, 17], [23, 19]);
  assert.ok(rightMidBeachPath.length > 0 && rightMidBeachPath.length <= 4, 'right-center beach entrance should be direct');
  const wadePath = townRenderer.findGridPath('west_peninsula', penDoor, [14, 22]);
  assert.ok(wadePath.length > 0 && wadePath[wadePath.length - 1][0] === 14 && wadePath[wadePath.length - 1][1] === 22);
  // Verify walkable T-shaped stargazing wooden terrace & stairs (front railing split layer)
  assert.ok(westCfg.props.some((p) => p.id === 'stargaze_deck_front'), 'missing stargaze_deck_front split layer');
  assert.equal(townRenderer.getSurfaceAtTile('west_peninsula', 19, 5), 'deck');
  const deckPath = townRenderer.findGridPath('west_peninsula', [22, 9], [19, 5]);
  assert.ok(deckPath.length > 0 && deckPath[deckPath.length - 1][0] === 19 && deckPath[deckPath.length - 1][1] === 5, 'stairs should lead onto stargazing deck');

  // Verify Pure Town South Crescent Bay sand footprints + 2-depth shallow/deep water wading
  assert.equal(townRenderer.getSurfaceAtTile('town', 15, 30), 'sand');
  assert.equal(townRenderer.getSurfaceAtTile('town', 20, 30), 'shallow_water');
  assert.equal(townRenderer.getSurfaceAtTile('town', 22, 33), 'deep_water');
  const townWadePath = townRenderer.findGridPath('town', doorTown, [22, 33]);
  assert.ok(townWadePath.length > 0 && townWadePath[townWadePath.length - 1][0] === 22 && townWadePath[townWadePath.length - 1][1] === 33, 'town south bay should be wadeable');

  // Verify 64x44 layered sandbox assets, 19 HD blueprint sprites & open East Stone Stairs trail!
  const sbCfg = townRenderer.SCENE_LAYER_CONFIGS?.sandbox;
  assert.ok(sbCfg && sbCfg.ground && Array.isArray(sbCfg.props) && sbCfg.props.length >= 20);
  assert.ok(fs.existsSync(path.join(rootDir, 'ui', sbCfg.ground)), 'missing sandbox 64x44 layered ground');
  for (const prop of sbCfg.props) {
    assert.ok(fs.existsSync(path.join(rootDir, 'ui', prop.file)), `missing sandbox prop ${prop.file}`);
  }
  for (const [bpKey, bpCfg] of Object.entries(townRenderer.SANDBOX_BLUEPRINTS)) {
    assert.ok(bpCfg.file && fs.existsSync(path.join(rootDir, 'ui', bpCfg.file)), `missing sandbox blueprint HD sprite ${bpKey}`);
    if (bpCfg.sideFile) {
      assert.ok(fs.existsSync(path.join(rootDir, 'ui', bpCfg.sideFile)), `missing sandbox side sprite ${bpKey}`);
    }
    if (bpCfg.backFile) {
      assert.ok(fs.existsSync(path.join(rootDir, 'ui', bpCfg.backFile)), `missing sandbox back sprite ${bpKey}`);
    }
  }
  for (const tileKind of ['dirt', 'cobble', 'wood', 'wood_v', 'pond']) {
    assert.ok(fs.existsSync(path.join(rootDir, 'ui', 'assets', 'town', 'hd', 'layers', 'sandbox', 'tiles', `${tileKind}.png`)), `missing sandbox HD tile swatch ${tileKind}`);
  }
  // Verify Teashop layered Y-sort, 8-state arched window backdrops & open between-booth aisle!
  const teaCfg = townRenderer.SCENE_LAYER_CONFIGS?.teashop;
  assert.ok(teaCfg && teaCfg.ground && Array.isArray(teaCfg.props) && teaCfg.props.length >= 14);
  assert.ok(fs.existsSync(path.join(rootDir, 'ui', teaCfg.ground)), 'missing teashop layered ground');
  for (const prop of teaCfg.props) {
    assert.ok(fs.existsSync(path.join(rootDir, 'ui', prop.file)), `missing teashop prop ${prop.file}`);
  }
  assert.ok(teaCfg.windowBackdrop?.variants, 'missing teashop windowBackdrop');
  for (const [vKey, vFile] of Object.entries(teaCfg.windowBackdrop.variants)) {
    assert.ok(fs.existsSync(path.join(rootDir, 'ui', vFile)), `missing teashop window backdrop ${vKey}`);
  }
  assert.equal(townRenderer.WALK_GRIDS.teashop[11][12], 1, 'teashop entry tile [12, 11] must be walkable');
  assert.equal(townRenderer.WALK_GRIDS.teashop[5][5], 1, 'teashop behind-bar tile [5, 5] must be walkable for Qwen');
  assert.equal(townRenderer.WALK_GRIDS.teashop[6][5], 0, 'teashop jar-line tile [5, 6] must stay blocked so head is never buried');
  assert.equal(townRenderer.WALK_GRIDS.teashop[10][1], 1, 'teashop upper left console vase tile [1, 10] must be walkable for Y-sort');
  assert.equal(townRenderer.WALK_GRIDS.teashop[8][18], 1, 'teashop aisle between upper & lower booths must be walkable');
  assert.equal(townRenderer.WALK_GRIDS.library[11][11], 1, 'library entry tile [11, 11] must be walkable');
  // Verify Library layered Y-sort (6/6 final scene!), 8-state lakeside window & Claude librarian seat!
  const libCfg = townRenderer.SCENE_LAYER_CONFIGS?.library;
  assert.ok(libCfg && libCfg.ground && Array.isArray(libCfg.props) && libCfg.props.length >= 13);
  assert.ok(fs.existsSync(path.join(rootDir, 'ui', libCfg.ground)), 'missing library layered ground');
  for (const prop of libCfg.props) {
    assert.ok(fs.existsSync(path.join(rootDir, 'ui', prop.file)), `missing library prop ${prop.file}`);
  }
  assert.ok(libCfg.windowBackdrop?.variants, 'missing library windowBackdrop');
  for (const [vKey, vFile] of Object.entries(libCfg.windowBackdrop.variants)) {
    assert.ok(fs.existsSync(path.join(rootDir, 'ui', vFile)), `missing library window backdrop ${vKey}`);
  }
  assert.equal(townRenderer.WALK_GRIDS.library[5][12], 0, 'library window sill [12, 5] must be blocked');
  assert.equal(townRenderer.WALK_GRIDS.library[5][3], 0, 'library bookshelf base [3, 5] must be blocked');
  assert.equal(townRenderer.WALK_GRIDS.library[6][4], 1, 'library librarian seat [4, 6] behind desk must be walkable for Claude');
  assert.equal(townRenderer.WALK_GRIDS.library[7][4], 1, 'library desk upper row [4, 7] must be walkable for Y-sort');
  const libSeatPath = townRenderer.findGridPath('library', libDoor, [4, 6]);
  assert.ok(libSeatPath.length > 0 && libSeatPath[libSeatPath.length - 1][0] === 4 && libSeatPath[libSeatPath.length - 1][1] === 6, 'library BFS must reach Claude librarian seat [4, 6]');
  // Verify living patrol anchors & apartment drop-in spots are all walkable + post-Y-sort nametag UI pass wired
  for (const [sceneId, tiles] of [
    ['teashop', [[5, 5], [15, 9], [12, 6], [6, 10], [14, 11]]],
    ['library', [[4, 6], [3, 6], [8, 6], [12, 6], [15, 8], [15, 6], [8, 8]]],
    ['home', [[12, 20], [20, 8], [24, 10], [24, 21], [38, 12], [39, 25]]],
  ]) {
    for (const [tx, ty] of tiles) {
      assert.equal(townRenderer.WALK_GRIDS[sceneId][ty][tx], 1, `living patrol anchor [${tx},${ty}] in ${sceneId} must be walkable`);
    }
  }
  const terrariumSrc = fs.readFileSync(path.join(rootDir, 'ui', 'life-terrarium.js'), 'utf8');
  assert.match(terrariumSrc, /LIVING_PATROL_ANCHORS/);
  assert.match(terrariumSrc, /homeLocalDropIn/);
  assert.match(terrariumSrc, /pendingWalkIn/);
  assert.match(rendererText, /skipNametag: true/);
  const eastTrailPath = townRenderer.findGridPath('sandbox', sbDoor, [62, 16]);
  assert.ok(eastTrailPath.length > 0 && eastTrailPath[eastTrailPath.length - 1][0] === 62, 'east expansion trail should be walkable to map edge');
});

test('V6 live water runtime metadata and all-weather/time palettes are wired for town, west_peninsula, and sandbox', () => {
  const meta = townRenderer.WATER_RUNTIME_META;
  assert.ok(meta && meta.town && meta.west_peninsula && meta.sandbox, 'WATER_RUNTIME_META must cover all 3 outdoor water scenes');
  assert.ok(meta.town.crescent && meta.town.crescent.crestY.length >= 100, 'town crescent beach crestY curve must be populated');
  assert.ok(meta.town.wfRows.length >= 40 && meta.town.creekStreams.length >= 20, 'town waterfall & creek metadata must be populated');
  assert.ok(meta.west_peninsula.cove && meta.west_peninsula.cove.crestY.length >= 80, 'west_peninsula south cove crestY must be populated');
  assert.ok(meta.west_peninsula.rockCoast.length >= 200, 'west_peninsula 4-coast rocky surf anchors must be populated');
  assert.ok(meta.sandbox.lakeEdge.length >= 150 && meta.sandbox.wavelets.length >= 25, 'sandbox intact lake metadata must be populated');

  const daySunny = townRenderer.resolveWaterPalette({ bucket: 'day' }, { condition: 'clear' });
  const dawn = townRenderer.resolveWaterPalette({ bucket: 'dawn' }, { condition: 'clear' });
  const dusk = townRenderer.resolveWaterPalette({ bucket: 'dusk' }, { condition: 'clear' });
  const nightClear = townRenderer.resolveWaterPalette({ bucket: 'night' }, { condition: 'clear' });
  const cloudy = townRenderer.resolveWaterPalette({ bucket: 'day' }, { condition: 'cloudy' });
  const rain = townRenderer.resolveWaterPalette({ bucket: 'day' }, { condition: 'rain', is_rain: true });
  const snow = townRenderer.resolveWaterPalette({ bucket: 'day' }, { condition: 'snow', is_snow: true });

  assert.equal(daySunny.mode, 'day_sunny');
  assert.equal(daySunny.starAlpha, 1.0);
  assert.equal(daySunny.rainRipples, false);
  assert.equal(dawn.mode, 'dawn');
  assert.ok(dawn.starAlpha > 0.7);
  assert.equal(dusk.mode, 'dusk');
  assert.ok(dusk.starAlpha > 0.8);
  assert.equal(nightClear.mode, 'night_clear');
  assert.ok(nightClear.starAlpha > 0.4 && nightClear.starAlpha < 0.8);
  assert.equal(cloudy.starAlpha, 0, 'cloudy weather must turn off sunny water stars');
  assert.equal(rain.starAlpha, 0, 'rain weather must turn off sunny water stars');
  assert.equal(rain.rainRipples, true, 'rain weather must enable water raindrop ripples');
  assert.ok(rain.periodTicks < daySunny.periodTicks, 'rain surf should run slightly brisker');
  assert.equal(snow.starAlpha, 0, 'snow weather must turn off sunny water stars');
  assert.ok(snow.periodTicks > daySunny.periodTicks, 'snow surf should run slower and calmer');

  // Verify deterministic weatherHash eliminates linear-stride diagonal correlation in rain/snow
  assert.equal(typeof townRenderer.weatherHash, 'function');
  const xs = [];
  const ys = [];
  for (let i = 0; i < 64; i += 1) {
    const hx = townRenderer.weatherHash(i, 14);
    const hy = townRenderer.weatherHash(i, 15);
    assert.ok(hx >= 0 && hx < 1 && hy >= 0 && hy < 1, 'weatherHash must return [0, 1)');
    assert.equal(hx, townRenderer.weatherHash(i, 14), 'weatherHash must be deterministic');
    xs.push(hx);
    ys.push(hy);
  }
  const mx = xs.reduce((a, b) => a + b, 0) / xs.length;
  const my = ys.reduce((a, b) => a + b, 0) / ys.length;
  let num = 0;
  let dx2 = 0;
  let dy2 = 0;
  for (let i = 0; i < xs.length; i += 1) {
    num += (xs[i] - mx) * (ys[i] - my);
    dx2 += (xs[i] - mx) ** 2;
    dy2 += (ys[i] - my) ** 2;
  }
  const corr = Math.abs(num / Math.sqrt(dx2 * dy2));
  assert.ok(corr < 0.35, `weatherHash X/Y correlation too high: ${corr.toFixed(3)}`);

  // Verify 3-tier rain & snow intensity resolution and surf/splash palette scaling
  assert.equal(townRenderer.resolveWeatherIntensity({ condition: 'clear' }), '');
  assert.equal(townRenderer.resolveWeatherIntensity({ condition: 'rain', label: '毛毛雨', is_rain: true }), 'light');
  assert.equal(townRenderer.resolveWeatherIntensity({ condition: 'rain', label: '小雨', is_rain: true }), 'light');
  assert.equal(townRenderer.resolveWeatherIntensity({ condition: 'rain', label: '中雨', is_rain: true }), 'moderate');
  assert.equal(townRenderer.resolveWeatherIntensity({ condition: 'rain', label: '大雨', is_rain: true }), 'heavy');
  assert.equal(townRenderer.resolveWeatherIntensity({ condition: 'storm', label: '雷阵雨', is_rain: true }), 'heavy');
  assert.equal(townRenderer.resolveWeatherIntensity({ condition: 'snow', label: '小雪', is_snow: true }), 'light');
  assert.equal(townRenderer.resolveWeatherIntensity({ condition: 'snow', label: '中雪', is_snow: true }), 'moderate');
  assert.equal(townRenderer.resolveWeatherIntensity({ condition: 'snow', label: '大雪', is_snow: true }), 'heavy');
  assert.equal(townRenderer.resolveWeatherIntensity({ condition: 'rain', is_rain: true, intensity: 'heavy' }), 'heavy');

  const lightRain = townRenderer.resolveWaterPalette({ bucket: 'day' }, { condition: 'rain', label: '小雨', is_rain: true });
  const modRain = townRenderer.resolveWaterPalette({ bucket: 'day' }, { condition: 'rain', label: '中雨', is_rain: true });
  const heavyRain = townRenderer.resolveWaterPalette({ bucket: 'day' }, { condition: 'storm', label: '雷阵雨', is_rain: true });
  assert.ok(heavyRain.periodTicks < modRain.periodTicks && modRain.periodTicks < lightRain.periodTicks, 'heavier rain should drive brisker surf');
  assert.ok(heavyRain.foamScaleMul > modRain.foamScaleMul && modRain.foamScaleMul > lightRain.foamScaleMul, 'heavier rain should thicken surf foam');
  assert.equal(heavyRain.isStorm, true);

  const lightSnow = townRenderer.resolveWaterPalette({ bucket: 'day' }, { condition: 'snow', label: '小雪', is_snow: true });
  const heavySnow = townRenderer.resolveWaterPalette({ bucket: 'day' }, { condition: 'snow', label: '大雪', is_snow: true });
  assert.equal(lightSnow.snowMelts, true);
  assert.ok(heavySnow.periodTicks > lightSnow.periodTicks, 'heavier snow should yield calmer slower surf');
  assert.ok(heavySnow.meltAlpha > lightSnow.meltAlpha, 'heavier snow should strengthen melt micro-rings');

  // Verify Plan-2 Pelican Fountain basin spans & Y-sorted draw hook are wired
  assert.ok(Array.isArray(meta.town.fountainBasinSpans) && meta.town.fountainBasinSpans.length >= 50, 'town fountainBasinSpans must be populated');
  const rendererSrc = fs.readFileSync(path.join(rootDir, 'ui', 'life-town-renderer.js'), 'utf8');
  assert.match(rendererSrc, /drawPelicanFountainWaterV6/);
  assert.match(rendererSrc, /const maxLines = 3;/, 'drawSpeechBubble should wrap up to 3 lines without 22-char hard clipping');

  // Verify Town Board 3-tab drawer, Town Status overview, Mod toggle/delete & neighbor profile IPC hooks
  const htmlSrc = fs.readFileSync(path.join(rootDir, 'ui', 'index.html'), 'utf8');
  assert.match(htmlSrc, /id="life-board-town-status"/);
  assert.match(htmlSrc, /data-board-tab="residents"/);
  assert.match(htmlSrc, /data-board-tab="mods"/);
  assert.match(htmlSrc, /id="life-sandbox-mod-optgroup"/);
  assert.match(htmlSrc, /id="life-board-mcp-list"/);
  assert.match(htmlSrc, /data-mod-tab="installed"/);
  assert.match(htmlSrc, /data-mod-tab="gallery"/);
  assert.match(htmlSrc, /data-mod-tab="studio"/);
  const terrariumSrc = fs.readFileSync(path.join(rootDir, 'ui', 'life-terrarium.js'), 'utf8');
  assert.match(terrariumSrc, /function renderBoardTownStatus/);
  assert.match(terrariumSrc, /function renderBoardMcpList/);
  assert.match(terrariumSrc, /live_thought/);
  assert.match(terrariumSrc, /bond_tier/);
  assert.match(terrariumSrc, /function syncSandboxModBlueprintOptions/);
  assert.match(terrariumSrc, /function runModStudioPreview/);
  const preloadSrc = fs.readFileSync(path.join(rootDir, 'desktop', 'preload.js'), 'utf8');
  assert.match(preloadSrc, /lifeWorldMcpStatus/);
  assert.match(preloadSrc, /lifeWorldMcpBindingSave/);
  assert.match(preloadSrc, /lifeWorldMcpBindingTest/);
  assert.match(preloadSrc, /lifeWorldPluginsPreview/);
  assert.match(preloadSrc, /lifeWorldPluginsToggle/);
  assert.match(preloadSrc, /lifeWorldPluginsDelete/);
  assert.match(preloadSrc, /lifeWorldNeighbors/);
  assert.match(preloadSrc, /lifeWorldNeighborSave/);

  // Route A: 3-outdoor-map snow overlays (ground + roof/canopy + 19 blueprints) & 3-tier organic rain puddles!
  const layersDir = path.join(rootDir, 'ui', 'assets', 'town', 'hd', 'layers');
  for (const sId of ['town', 'west_peninsula', 'sandbox']) {
    const gSnow = path.join(layersDir, sId, 'weather_snow_ground.png');
    assert.ok(fs.existsSync(gSnow) && fs.statSync(gSnow).size > 20000, `missing winter ground overlay for ${sId}`);
  }
  for (const rel of [
    'assets/town/hd/layers/town/whale_loft.png',
    'assets/town/hd/layers/town/post_office_tea.png',
    'assets/town/hd/layers/west_peninsula/lighthouse.png',
    'assets/town/hd/layers/sandbox/buildings/cottage.png',
    'assets/town/hd/layers/sandbox/buildings/onsen_pavilion.png',
    'assets/town/hd/layers/sandbox/buildings/windmill.png',
  ]) {
    const k = townRenderer.snowOverlayKey(rel);
    assert.ok(fs.existsSync(path.join(layersDir, 'weather_snow', 'light', k)), `missing light snow cap ${k}`);
    assert.ok(fs.existsSync(path.join(layersDir, 'weather_snow', 'heavy', k)), `missing heavy snow cap ${k}`);
  }
  assert.equal(fs.existsSync(path.join(layersDir, 'weather_snow', 'light', 'west_peninsula__stargaze_deck_front.png')), false);

  // Verify 3-tier rain puddles across all 3 outdoor scenes + dynamic sandbox building exclusion!
  for (const sId of ['town', 'west_peninsula', 'sandbox']) {
    const list = townRenderer.OUTDOOR_RAIN_PUDDLES[sId];
    assert.ok(Array.isArray(list) && list.length >= 6, `${sId} must define outdoor puddles`);
    const tiers = new Set(list.map((p) => p[5]));
    assert.ok(tiers.has(1) && tiers.has(2) && tiers.has(3), `${sId} puddles must span light/moderate/heavy tiers`);
  }
  const sampleSpans = townRenderer.buildOrganicPuddleSpans(288, 185, 21, 5, 202);
  assert.ok(sampleSpans.length >= 6, 'organic puddle must produce multi-row pixel spans');
  // Tier gating: heavy-only town puddle (362, 194, minTier=3) inactive in light/moderate, active in heavy!
  assert.equal(townRenderer.isPointInActivePuddle('town', 362, 194, 'light', {}), false);
  assert.equal(townRenderer.isPointInActivePuddle('town', 362, 194, 'moderate', {}), false);
  assert.equal(townRenderer.isPointInActivePuddle('town', 362, 194, 'heavy', {}), true);
  // Sandbox building hides underlying puddle automatically!
  assert.equal(townRenderer.isPointInActivePuddle('sandbox', 228, 325, 'heavy', { sandbox: { structures: [] } }), true);
  assert.equal(
    townRenderer.isPointInActivePuddle('sandbox', 228, 325, 'heavy', {
      sandbox: { structures: [{ tx: 12, ty: 18, w: 5, h: 4 }] },
    }),
    false,
  );
  assert.match(rendererSrc, /function drawOutdoorRainPuddles\(/);
  assert.match(rendererSrc, /function drawSnowOverlayOnSprite\(/);
  assert.match(rendererSrc, /markKind = 'snow_step'/);
  assert.match(rendererSrc, /markKind = 'puddle_splash'/);
});

