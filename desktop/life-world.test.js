'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const rootDir = path.join(__dirname, '..');
const townRenderer = require('../ui/life-town-renderer');

function readModularRendererBundle() {
  const rels = [
    ['ui', 'town', 'renderer-scenes.js'],
    ['ui', 'town', 'renderer-fx.js'],
    ['ui', 'town', 'renderer-atlas.js'],
    ['ui', 'town', 'renderer-actors.js'],
    ['ui', 'life-town-renderer.js'],
  ];
  return rels.map((parts) => fs.readFileSync(path.join(rootDir, ...parts), 'utf8')).join('\n');
}

test('Nooki brand, LimeZu assets, weather picker, preload API, and trusted IPC channels are wired properly', () => {
  const html = fs.readFileSync(path.join(rootDir, 'ui', 'index.html'), 'utf8');
  for (const snippet of [
    '<title>栖隅 · Nooki</title>',
    '<strong>栖隅 · Nooki</strong>',
    'href="life-terrarium.css"',
    'src="town/renderer-scenes.js"',
    'src="town/renderer-fx.js"',
    'src="town/renderer-atlas.js"',
    'src="town/renderer-actors.js"',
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
  const rendererJs = readModularRendererBundle();
  assert.doesNotMatch(terrariumJs, /\.innerHTML\s*=/);
  assert.doesNotMatch(rendererJs, /\.innerHTML\s*=/);
  const idxScenes = html.indexOf('src="town/renderer-scenes.js"');
  const idxFx = html.indexOf('src="town/renderer-fx.js"');
  const idxAtlas = html.indexOf('src="town/renderer-atlas.js"');
  const idxActors = html.indexOf('src="town/renderer-actors.js"');
  const idxEntry = html.indexOf('src="life-town-renderer.js"');
  assert.ok(idxScenes > 0 && idxScenes < idxFx && idxFx < idxAtlas && idxAtlas < idxActors && idxActors < idxEntry,
    'renderer submodules must load in dependency order before life-town-renderer.js');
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
  const rendererText = readModularRendererBundle();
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
  assert.equal(townRenderer.WALK_GRIDS.teashop[10][1], 0, 'teashop left flower vase console [1, 10] must be blocked');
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
    ['teashop', [[4, 5], [14, 9], [12, 6], [6, 10], [14, 11]]],
    ['library', [[4, 6], [3, 6], [8, 6], [12, 6], [15, 8], [15, 6], [8, 8]]],
    ['home', [[16, 20], [12, 20], [20, 8], [24, 10], [24, 21], [38, 12], [39, 25]]],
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
  const rendererSrc = readModularRendererBundle();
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

test('modularized renderer executes renderWorld, renderMiniTerrarium, renderMinimap across all 6 scenes cleanly', () => {
  const makeMockCtx = () => {
    const noop = () => {};
    return {
      save: noop, restore: noop, scale: noop, translate: noop, setTransform: noop,
      clearRect: noop, fillRect: noop, strokeRect: noop, beginPath: noop, closePath: noop,
      moveTo: noop, lineTo: noop, arc: noop, ellipse: noop, rect: noop, clip: noop,
      fill: noop, stroke: noop, setLineDash: noop, drawImage: noop, fillText: noop,
      measureText: (t) => ({ width: String(t || '').length * 6 }),
      createRadialGradient: () => ({ addColorStop: noop }),
      createLinearGradient: () => ({ addColorStop: noop }),
      quadraticCurveTo: noop,
    };
  };
  const makeCanvas = () => ({ width: 0, height: 0, getContext: () => makeMockCtx() });

  const r = townRenderer.createRenderer();
  const weathers = [
    { condition: 'clear', is_rain: false, is_snow: false },
    { condition: 'rain', intensity: 'heavy', is_rain: true, is_snow: false },
    { condition: 'snow', intensity: 'heavy', is_rain: false, is_snow: true },
  ];
  for (const sceneId of ['home', 'town', 'sandbox', 'west_peninsula', 'teashop', 'library', 'vinyl_room']) {
    const worldCanvas = makeCanvas();
    const miniCanvas = makeCanvas();
    const mapCanvas = makeCanvas();
    r.ensureSceneAssets(sceneId, { snow: true });
    for (const weather of weathers) {
      const state = {
        scene: sceneId,
        location: 'sofa',
        weather,
        sandbox: { tiles: { '10,12': 'cobble', '11,12': 'pond' }, structures: [], fences: [] },
      };
      const cam = r.renderWorld(worldCanvas, {
        sceneId,
        cssW: 640,
        cssH: 400,
        focusX: 180,
        focusY: 160,
        animTick: 42,
        state,
        player: { x: 160, y: 160, facing: 'down', moving: true, visible: true, label: '旅人', trail: [{ x: 155, y: 160, bornAt: Date.now() }] },
        npc: { x: 190, y: 160, facing: 'left', moving: true, visible: true, scene: sceneId, label: '鲸鱼娘', bubbleText: '测试台词一句' },
        neighbors: [{ id: 'claude', name: 'Claude', x: 210, y: 165, facing: 'right', moving: false, visible: true, scene: sceneId }],
        showBubble: true,
      });
      assert.ok(cam && cam.worldW > 0 && cam.worldH > 0, `renderWorld failed for ${sceneId}`);
      r.renderMiniTerrarium(miniCanvas, {
        sceneId,
        animTick: 42,
        state,
        npc: { x: 190, y: 160, facing: 'down', moving: false, visible: true, scene: sceneId, label: '鲸鱼娘', bubbleText: '嗨' },
      });
      if (sceneId !== 'home') {
        r.renderMinimap(mapCanvas, { sceneId, state, camera: cam });
      }
    }
    r.triggerCelebrationFx('fireworks_tea', 180, 160, sceneId);
    r.releaseUnusedAssets([sceneId], { keepSnow: false });
  }
  r.releaseUnusedAssets([], { keepSnow: false });
});

test('Phase A1 neighbor 1v1 IPC, preload, Library Shelf 3 bond chronicle, atlas partial-prop guard, and zero innerHTML', () => {
  const preloadSrc = fs.readFileSync(path.join(rootDir, 'desktop', 'preload.js'), 'utf8');
  assert.match(preloadSrc, /lifeWorldNeighborInteract:/);
  assert.match(preloadSrc, /lifeWorldNeighborMemoryDelete:/);

  const ipcSrc = fs.readFileSync(path.join(rootDir, 'desktop', 'ipc-chat.js'), 'utf8');
  assert.match(ipcSrc, /ipcMain\.handle\('life-world:neighbor-interact',\s*async \(event, payload\) => \{\s*if \(!deps\.isTrustedMainFrame\(event\)\)/);
  assert.match(ipcSrc, /ipcMain\.handle\('life-world:neighbor-memory-delete',\s*async \(event, payload\) => \{\s*if \(!deps\.isTrustedMainFrame\(event\)\)/);

  const libSrc = fs.readFileSync(path.join(rootDir, 'ui', 'town', 'library-panel.js'), 'utf8');
  assert.match(libSrc, /id: 'chron:bonds'/);
  assert.match(libSrc, /id: 'chron:milestones'/);
  assert.match(libSrc, /邻里羁绊与来往录/);
  assert.match(libSrc, /life-lib-delete-btn/);

  const atlasSrc = fs.readFileSync(path.join(rootDir, 'ui', 'town', 'renderer-atlas.js'), 'utf8');
  assert.match(atlasSrc, /if \(!img \|\| !img\.complete \|\| img\.naturalWidth <= 0\) continue;/);

  for (const rel of [
    ['ui', 'life-terrarium.js'],
    ['ui', 'town', 'library-panel.js'],
    ['ui', 'town', 'renderer-atlas.js'],
  ]) {
    const src = fs.readFileSync(path.join(rootDir, ...rel), 'utf8');
    assert.equal(/\binnerHTML\b/.test(src), false, `${rel.join('/')} must not use innerHTML`);
  }

  // Dedicated Neighbor Mini-Chat Modal + Teashop/Library rooftop-vs-street shadow-clone prevention!
  const htmlSrc = fs.readFileSync(path.join(rootDir, 'ui', 'index.html'), 'utf8');
  assert.match(htmlSrc, /id="life-neighbor-chat-panel"/);
  assert.match(htmlSrc, /id="life-nb-chat-messages"/);
  const terrariumSrc = fs.readFileSync(path.join(rootDir, 'ui', 'life-terrarium.js'), 'utf8');
  assert.match(terrariumSrc, /function openNeighborChatModal\(/);
  assert.match(terrariumSrc, /function getEffectiveNpcScene\(/);

  // Verify resolveEffectiveCompanionScene routes town:cafe -> teashop & town:bookstore -> library (unless outdoor theater!)
  assert.equal(
    townRenderer.resolveEffectiveCompanionScene({ scene: 'town', location: 'town:cafe' }),
    'teashop',
  );
  assert.equal(
    townRenderer.resolveEffectiveCompanionScene({ scene: 'town', location: 'town:bookstore' }),
    'library',
  );
  assert.equal(
    townRenderer.resolveEffectiveCompanionScene({
      scene: 'town',
      location: 'town:cafe',
      active_theater: { active: true, scene: 'town', participants: ['deepseek', 'qwen'] },
    }),
    'town',
  );
  assert.equal(
    townRenderer.resolveEffectiveCompanionScene({ scene: 'town', location: 'town:board' }),
    'town',
  );
  assert.equal(
    townRenderer.resolveEffectiveCompanionScene({ scene: 'town', location: 'town:vinyl_kiosk' }),
    'vinyl_room',
  );
});

test('Phase A2 Grok Vinyl Studio (vinyl_room) assets, wall air-walls, BFS walkability, SMTC module & trusted IPC', () => {
  // 1. Verify all 10 layered PNG assets exist for vinyl_room
  const vinylDir = path.join(rootDir, 'ui', 'assets', 'town', 'hd', 'layers', 'vinyl_room');
  for (const fn of [
    'ground.png', 'dj_console.png', 'dj_stool.png', 'vinyl_rack_fl.png', 'vinyl_rack_fr.png',
    'vinyl_crate_l.png', 'lounge_sofa.png', 'lounge_table.png', 'speaker_l.png', 'speaker_r.png',
  ]) {
    const full = path.join(vinylDir, fn);
    assert.ok(fs.existsSync(full) && fs.statSync(full).size > 500, `missing vinyl_room asset ${fn}`);
  }

  // 2. Verify 24x16 walk grid: walls are strictly 0 (no wall climbing!), Grok DJ booth [4,11] & all standTiles reachable via BFS
  const def = townRenderer.SCENES.vinyl_room;
  const grid = townRenderer.WALK_GRIDS.vinyl_room;
  assert.equal(def.cols, 24);
  assert.equal(def.rows, 16);
  for (let x = 0; x < 24; x += 1) {
    for (let y = 0; y <= 5; y += 1) assert.equal(grid[y][x], 0, `north wall (${x},${y}) must be blocked`);
    for (let y = 14; y <= 15; y += 1) assert.equal(grid[y][x], 0, `south wall (${x},${y}) must be blocked`);
  }
  for (let y = 0; y < 16; y += 1) {
    assert.equal(grid[y][0], 0, `west wall (0,${y}) must be blocked`);
    assert.equal(grid[y][1], 0, `west wall (1,${y}) must be blocked`);
    assert.equal(grid[y][22], 0, `east wall (22,${y}) must be blocked`);
    assert.equal(grid[y][23], 0, `east wall (23,${y}) must be blocked`);
  }
  assert.equal(grid[10][4], 1, 'Grok DJ booth [4,10] must be walkable');
  // Refined vinyl browsing aisle & half-tile velvet sofa seating (zero clipping!)
  assert.equal(grid[6][18], 1, 'vinyl browsing aisle (18,6) should be walkable behind front racks');
  assert.equal(grid[11][18], 1, 'sofa cushion seating tile (18,11) above coffee table should be walkable');
  assert.equal(grid[13][16], 1, 'left lounge Persian rug (16,13) should be walkable');
  assert.equal(grid[13][21], 1, 'right lounge Persian rug (21,13) should be walkable');
  assert.equal(grid[12][18], 0, 'round coffee table upper edge (18,12) must remain blocked');
  assert.equal(grid[13][18], 0, 'round coffee table lower edge (18,13) must remain blocked');
  assert.equal(grid[11][16], 0, 'left vacuum-tube speaker base (16,11) must remain blocked');
  assert.equal(grid[11][21], 0, 'right vacuum-tube speaker base (21,11) must remain blocked');
  const door = def.doorTile;
  for (const obj of def.objects) {
    const p = townRenderer.findGridPath('vinyl_room', door, obj.standTile);
    assert.ok(p.length > 0, `vinyl_room BFS failed from door to ${obj.id} standTile ${obj.standTile}`);
  }

  // 3. Verify Windows SMTC helper normalization + IPC trust boundaries + ambient vinyl presets
  const mediaCtrl = require(path.join(rootDir, 'desktop', 'media-control.js'));
  assert.equal(mediaCtrl.formatAppName('cloudmusic.exe'), '网易云音乐');
  assert.equal(mediaCtrl.formatAppName('QQMusic.exe'), 'QQ 音乐');
  assert.equal(mediaCtrl.formatAppName('Spotify.exe'), 'Spotify');
  assert.equal(mediaCtrl.normalizeStatus('Playing'), 'playing');
  assert.equal(mediaCtrl.normalizeStatus('Paused'), 'paused');

  const preloadSrc = fs.readFileSync(path.join(rootDir, 'desktop', 'preload.js'), 'utf8');
  for (const fn of ['mediaStatus', 'mediaControl', 'lifeWorldVinylCatalog', 'lifeWorldVinylBuy', 'lifeWorldVinylRecommend', 'lifeWorldVinylJam']) {
    assert.match(preloadSrc, new RegExp(`${fn}:`));
  }
  const ipcSrc = fs.readFileSync(path.join(rootDir, 'desktop', 'ipc-chat.js'), 'utf8');
  for (const ch of ['media:status', 'media:control', 'life-world:vinyl-catalog', 'life-world:vinyl-buy', 'life-world:vinyl-recommend', 'life-world:vinyl-jam']) {
    assert.match(ipcSrc, new RegExp(`ipcMain\\.handle\\('${ch}',\\s*async \\(event[^)]*\\) => \\{\\s*if \\(!deps\\.isTrustedMainFrame\\(event\\)\\)`));
  }

  const ambient = require(path.join(rootDir, 'ui', 'town', 'ambient-audio.js'));
  assert.equal(Object.keys(ambient.VINYL_AMBIENT_PRESETS).length, 4);
  const mix = ambient.resolveSoundscapeMix({ scene: 'home', vinylPreset: 'vinyl_rain_lofi' });
  assert.equal(mix.vinylPreset, 'vinyl_rain_lofi');
  assert.equal(mix.chordMode, 'lofi');

  const htmlSrc = fs.readFileSync(path.join(rootDir, 'ui', 'index.html'), 'utf8');
  assert.match(htmlSrc, /id="life-town-scene-vinyl_room"/);
  assert.match(htmlSrc, /id="life-vinyl-dj-panel"/);
  assert.match(htmlSrc, /id="life-vinyl-shop-panel"/);
});

test('Pixel-level collision boxes (blockedPxRects), 4-room reachability, home actorScale=1.55 & bubble clamping', () => {
  // 1. Verify all 4 indoor rooms define blockedPxRects and every object standTile & locationSpot is BFS-reachable from doorTile
  for (const sId of ['vinyl_room', 'teashop', 'library', 'home']) {
    const def = townRenderer.SCENES[sId];
    assert.ok(Array.isArray(def.blockedPxRects) && def.blockedPxRects.length >= 10, `${sId} must define blockedPxRects`);
    for (const obj of def.objects || []) {
      const p = townRenderer.findGridPath(sId, def.doorTile, obj.standTile);
      assert.ok(p.length > 0, `${sId} BFS failed to object ${obj.id} standTile ${obj.standTile}`);
      const c = townRenderer.tileCenterPx(obj.standTile);
      assert.equal(townRenderer.isWalkablePx(sId, c.x, c.y), true, `${sId} ${obj.id} standTile center (${c.x},${c.y}) must be pixel-walkable`);
    }
    for (const [loc, tile] of Object.entries(def.locationSpots || {})) {
      const p = townRenderer.findGridPath(sId, def.doorTile, tile);
      assert.ok(p.length > 0, `${sId} BFS failed to locationSpot ${loc} (${tile})`);
      const c = townRenderer.tileCenterPx(tile);
      assert.equal(townRenderer.isWalkablePx(sId, c.x, c.y), true, `${sId} spot ${loc} center (${c.x},${c.y}) must be pixel-walkable`);
    }
  }

  // 2. Grok vinyl_room: sofa backrest blocked, seat cushion walkable, coffee table blocked, footY lowered
  assert.equal(townRenderer.isWalkablePx('vinyl_room', 304, 178), false, 'vinyl_room sofa backrest must be blocked');
  assert.equal(townRenderer.isWalkablePx('vinyl_room', 304, 190), true, 'vinyl_room sofa seat cushion must be open');
  assert.equal(townRenderer.isWalkablePx('vinyl_room', 304, 207), false, 'vinyl_room coffee table must stop face-burying');
  assert.equal(townRenderer.SCENE_LAYER_CONFIGS.vinyl_room.props.find((p) => p.id === 'lounge_sofa').footY, 184);

  // 3. Qwen teashop: velvet armchairs, flower vases, window bench, south wall blocked; narrow behind-bar corridor & right entry open
  assert.equal(townRenderer.isWalkablePx('teashop', 250, 165), false, 'teashop lower velvet armchair must be blocked');
  assert.equal(townRenderer.isWalkablePx('teashop', 250, 108), false, 'teashop upper velvet armchair must be blocked');
  assert.equal(townRenderer.isWalkablePx('teashop', 354, 185), false, 'teashop right flower vase must be blocked');
  assert.equal(townRenderer.isWalkablePx('teashop', 190, 96), false, 'teashop bay window bench must be blocked');
  assert.equal(townRenderer.isWalkablePx('teashop', 100, 214), false, 'teashop south dark wall must be blocked');
  assert.equal(townRenderer.isWalkablePx('teashop', 76, 88), true, 'teashop behind-bar narrow corridor must be walkable for Qwen & player');
  assert.equal(townRenderer.isWalkablePx('teashop', 162, 96), true, 'teashop narrow bar entry beside lucky cat must be walkable');
  assert.equal(townRenderer.isWalkablePx('teashop', 76, 76), false, 'teashop back bar shelf must remain blocked');
  assert.equal(townRenderer.isWalkablePx('teashop', 76, 110), false, 'teashop marble cake showcase must remain blocked');

  // 4. Claude library: south wall & window bench strictly blocked
  assert.equal(townRenderer.isWalkablePx('library', 132, 212), false, 'library south wall must be blocked');
  assert.equal(townRenderer.isWalkablePx('library', 190, 96), false, 'library window bench must be blocked');
  assert.equal(townRenderer.isWalkablePx('library', 132, 196), true, 'library south floor before wall must be walkable');

  // 5. Home apartment: actorScale=1.55, sofa sit-in cushion, all 5 doorways open, 5 user-audited walls/pillars aligned
  assert.equal(townRenderer.SCENES.home.actorScale, 1.55);
  assert.equal(townRenderer.SCENE_LAYER_CONFIGS.home.props.find((p) => p.id === 'sofa').footY, 330);
  assert.equal(townRenderer.isWalkablePx('home', 260, 315), false, 'home sofa backrest must be blocked');
  assert.equal(townRenderer.isWalkablePx('home', 260, 342), true, 'home sofa seat cushion must be open');
  assert.equal(townRenderer.isWalkablePx('home', 260, 365), false, 'home coffee table must be blocked');
  assert.equal(townRenderer.isWalkablePx('home', 86, 340), false, 'home living room west wall x<92 must be blocked');
  assert.equal(townRenderer.isWalkablePx('home', 165, 165), false, 'home bed right edge must be blocked');
  assert.equal(townRenderer.isWalkablePx('home', 384, 130), false, 'home sunroom window table must be blocked');
  assert.equal(townRenderer.isWalkablePx('home', 536, 98), false, 'home study bookshelf left edge must be blocked');
  assert.equal(townRenderer.isWalkablePx('home', 202, 224), true, 'home bedroom south doorway x=158..212 must be open');
  assert.equal(townRenderer.isWalkablePx('home', 268, 202), false, 'home bedroom/sunroom vertical pillar cap must be blocked');
  assert.equal(townRenderer.isWalkablePx('home', 492, 204), false, 'home middle pillar left trim must be blocked');
  assert.equal(townRenderer.isWalkablePx('home', 492, 420), false, 'home lower pillar left trim must be blocked');
  assert.equal(townRenderer.isWalkablePx('home', 650, 260), false, 'home study-foyer doorway right frame must be blocked');
  assert.equal(townRenderer.isWalkablePx('home', 620, 260), true, 'home study-foyer doorway x=592..646 must be open');

  // 6. Verify Grok stage jam no longer duplicates Grok's spoken line onto player bubble + viewport bubble clamping wired
  const terrariumSrc = fs.readFileSync(path.join(rootDir, 'ui', 'life-terrarium.js'), 'utf8');
  assert.match(terrariumSrc, /敲了一段利落的爵士鼓过门/);
  assert.equal(/showSelfFeedback\(`🎵 \$\{res\.reply\}/.test(terrariumSrc), false, 'playVinylStageInstrument must not duplicate res.reply onto player');
  const actorsSrc = fs.readFileSync(path.join(rootDir, 'ui', 'town', 'renderer-actors.js'), 'utf8');
  assert.match(actorsSrc, /function drawSpeechBubble\(ctx, anchorX, anchorY, text, worldW, bounds = null\)/);
  assert.match(actorsSrc, /Math\.max\(minX \+ 4, Math\.min\(maxX - boxW - 4/);
});

test('Phase 1 Living World: InterestZone sampling, actor-autonomy.js micro-behaviors, passing greetings & icon emotes', () => {
  const autonomy = require(path.join(rootDir, 'ui', 'town', 'actor-autonomy.js'));
  const autonomySrc = fs.readFileSync(path.join(rootDir, 'ui', 'town', 'actor-autonomy.js'), 'utf8');
  assert.equal(/\binnerHTML\b/.test(autonomySrc), false, 'actor-autonomy.js must not use innerHTML');

  const htmlSrc = fs.readFileSync(path.join(rootDir, 'ui', 'index.html'), 'utf8');
  assert.match(htmlSrc, /<script src="town\/actor-autonomy\.js"><\/script>/);

  // 1. Every InterestZone across all 7 scenes must sample collision-free walkable tiles!
  for (const sId of ['home', 'teashop', 'library', 'vinyl_room', 'town', 'west_peninsula', 'sandbox']) {
    const zones = townRenderer.listInterestZones(sId);
    assert.ok(Array.isArray(zones) && zones.length >= 1, `${sId} must define InterestZones`);
    for (const z of zones) {
      const pick = townRenderer.sampleInterestZoneTile(sId, z.id, [], {}, [], () => 0.35);
      assert.ok(pick && Array.isArray(pick.tile), `InterestZone ${sId}/${z.id} failed to sample a walkable tile`);
      assert.equal(townRenderer.isWalkablePx(sId, pick.x, pick.y), true, `sampled point (${pick.x},${pick.y}) in ${sId}/${z.id} must be walkable`);
    }
  }
  // Micro-step pacing stays within 1–2.5 tiles and respects blockedPxRects
  const pace = townRenderer.sampleMicroStepInZone('library', 'library:librarian_seat', 72, 109, [], {}, [], () => 0.5);
  assert.ok(pace && Math.hypot(pace.x - 72, pace.y - 109) >= 12 && Math.hypot(pace.x - 72, pace.y - 109) <= 44);

  // 2. Speed tiers & en-route detour checkpoint
  assert.equal(autonomy.getSpeedTierMultiplier('stroll'), 0.75);
  assert.equal(autonomy.getSpeedTierMultiplier('normal'), 1.0);
  assert.equal(autonomy.getSpeedTierMultiplier('hurry'), 1.25);
  const shortPath = Array.from({ length: 10 }, (_, i) => [10 + i, 15]);
  assert.equal(autonomy.findDetourCheckpoint('town', shortPath, townRenderer.SCENE_SCENIC_STOPS.town, () => 0.05), null);
  const longPath = Array.from({ length: 20 }, (_, i) => [10 + i, 19]);
  const detour = autonomy.findDetourCheckpoint('town', longPath, townRenderer.SCENE_SCENIC_STOPS.town, () => 0.05);
  assert.ok(detour && detour.pauseIndex >= 3 && detour.pauseMs >= 3000 && detour.pauseMs <= 5000);

  // 3. Pair-customized 0-Token passing greetings + 90s cooldown + staggered reply
  const [gA, gB] = autonomy.pickPairGreeting('claude', 'grok', () => 0.1);
  assert.ok(gA.length >= 3 && gB.length >= 3);

  const npc = { id: 'npc', x: 200, y: 160, facing: 'down', visible: true, moving: true, path: [[15, 10]], bubbleText: '', bubbleExpiresAt: 0, iconEmote: '', iconEmoteExpiresAt: 0 };
  const qwen = { id: 'qwen', x: 224, y: 160, facing: 'down', visible: true, moving: true, path: [[10, 10]], bubbleText: '', bubbleExpiresAt: 0, iconEmote: '', iconEmoteExpiresAt: 0 };
  const player = { x: 200, y: 260, visible: true };
  let curMode = 'visit';
  let curWeather = { condition: 'clear', is_rain: false, is_snow: false };
  let curScene = 'town';
  let curCursor = null;
  let walkedCalls = 0;

  const ctrl = autonomy.createAutonomyController({
    renderer: townRenderer,
    getWorldState: () => ({ weather: curWeather, activity_state: 'idle' }),
    getObjectsCatalog: () => [],
    getViewScene: () => curScene,
    getViewMode: () => curMode,
    getPlayer: () => player,
    getNpc: () => npc,
    getVisibleNeighbors: () => [qwen],
    getCursorWorld: () => curCursor,
    walkActorToTile: (a, _s, tile) => { walkedCalls += 1; a.path = [tile]; },
    pickFreeTileNear: (_s, tile) => tile,
    rand: () => 0.1,
  });

  const t0 = 100_000;
  ctrl.stepAutonomy(t0, true);
  assert.ok(npc.bubbleText.length >= 3, 'passing greeting should pop line A immediately');
  assert.equal(ctrl.isActorPaused(npc, t0 + 500), true, 'actor A should pause during passing greeting');
  assert.equal(ctrl.isActorPaused(qwen, t0 + 500), true, 'actor B should pause during passing greeting');
  assert.equal(npc.facing, 'right');
  assert.equal(qwen.facing, 'left');
  // 950ms later, staggered comeback fires on B!
  ctrl.stepAutonomy(t0 + 950, false);
  assert.ok(qwen.bubbleText.length >= 3, 'actor B staggered comeback should fire ~900ms later');

  // 4. Player presence reaction (Visit Mode <2.5 tiles + 20s cooldown)
  npc.bubbleText = '';
  qwen.bubbleText = '';
  player.x = 200;
  player.y = 180;
  ctrl.stepAutonomy(t0 + 5000, true);
  assert.ok(npc.iconEmote.length > 0, 'actor should react with icon emote when Lantern Visitor approaches <2.5 tiles');
  assert.equal(npc.facing, 'down');

  // 5. Terrarium hover reaction (>0.6s continuous cursor hover)
  curMode = 'terrarium';
  qwen.iconEmote = '';
  curCursor = { x: 224, y: 150 };
  ctrl.stepAutonomy(t0 + 30_000, true);
  assert.equal(qwen.iconEmote, '', 'brief hover <0.6s must not trigger twitchy reaction');
  ctrl.stepAutonomy(t0 + 30_700, true);
  assert.ok(qwen.iconEmote.length > 0, 'continuous hover >=0.6s should trigger gentle presence icon');

  // 6. Outdoor rain shelter dash (1.25x speed + umbrella icon!)
  walkedCalls = 0;
  curWeather = { condition: 'rain', is_rain: true, is_snow: false };
  npc.x = 200;
  npc.y = 320;
  ctrl.stepAutonomy(t0 + 32_000, true);
  assert.ok(walkedCalls >= 1, 'rain onset outdoors should steer residents toward shelter');
  assert.equal(ctrl.getActorSpeedPx(npc, 48, 'town'), 60, 'hurrying to shelter must use 1.25x speed multiplier');
  assert.equal(npc.iconEmote, '☔');
});

test('Phase 2 Spontaneous Duo Theater: proximity cluster, 1.5s warmup, inline interject & trusted IPC', async () => {
  const theaterMod = require(path.join(rootDir, 'ui', 'town', 'theater-controller.js'));
  const theaterSrc = fs.readFileSync(path.join(rootDir, 'ui', 'town', 'theater-controller.js'), 'utf8');
  assert.equal(/\binnerHTML\b/.test(theaterSrc), false, 'theater-controller.js must not use innerHTML');

  const htmlSrc = fs.readFileSync(path.join(rootDir, 'ui', 'index.html'), 'utf8');
  assert.match(htmlSrc, /<script src="town\/theater-controller\.js"><\/script>/);
  assert.match(htmlSrc, /id="life-theater-interject-input"/);
  assert.match(htmlSrc, /id="life-theater-interject-send"/);

  const preloadSrc = fs.readFileSync(path.join(rootDir, 'desktop', 'preload.js'), 'utf8');
  assert.match(preloadSrc, /lifeWorldTheaterInterjectReply:/);
  const ipcSrc = fs.readFileSync(path.join(rootDir, 'desktop', 'ipc-chat.js'), 'utf8');
  assert.match(ipcSrc, /ipcMain\.handle\('life-world:theater-interject-reply',\s*async \(event, payload\) => \{\s*if \(!deps\.isTrustedMainFrame\(event\)\)/);

  // 1. Proximity detection: <4 tiles triggers duo_chat (75%) or trio (25%)
  const qwen = { id: 'qwen', x: 200, y: 150, visible: true, facing: 'down' };
  const grok = { id: 'grok', x: 240, y: 150, visible: true, facing: 'down' };
  const claude = { id: 'claude', x: 220, y: 175, visible: true, facing: 'down' };
  const duo = theaterMod.detectProximityCluster([qwen, grok, claude], 16, () => 0.4);
  assert.equal(duo.mode, 'duo_chat');
  assert.deepEqual(duo.participants, ['qwen', 'grok']);
  const trio = theaterMod.detectProximityCluster([qwen, grok, claude], 16, () => 0.85);
  assert.equal(trio.mode, 'standard');
  assert.equal(trio.participants.length, 3);

  // 2. Cooldown range strictly 45–90 min
  assert.equal(theaterMod.nextCooldownMs(() => 0), 45 * 60 * 1000);
  assert.ok(theaterMod.nextCooldownMs(() => 0.9999) <= 90 * 60 * 1000);

  // 3. On-demand 1.5s warmup sets 💬 icon emote & fires silent duo_chat trigger after warmup
  let triggeredPayload = null;
  let interjectPayload = null;
  const emotes = [];
  const ctrl = theaterMod.createTheaterController({
    renderer: townRenderer,
    autonomyCtrl: { setIconEmote: (a, icon) => emotes.push([a.id, icon]), getRec: () => ({ pauseUntil: 0 }) },
    getWorldState: () => ({ activity_state: 'idle', active_theater: null }),
    getViewScene: () => 'teashop',
    getViewMode: () => 'visit',
    isTownMode: () => true,
    isTheaterBusy: () => false,
    getPlayer: () => ({ x: 220, y: 210, visible: true }),
    getNpc: () => null,
    getVisibleNeighbors: () => [qwen, grok],
    triggerSpontaneousTheater: async (opts) => { triggeredPayload = opts; },
    submitInterjectReply: async (line, ctx) => { interjectPayload = { line, ctx }; return { ok: true }; },
    getStorage: () => null,
    rand: () => 0.3,
  });

  const t0 = 500_000;
  ctrl.setNextEligibleForTest(t0 - 1000);
  const startedWarmup = ctrl.step(t0, true);
  assert.equal(startedWarmup, true);
  assert.equal(triggeredPayload, null, 'must wait 1.5s warmup before firing director');
  assert.deepEqual(emotes, [['qwen', '💬'], ['grok', '💬']]);
  ctrl.step(t0 + 1600, false);
  assert.ok(triggeredPayload && triggeredPayload.mode === 'duo_chat' && triggeredPayload.silent === true);
  assert.equal(triggeredPayload.location, 'teashop:booths');

  // 4. Mid-stream inline interject immediately turns participants toward player & submits reply
  const rep = await ctrl.runInlineInterject('我也想喝全糖去冰！', { sceneId: 'sc1', participants: ['qwen', 'grok'], location: 'teashop:booths' });
  assert.equal(rep.ok, true);
  assert.equal(interjectPayload.line, '我也想喝全糖去冰！');
  assert.equal(qwen.facing, 'down', 'participants should turn toward player below');
  assert.equal(grok.facing, 'down');
});

test('Phase 3 0-Token Cross-Screen Desktop Reactions: 6-rule state machine, ambient ducking, traces & zero innerHTML', async () => {
  const { createDesktopSignalTracker } = require(path.join(rootDir, 'desktop', 'desktop-signals.js'));
  const reactionsMod = require(path.join(rootDir, 'ui', 'town', 'desktop-reactions.js'));
  const ambientMod = require(path.join(rootDir, 'ui', 'town', 'ambient-audio.js'));

  const reactionsSrc = fs.readFileSync(path.join(rootDir, 'ui', 'town', 'desktop-reactions.js'), 'utf8');
  assert.equal(/\binnerHTML\b/.test(reactionsSrc), false, 'desktop-reactions.js must not use innerHTML');

  const htmlSrc = fs.readFileSync(path.join(rootDir, 'ui', 'index.html'), 'utf8');
  assert.match(htmlSrc, /<script src="town\/desktop-reactions\.js"><\/script>/);
  const preloadSrc = fs.readFileSync(path.join(rootDir, 'desktop', 'preload.js'), 'utf8');
  assert.match(preloadSrc, /onDesktopReaction:/);
  const rendererSrc = readModularRendererBundle();
  assert.match(rendererSrc, /function drawMediaSnackPlatter\(/);
  assert.match(rendererSrc, /function drawOfflineTraceProp\(/);

  // 1. State machine: all 6 rules + cooldowns + privacy/desktop safety
  let clock = 10_000_000;
  const tracker = createDesktopSignalTracker({ now: () => clock });

  // Rule 1: Gaming silent during 16m session, greets on exit, respects 2h cooldown
  assert.deepEqual(tracker.ingest({ category: 'game', process: 'eldenring.exe', is_gaming: true, game_name: '艾尔登法环', is_window_fullscreen: true }), []);
  clock += 16 * 60_000;
  assert.deepEqual(tracker.ingest({ category: 'game', process: 'eldenring.exe', is_gaming: true, game_name: '艾尔登法环', is_window_fullscreen: true }), []);
  clock += 5_000;
  const exitEvs = tracker.ingest({ category: 'desktop', process: 'explorer.exe', is_gaming: false });
  assert.equal(exitEvs.length, 1);
  assert.equal(exitEvs[0].type, 'game_exit');
  assert.equal(exitEvs[0].gameName, '艾尔登法环');
  // Re-entering and exiting within 2h cooldown must stay silent
  clock += 60_000;
  tracker.ingest({ category: 'game', process: 'eldenring.exe', is_gaming: true, game_name: '艾尔登法环' });
  clock += 16 * 60_000;
  assert.equal(tracker.ingest({ category: 'desktop', process: 'explorer.exe', is_gaming: false }).filter((e) => e.type === 'game_exit').length, 0);

  // Rule 2a: Deep flow >= 40m -> quiet mode start & water-break greet on leave
  clock += 10_000;
  tracker.ingest({ category: 'dev', process: 'code.exe', idle_seconds: 2 });
  clock += 41 * 60_000;
  const flowStart = tracker.ingest({ category: 'dev', process: 'code.exe', idle_seconds: 5 });
  assert.ok(flowStart.some((e) => e.type === 'deep_flow_start'));
  clock += 5_000;
  const flowEnd = tracker.ingest({ category: 'leisure', process: 'chrome.exe', idle_seconds: 1 });
  assert.ok(flowEnd.some((e) => e.type === 'deep_flow_end' && e.shouldGreet === true));

  // Rule 2b: Rapid switching >= 14 switches within 60s
  let rapidHit = false;
  for (let i = 0; i < 16; i += 1) {
    clock += 2_000;
    const evs = tracker.ingest({ category: i % 2 === 0 ? 'browser' : 'office', process: i % 2 === 0 ? 'chrome.exe' : 'wps.exe' });
    if (evs.some((e) => e.type === 'rapid_switch')) rapidHit = true;
  }
  assert.equal(rapidHit, true, '>=14 switches in 60s should emit rapid_switch');

  // Rule 3: Media fullscreen 3-way check
  clock += 5_000;
  const fsOn = tracker.ingest({ category: 'media', process: 'potplayermini64.exe', is_window_fullscreen: true, is_video_player: true });
  assert.ok(fsOn.some((e) => e.type === 'media_fullscreen' && e.active === true));
  clock += 5_000;
  const fsOff = tracker.ingest({ category: 'desktop', process: 'explorer.exe', is_window_fullscreen: false });
  assert.ok(fsOff.some((e) => e.type === 'media_fullscreen' && e.active === false));

  // Rule 4a: Low battery (desktop null auto-skips; laptop <20% speaks once per discharge cycle)
  clock += 5_000;
  assert.equal(tracker.ingest({ category: 'desktop', process: 'explorer.exe', battery_pct: null, power_plugged: null }).filter((e) => e.type === 'low_battery').length, 0);
  clock += 5_000;
  const low1 = tracker.ingest({ category: 'desktop', process: 'explorer.exe', battery_pct: 17, power_plugged: false });
  assert.ok(low1.some((e) => e.type === 'low_battery' && e.active === true && e.shouldSpeak === true));
  clock += 5_000;
  const plugged = tracker.ingest({ category: 'desktop', process: 'explorer.exe', battery_pct: 19, power_plugged: true });
  assert.ok(plugged.some((e) => e.type === 'low_battery' && e.active === false && e.plugged === true));

  // Rule 5: Sedentary 90m active accumulated in 5s polls (resets on >=3m idle!)
  let sedHit = false;
  tracker.ingest({ category: 'office', process: 'wps.exe', idle_seconds: 200 }); // reset timer via >3m idle
  for (let i = 0; i < 365; i += 1) {
    clock += 15_000; // 365 * 15s = 91.25 min
    const evs = tracker.ingest({ category: 'leisure', process: 'chrome.exe', idle_seconds: 10 });
    if (evs.some((e) => e.type === 'sedentary_90m')) sedHit = true;
  }
  assert.equal(sedHit, true, '90m continuous activity without 3m break should emit sedentary_90m');

  // Rule 6: Window hidden >= 2h emits offline_traces
  tracker.onWindowHidden(clock);
  clock += 2.5 * 3_600_000;
  const backEvs = tracker.onWindowVisible(clock);
  assert.ok(backEvs.some((e) => e.type === 'offline_traces' && e.count === 1));

  // 2. Ambient audio media ducking preserves enabled=true while ducking & restores after delay
  const memStore = new Map();
  const fakeStorage = {
    getItem: (k) => (memStore.has(k) ? memStore.get(k) : null),
    setItem: (k, v) => memStore.set(k, String(v)),
  };
  let ctxState = 'running';
  class FakeAudioCtx {
    constructor() {
      this.currentTime = 0;
      this.sampleRate = 44100;
      this.destination = {};
    }
    get state() { return ctxState; }
    createBuffer(_ch, len) { return { getChannelData: () => new Float32Array(len) }; }
    createBufferSource() { return { buffer: null, loop: false, connect() {}, start() {}, stop() {} }; }
    createBiquadFilter() {
      const param = () => ({ value: 0, setTargetAtTime() {}, setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} });
      return { type: '', frequency: param(), gain: param(), Q: param(), connect() {} };
    }
    createGain() { return { gain: { value: 0, setTargetAtTime() {}, setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} }; }
    createOscillator() { return { type: '', frequency: { value: 0, setTargetAtTime() {}, setValueAtTime() {} }, connect() {}, start() {}, stop() {} }; }
    suspend() { ctxState = 'suspended'; return Promise.resolve(); }
    resume() { ctxState = 'running'; return Promise.resolve(); }
    close() { ctxState = 'closed'; return Promise.resolve(); }
  }
  const amb = ambientMod.createAmbientAudio({
    AudioContext: FakeAudioCtx,
    storage: fakeStorage,
    document: { hidden: false, addEventListener() {}, removeEventListener() {} },
    mediaDuckFadeMs: 50,
    mediaRestoreDelayMs: 60,
  });
  amb.setEnabled(true);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(amb.getState().enabled, true);
  assert.equal(amb.getState().mediaDucked, false);
  amb.setMediaDucking(true);
  assert.equal(amb.getState().mediaDucked, true);
  assert.equal(amb.getState().enabled, true, 'media ducking must NOT disable persisted ambient enabled flag');
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(amb.getState().ctxState, 'suspended');
  amb.setMediaDucking(false);
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(amb.getState().mediaDucked, false);
  assert.equal(amb.getState().ctxState, 'running');
  amb.dispose();

  // 3. Frontend desktop-reactions.js controller: quiet speed scale, toggle, snack & max-2 offline traces
  const bubbles = [];
  const emotes = [];
  const toasts = [];
  const duckCalls = [];
  const walks = [];
  const ctrl = reactionsMod.createDesktopReactionsController({
    storage: fakeStorage,
    document: { hidden: false, addEventListener() {}, removeEventListener() {} },
    ambientAudioCtrl: { setMediaDucking: (d) => duckCalls.push(d) },
    getViewScene: () => 'home',
    walkNpcToSpot: (s, loc, facing) => walks.push([s, loc, facing]),
    showNpcBubble: (t) => bubbles.push(t),
    showNpcEmote: (e) => emotes.push(e),
    showToast: (t) => toasts.push(t),
    now: () => clock,
  });

  ctrl.handleEvent({ type: 'game_exit', gameName: '艾尔登法环' });
  assert.ok(bubbles.some((b) => b.includes('《艾尔登法环》')));

  ctrl.handleEvent({ type: 'deep_flow_start' });
  assert.equal(ctrl.isQuietMode(), true);
  assert.equal(ctrl.getSpeedScale(), 0.65);
  ctrl.handleEvent({ type: 'deep_flow_end', shouldGreet: true });
  assert.equal(ctrl.isQuietMode(), false);
  assert.equal(ctrl.getSpeedScale(), 1.0);

  ctrl.setRapidSwitchEnabled(false);
  assert.equal(ctrl.handleEvent({ type: 'rapid_switch', count: 15 }), false);
  ctrl.setRapidSwitchEnabled(true);
  assert.equal(ctrl.handleEvent({ type: 'rapid_switch', count: 15 }), true);
  assert.ok(emotes.includes('💭'));

  ctrl.handleEvent({ type: 'media_fullscreen', active: true });
  assert.deepEqual(duckCalls, [true]);
  assert.equal(ctrl.getVisualState().watchingMedia, true);
  assert.ok(walks.some((w) => w[1] === 'home:sofa'));

  ctrl.handleEvent({ type: 'low_battery', active: true, shouldSpeak: true });
  assert.ok(ctrl.getVisualState().dimLevel > 0);
  ctrl.handleEvent({ type: 'low_battery', active: false, plugged: true });
  assert.equal(ctrl.getVisualState().dimLevel, 0);

  ctrl.handleEvent({ type: 'sedentary_90m', minutes: 90 });
  assert.ok(walks.some((w) => w[1] === 'home:window'));
  assert.ok(emotes.includes('☕'));

  ctrl.handleEvent({ type: 'offline_traces', count: 2 });
  const traces = ctrl.getVisualState().offlineTraces;
  assert.equal(traces.length, 2, 'must spawn up to max 2 offline traces');
  const homeTrace = traces.find((t) => t.scene === 'home');
  assert.ok(homeTrace, 'first offline trace should favor current scene (home)');
  assert.equal(ctrl.hitTestOfflineTrace('home', homeTrace.x, homeTrace.y)?.id, homeTrace.id);
  const collected = ctrl.collectOfflineTrace(homeTrace.id);
  assert.equal(collected.id, homeTrace.id);
  assert.equal(ctrl.getVisualState().offlineTraces.length, 1);
  assert.ok(toasts.some((t) => t.includes(homeTrace.label)));
  ctrl.dispose();
});


