'use strict';

(function (globalScope) {
  const TILE = 16;
  const MINI_W = 260;
  const MINI_H = 130;

  const SKIN_SLOT_CATALOG = Object.freeze([
    // Actors (single PNG with auto breath/bounce OR 4x2 128x64 sprite sheet)
    { key: 'actor:whale', group: 'actor', label: '鲸鱼娘（主角）', scene: 'home', defaultSrc: 'assets/town/limezu/whale_custom_sheet.png', hint: '支持单张透明立绘（自动呼吸走动）或 128×64 四向精灵图' },
    { key: 'actor:lantern', group: 'actor', label: '提灯旅人（玩家分身）', scene: 'town', defaultSrc: 'assets/town/limezu/lantern_visitor_sheet.png', hint: '你在小镇里走动的像素分身' },
    { key: 'actor:claude', group: 'actor', label: 'Claude 馆长', scene: 'library', defaultSrc: 'assets/town/limezu/claude_custom_sheet.png', hint: '溪畔图书馆馆长' },
    { key: 'actor:qwen', group: 'actor', label: 'Qwen 店长', scene: 'teashop', defaultSrc: 'assets/town/limezu/qwen_custom_sheet.png', hint: '奶茶甜品店店长' },
    { key: 'actor:grok', group: 'actor', label: 'Grok 电台主', scene: 'town', defaultSrc: 'assets/town/limezu/grok_custom_sheet.png', hint: '黑胶唱片亭店主' },
    // Pure Town buildings & landmarks
    { key: 'prop:town/whale_loft', group: 'town', label: '鲸鱼海湾公寓', scene: 'town', defaultSrc: 'assets/town/hd/layers/town/whale_loft.png', hint: '主街最西侧主角公寓外观' },
    { key: 'prop:town/bookstore_green', group: 'town', label: 'Claude 溪畔图书馆', scene: 'town', defaultSrc: 'assets/town/hd/layers/town/bookstore_green.png', hint: '主街中段绿顶书店外观' },
    { key: 'prop:town/post_office_tea', group: 'town', label: 'Qwen 奶茶甜品店', scene: 'town', defaultSrc: 'assets/town/hd/layers/town/post_office_tea.png', hint: '主街奶茶甜品店外观' },
    { key: 'prop:town/cafe_red', group: 'town', label: '时空邮局', scene: 'town', defaultSrc: 'assets/town/hd/layers/town/cafe_red.png', hint: '主街红瓦沙漏邮局外观' },
    { key: 'prop:town/vinyl_dark', group: 'town', label: 'Grok 黑胶唱片亭', scene: 'town', defaultSrc: 'assets/town/hd/layers/town/vinyl_dark.png', hint: '主街东侧黑胶亭外观' },
    { key: 'prop:town/fountain', group: 'town', label: '鹈鹕单车喷泉', scene: 'town', defaultSrc: 'assets/town/hd/layers/town/fountain.png', hint: '水鸟广场中心喷泉' },
    { key: 'prop:town/bulletin', group: 'town', label: '水鸟广场布告栏', scene: 'town', defaultSrc: 'assets/town/hd/layers/town/bulletin.png', hint: '点击可打开小镇大布告栏' },
    { key: 'prop:town/lighthouse', group: 'town', label: '南湾灯塔', scene: 'town', defaultSrc: 'assets/town/hd/layers/town/lighthouse.png', hint: '溪畔慢街东南角灯塔' },
    // Home apartment furniture
    { key: 'prop:home/bed', group: 'home', label: '卧室大床', scene: 'home', defaultSrc: 'assets/town/hd/layers/home/bed.png', hint: '公寓左上角卧室床铺' },
    { key: 'prop:home/sofa', group: 'home', label: '客厅沙发', scene: 'home', defaultSrc: 'assets/town/hd/layers/home/sofa.png', hint: '公寓客厅中央沙发' },
    { key: 'prop:home/coffee_table', group: 'home', label: '客厅茶几', scene: 'home', defaultSrc: 'assets/town/hd/layers/home/coffee_table.png', hint: '沙发前方茶几' },
    { key: 'prop:home/study_desk', group: 'home', label: '书房书桌', scene: 'home', defaultSrc: 'assets/town/hd/layers/home/study_desk.png', hint: '公寓右侧书桌' },
    { key: 'prop:home/study_bookshelf', group: 'home', label: '书房展柜', scene: 'home', defaultSrc: 'assets/town/hd/layers/home/study_bookshelf.png', hint: '公寓书房大书柜' },
    { key: 'prop:home/workstation', group: 'home', label: '跨屏工作台', scene: 'home', defaultSrc: 'assets/town/hd/layers/home/workstation.png', hint: '传讯角电脑工作台' },
    { key: 'prop:home/sunroom_table', group: 'home', label: '阳光花房茶桌', scene: 'home', defaultSrc: 'assets/town/hd/layers/home/sunroom_table.png', hint: '飘窗花房圆桌' },
    { key: 'prop:home/potted_plant', group: 'home', label: '公寓绿植盆栽', scene: 'home', defaultSrc: 'assets/town/hd/layers/home/potted_plant.png', hint: '公寓多处摆放的绿植' },
    // Sandbox valley blueprints
    { key: 'blueprint:cottage', group: 'blueprint', label: '山谷木屋', scene: 'sandbox', defaultSrc: 'assets/town/hd/layers/sandbox/buildings/cottage.png', hint: '山谷自由领地自建木屋' },
    { key: 'blueprint:gazebo', group: 'blueprint', label: '湖畔凉亭', scene: 'sandbox', defaultSrc: 'assets/town/hd/layers/sandbox/buildings/gazebo.png', hint: '山谷自建凉亭' },
    { key: 'blueprint:greenhouse_shed', group: 'blueprint', label: '玻璃花房', scene: 'sandbox', defaultSrc: 'assets/town/hd/layers/sandbox/buildings/greenhouse_shed.png', hint: '山谷自建温室花房' },
    { key: 'blueprint:onsen_pavilion', group: 'blueprint', label: '露天温泉亭', scene: 'sandbox', defaultSrc: 'assets/town/hd/layers/sandbox/buildings/onsen_pavilion.png', hint: '山谷自建温泉亭' },
    { key: 'blueprint:rose_pergola', group: 'blueprint', label: '玫瑰花架', scene: 'sandbox', defaultSrc: 'assets/town/hd/layers/sandbox/buildings/rose_pergola.png', hint: '山谷自建玫瑰拱门' },
    { key: 'blueprint:stall', group: 'blueprint', label: '山谷小摊', scene: 'sandbox', defaultSrc: 'assets/town/hd/layers/sandbox/buildings/stall.png', hint: '山谷自建市集小摊' },
  ]);

  const PALETTE_PRESET_HEX = {
    orange_tabby: '#e59247',
    calico: '#d97b43',
    sea_teal: '#5bb5cf',
    moss_green: '#5fb58c',
    warm_amber: '#d4a24e',
    sakura_pink: '#e28ea8',
  };

  // Verified exact pixel rects inside Serene_Village_16x16.png (zero half-cut or shaved tree crowns!)
  // Measured alpha bounds: tall trees occupy y=202..239 (32x38px), small bush-tree y=212..239 (28x28px)
  const SV_TREES = {
    olive: [144, 202, 32, 38],
    bright: [176, 202, 32, 38],
    sage: [208, 202, 32, 38],
    teal: [240, 202, 32, 38],
    small: [274, 212, 28, 28],
  };

  // Standardized Plot Slots distributed cleanly across our 3 outdoor worlds (ZERO farm/ranch clutter in Pure Town!)
  const PLOT_METADATA = {
    // ── Pure Town (溪畔慢街): only cozy street stalls & plaza booth! ──
    'plot:market_stall_1': {
      id: 'plot:market_stall_1',
      scene: 'town',
      label: '暖灯集市 · 1 号摊位',
      hint: '杂货铺南侧预留集市花毯摊位 · 可摆奶茶车、扭蛋机或花摊',
      suggestedTemplate: '',
      archetypeHint: 'shop_stall',
      tx: 26, ty: 22, w: 4, h: 4,
      standTile: [28, 27],
    },
    'plot:market_stall_2': {
      id: 'plot:market_stall_2',
      scene: 'town',
      label: '暖灯集市 · 2 号摊位',
      hint: '集市东侧预留摊位 · 支持任意自建商店或互动装置 Mod',
      suggestedTemplate: '',
      archetypeHint: 'shop_stall',
      tx: 31, ty: 22, w: 4, h: 4,
      standTile: [32, 27],
    },
    'plot:plaza_west': {
      id: 'plot:plaza_west',
      scene: 'town',
      label: '水鸟广场 · 西侧石板展位',
      hint: '圆形喷泉广场西侧开阔展位 · 适合摆户外雕塑、咖啡车或宠物窝',
      suggestedTemplate: '',
      archetypeHint: 'shop_stall',
      tx: 17, ty: 14, w: 3, h: 3,
      standTile: [18, 17],
    },
    // ── West Lighthouse Peninsula (河西灯塔半岛): tranquil coastal fishing pier! ──
    'plot:fishing_pier': {
      id: 'plot:fishing_pier',
      scene: 'west_peninsula',
      label: '灯塔半岛 · 海角钓鱼栈桥',
      hint: '伸向静谧西湾的木质栈桥 · 支持甩竿钓鱼与雨天锦鲤彩蛋',
      suggestedTemplate: 'riverside_fishing',
      archetypeHint: 'timed_gather',
      tx: 4, ty: 17, w: 8, h: 7,
      standTile: [9, 16],
    },
    // ── East Valley Sandbox (64x44 山谷自由领地): movable farms, ranches, cliff mine & open Mod land! ──
    'plot:mine_cave': {
      id: 'plot:mine_cave',
      scene: 'sandbox',
      label: '山谷北崖 · 水晶矿洞',
      hint: '嵌在山谷北面悬崖中的天然矿口 · 支持探矿采水晶（推荐：山谷北崖水晶矿洞）',
      suggestedTemplate: 'north_crystal_mine',
      archetypeHint: 'timed_gather',
      tx: 28, ty: 0, w: 7, h: 7,
      standTile: [31, 8],
      anchored: true,
    },
    'plot:farm_east': {
      id: 'plot:farm_east',
      scene: 'sandbox',
      label: '山谷菜园地块',
      hint: '可自由挪动的阳光农田 · 支持种植/浇水/收获（推荐：山谷星露草莓菜园）',
      suggestedTemplate: 'east_berry_farm',
      archetypeHint: 'plot_grid',
      tx: 34, ty: 11, w: 8, h: 7,
      standTile: [38, 18],
    },
    'plot:ranch_south': {
      id: 'plot:ranch_south',
      scene: 'sandbox',
      label: '山谷云朵牧场',
      hint: '可自由围栏与挪动的草坡牧场 · 放牧慢悠悠小动物（推荐：山谷云朵小羊牧场）',
      suggestedTemplate: 'south_cloud_ranch',
      archetypeHint: 'companion_pet',
      tx: 12, ty: 24, w: 8, h: 7,
      standTile: [16, 31],
    },
    'plot:orchard_ne': {
      id: 'plot:orchard_ne',
      scene: 'sandbox',
      label: '山谷东北向阳坡',
      hint: '山谷自由领地预留果园/花圃空地 · 可自由移动改造',
      suggestedTemplate: '',
      archetypeHint: 'plot_grid',
      tx: 45, ty: 11, w: 6, h: 5,
      standTile: [48, 16],
    },
    'plot:meadow_east_1': {
      id: 'plot:meadow_east_1',
      scene: 'sandbox',
      label: '山谷西南草坪 A',
      hint: '山谷自由领地宽阔草坪 · 欢迎任何自创建筑/温泉/装置 Mod',
      suggestedTemplate: '',
      archetypeHint: 'shop_stall',
      tx: 6, ty: 24, w: 5, h: 5,
      standTile: [8, 29],
    },
    'plot:meadow_east_2': {
      id: 'plot:meadow_east_2',
      scene: 'sandbox',
      label: '山谷中南草坪 B',
      hint: '山谷自由领地宽阔草坪 · 欢迎任何自创牧栏/营地/游乐 Mod',
      suggestedTemplate: '',
      archetypeHint: 'companion_pet',
      tx: 24, ty: 25, w: 5, h: 5,
      standTile: [26, 30],
    },
  };

  // 8 Auto-Allocated Non-Overlapping Reserve Pads inside 64x44 `sandbox` for unlimited custom `plot:<slug>` Mods!
  const EXPANSION_RESERVE_LOTS = [
    { reserveId: 'reserve_0', tx: 44, ty: 19, w: 4, h: 4, standTile: [46, 23] },
    { reserveId: 'reserve_1', tx: 44, ty: 26, w: 4, h: 4, standTile: [46, 30] },
    { reserveId: 'reserve_2', tx: 36, ty: 26, w: 4, h: 4, standTile: [38, 30] },
    { reserveId: 'reserve_3', tx: 19, ty: 31, w: 4, h: 3, standTile: [21, 34] },
    { reserveId: 'reserve_4', tx: 36, ty: 20, w: 4, h: 4, standTile: [38, 24] },
    { reserveId: 'reserve_5', tx: 14, ty: 10, w: 4, h: 4, standTile: [16, 14] },
    { reserveId: 'reserve_6', tx: 22, ty: 10, w: 4, h: 4, standTile: [24, 14] },
    { reserveId: 'reserve_7', tx: 30, ty: 31, w: 4, h: 3, standTile: [32, 34] },
  ];

  const SANDBOX_BLUEPRINTS = {
    cottage: {
      w: 4, h: 4, label: '田园小木屋', palette: 'warm_amber', category: 'building', dir4: true, padTop: 10,
      file: 'assets/town/hd/layers/sandbox/buildings/cottage.png',
      sideFile: 'assets/town/hd/layers/sandbox/buildings/cottage_side.png',
      backFile: 'assets/town/hd/layers/sandbox/buildings/cottage_back.png',
    },
    greenhouse_shed: {
      w: 4, h: 4, label: '玻璃花棚', palette: 'moss_green', category: 'building', dir4: true, padTop: 12, sideMaxW: 82,
      file: 'assets/town/hd/layers/sandbox/buildings/greenhouse_shed.png',
      sideFile: 'assets/town/hd/layers/sandbox/buildings/greenhouse_shed_side.png',
      backFile: 'assets/town/hd/layers/sandbox/buildings/greenhouse_shed_back.png',
    },
    onsen_pavilion: {
      w: 4, h: 4, label: '露天温泉亭', palette: 'sea_teal', category: 'building', dir4: true, padTop: 8,
      file: 'assets/town/hd/layers/sandbox/buildings/onsen_pavilion.png',
      sideFile: 'assets/town/hd/layers/sandbox/buildings/onsen_pavilion_side.png',
      backFile: 'assets/town/hd/layers/sandbox/buildings/onsen_pavilion_back.png',
    },
    windmill: {
      w: 3, h: 4, label: '田园风车', palette: 'orange_tabby', category: 'building', dir4: true, padTop: 18,
      file: 'assets/town/hd/layers/sandbox/buildings/windmill.png',
      sideFile: 'assets/town/hd/layers/sandbox/buildings/windmill_side.png',
      backFile: 'assets/town/hd/layers/sandbox/buildings/windmill_back.png',
    },
    gazebo: {
      w: 4, h: 3, label: '观星凉亭', palette: 'warm_amber', category: 'building', dir4: true, padTop: 16,
      file: 'assets/town/hd/layers/sandbox/buildings/gazebo.png',
      sideFile: 'assets/town/hd/layers/sandbox/buildings/gazebo_side.png',
      backFile: 'assets/town/hd/layers/sandbox/buildings/gazebo_back.png',
    },
    campfire_camp: {
      w: 3, h: 3, label: '露营篝火', palette: 'orange_tabby', category: 'building', dir4: true, padTop: 12, sideMaxW: 64, backMaxW: 64,
      file: 'assets/town/hd/layers/sandbox/buildings/campfire_camp.png',
      sideFile: 'assets/town/hd/layers/sandbox/buildings/campfire_camp_side.png',
      backFile: 'assets/town/hd/layers/sandbox/buildings/campfire_camp_back.png',
    },
    stall: {
      w: 3, h: 3, label: '自由小摊', palette: 'sakura_pink', category: 'building', dir4: true, padTop: 10,
      file: 'assets/town/hd/layers/sandbox/buildings/stall.png',
      sideFile: 'assets/town/hd/layers/sandbox/buildings/stall_side.png',
      backFile: 'assets/town/hd/layers/sandbox/buildings/stall_back.png',
    },
    wishing_well: {
      w: 2, h: 2, label: '许愿石井', palette: 'sea_teal', category: 'building', dir4: true, padTop: 14,
      file: 'assets/town/hd/layers/sandbox/buildings/wishing_well.png',
      sideFile: 'assets/town/hd/layers/sandbox/buildings/wishing_well_side.png',
      backFile: 'assets/town/hd/layers/sandbox/buildings/wishing_well_back.png',
    },
    rose_pergola: {
      w: 3, h: 2, label: '玫瑰花架门', palette: 'sakura_pink', category: 'building', dir4: true, swapFootprint: true, padTop: 22, sideMaxW: 48,
      file: 'assets/town/hd/layers/sandbox/buildings/rose_pergola.png',
      sideFile: 'assets/town/hd/layers/sandbox/buildings/rose_pergola_side.png',
      backFile: 'assets/town/hd/layers/sandbox/buildings/rose_pergola_back.png',
    },
    prop_bench: {
      w: 2, h: 1, label: '庭院木长椅', palette: 'warm_amber', category: 'prop', dir4: true, swapFootprint: true, padTop: 10,
      file: 'assets/town/hd/layers/props/park_bench.png',
      sideFile: 'assets/town/hd/layers/sandbox/props/prop_bench_side.png',
      backFile: 'assets/town/hd/layers/sandbox/props/prop_bench_back.png',
    },
    prop_lantern: { w: 1, h: 1, label: '花园灯柱', palette: 'warm_amber', category: 'prop', dir4: false, file: 'assets/town/hd/layers/props/garden_lantern.png', padTop: 20, maxW: 12 },
    prop_hydrangea: { w: 1, h: 1, label: '蓝绣球木桶', palette: 'sea_teal', category: 'prop', dir4: false, file: 'assets/town/hd/layers/props/hydrangea_barrel.png', padTop: 10, maxW: 22 },
    prop_easel: {
      w: 1, h: 1, label: '写生画架', palette: 'warm_amber', category: 'prop', dir4: true, padTop: 18, maxW: 24,
      file: 'assets/town/hd/layers/props/easel_lighthouse.png',
      sideFile: 'assets/town/hd/layers/sandbox/props/prop_easel_side.png',
      backFile: 'assets/town/hd/layers/sandbox/props/prop_easel_back.png',
    },
    prop_camp_chair: {
      w: 1, h: 1, label: '帆布露营椅', palette: 'warm_amber', category: 'prop', dir4: true, padTop: 14, maxW: 22,
      file: 'assets/town/hd/layers/props/camp_chair.png',
      sideFile: 'assets/town/hd/layers/sandbox/props/prop_camp_chair_side.png',
      backFile: 'assets/town/hd/layers/sandbox/props/prop_camp_chair_back.png',
    },
    prop_guitar_stump: {
      w: 1, h: 1, label: '吉他树桩', palette: 'orange_tabby', category: 'prop', dir4: true, padTop: 14, maxW: 26,
      file: 'assets/town/hd/layers/props/guitar_stump.png',
      sideFile: 'assets/town/hd/layers/sandbox/props/prop_guitar_stump_side.png',
    },
    prop_mailbox: {
      w: 1, h: 1, label: '蓝木邮筒', palette: 'sea_teal', category: 'prop', dir4: true, padTop: 14, maxW: 18,
      file: 'assets/town/hd/layers/props/coastal_mailbox.png',
      sideFile: 'assets/town/hd/layers/sandbox/props/prop_mailbox_side.png',
      backFile: 'assets/town/hd/layers/sandbox/props/prop_mailbox_back.png',
    },
    prop_flower_pot: { w: 1, h: 1, label: '野花陶盆', palette: 'sakura_pink', category: 'prop', dir4: false, file: 'assets/town/hd/layers/props/wildflower_pot.png', padTop: 8, maxW: 18 },
    prop_blossom_shrub: { w: 1, h: 1, label: '白花灌木丛', palette: 'moss_green', category: 'prop', dir4: false, file: 'assets/town/hd/layers/props/blossom_shrub.png', padTop: 8, maxW: 24 },
    prop_mushroom_stump: { w: 1, h: 1, label: '蘑菇小树桩', palette: 'moss_green', category: 'prop', dir4: false, file: 'assets/town/hd/layers/props/mushroom_stump.png', padTop: 4, maxW: 24 },
  };

  const SANDBOX_BOUNDS = { x0: 4, x1: 55, y0: 9, y1: 35 };

  // LimeZu 24-frame directional sheet offsets (16x32 frames: right=0..5, up=6..11, left=12..17, down=18..23)
  const DIR_OFFSET = { right: 0, up: 6, left: 12, down: 18 };

  // Non-rectangular designer loft apartment floor footprint (1 = inside room, 0 = exterior void)
  // 5 distinct interconnected wings:
  //   A. Bedroom (tx 2..8, ty 3..8)         B. Recessed Glass Sunroom (tx 10..16, ty 4..9)
  //   C. Study & Display Gallery (tx 18..25, ty 3..9)
  //   D. Stepped Fireplace Living Room (tx 5..16, ty 10..17)
  //   E. Tiled Entry Foyer & Door (tx 18..23, ty 11..17)
  function buildHomeFloorMask() {
    const cols = 28;
    const rows = 20;
    const mask = [];
    for (let y = 0; y < rows; y += 1) mask.push(new Array(cols).fill(0));
    const fill = (x0, y0, x1, y1, zone) => {
      for (let y = y0; y <= y1; y += 1) {
        for (let x = x0; x <= x1; x += 1) mask[y][x] = zone;
      }
    };
    fill(2, 3, 8, 8, 1);    // Wing A: Bedroom (carpet)
    fill(10, 4, 16, 9, 2);  // Wing B: Recessed Sunroom Conservatory (cream tile)
    fill(18, 3, 25, 9, 3);  // Wing C: Study & Collectible Gallery (herringbone)
    fill(5, 10, 16, 17, 4); // Wing D: Sunken Fireplace Living Room (herringbone)
    fill(18, 11, 23, 17, 5);// Wing E: Entryway Foyer (slate tile)
    // Doorway Archways connecting wings through real interior partition walls!
    fill(9, 6, 9, 7, 2);    // Bedroom <-> Sunroom archway
    fill(6, 9, 7, 9, 4);    // Bedroom <-> Living Room archway
    fill(17, 6, 17, 8, 3);  // Sunroom <-> Study archway
    fill(17, 13, 17, 15, 5);// Living Room <-> Entry Foyer archway
    fill(20, 10, 21, 10, 3);// Study <-> Entry Foyer archway
    return mask;
  }

  const HOME_FLOOR_MASK = buildHomeFloorMask();

  const SCENES = {
    home: {
      id: 'home',
      label: '温馨栖隅公寓',
      cols: 48,
      rows: 32,
      actorScale: 1.55,
      doorTile: [23, 26],
      defaultPlayerTile: [23, 26],
      defaultNpcTile: [23, 16],
      // Pixel-exact indoor collision boxes in logical coordinates (1 tile = 16 logical px = 32 art px).
      // Single source of truth for both live pixel movement and derived tile BFS grids!
      blockedPxRects: [
        // Outer & interior walls / pillars (5 doorways verified full-width open!)
        [0, 0, 768, 108],        // Outer north wallpaper across bedroom & study
        [260, 0, 240, 122],      // Sunroom bay window sill
        [0, 0, 36, 256],         // Bedroom west outer wall
        [0, 240, 92, 272],       // Living room west outer wall
        [736, 0, 32, 512],       // East outer wall
        [0, 458, 768, 54],       // South outer wall
        [244, 0, 26, 144],       // Bedroom-Sunroom upper divider (y=144..200 open archway)
        [496, 0, 28, 144],       // Sunroom-Study upper divider (y=144..200 open archway)
        [489, 200, 35, 138],     // Living-Foyer middle pillar (y=338..412 open archway)
        [489, 412, 35, 48],      // Living-Foyer lower pillar flush with left frame
        [36, 208, 122, 48],      // Bedroom south wall left of doorway (doorway x=158..212 open!)
        [212, 208, 36, 48],      // Bedroom south wall right of doorway
        [248, 200, 32, 56],      // Bedroom/Living-Sunroom vertical pillar cap & right edge
        [524, 236, 68, 46],      // Study-Foyer wall + baseboard left of doorway (doorway x=592..646 open!)
        [646, 236, 90, 46],      // Study-Foyer wall + baseboard right of doorway
        [368, 434, 64, 78],      // Front entrance wooden door frame
        // Exact furniture bases (sofa backrest is half-tile so cushion y=332..354 is sit-in!)
        [38, 92, 38, 24],        // Nightstand
        [78, 86, 94, 88],        // Blue whale bed full width & footboard
        [187, 80, 43, 28],       // Wardrobe
        [222, 124, 30, 24],      // Standing floor mirror
        [32, 186, 38, 24],       // Bedroom potted plant
        [284, 120, 38, 24],      // Sunroom west plant
        [356, 118, 56, 28],      // Sunroom window tea table
        [444, 120, 38, 24],      // Sunroom east plant
        [528, 80, 139, 34],      // Study bookshelf full width
        [703, 124, 33, 40],      // Study coat rack
        [566, 138, 108, 44],     // Study desk
        [590, 174, 32, 22],      // Study chair
        [672, 152, 22, 24],      // Study floor lamp
        [124, 318, 28, 20],      // Living floor lamp
        [154, 316, 34, 34],      // Living flower side table
        [112, 362, 70, 50],      // Living single blue armchair
        [206, 294, 170, 38],     // Living sofa backrest half-tile (seat y=332..354 open!)
        [234, 354, 108, 40],     // Living coffee table & hydrangea vase
        [408, 320, 58, 42],      // Cross-screen workstation
        [444, 392, 38, 24],      // Living east plant
        [94, 426, 38, 24],       // Living west plant
        [326, 444, 38, 20],      // Entrance door plant
        [444, 444, 20, 20],      // Entrance door lamp
        [528, 298, 56, 24],      // Entryway wooden stools
        [662, 312, 48, 26],      // Entryway palm
        [686, 410, 44, 48],      // Entryway glass dresser
      ],
      // Floor plan authored against assets/town/hd/home_hd.png (48x32 tiles, 1 tile = 32 art px).
      // landSpans = [y, x0, x1] inclusive floor rows; everything else is wall.
      landSpans: [
        [1, 2, 14], [1, 17, 30], [1, 33, 46],
        [2, 2, 14], [2, 17, 30], [2, 33, 46],
        [3, 2, 14], [3, 17, 30], [3, 33, 46],
        [4, 2, 14], [4, 17, 30], [4, 33, 46],
        [5, 2, 14], [5, 17, 30], [5, 33, 46],
        [6, 2, 14], [6, 17, 30], [6, 33, 46],
        [7, 2, 14], [7, 17, 30], [7, 33, 46],
        [8, 2, 14], [8, 17, 30], [8, 33, 46],
        [9, 2, 46], [10, 2, 46], [11, 2, 46], [12, 2, 46],
        [13, 2, 46], [14, 2, 46], [15, 2, 46],
        [16, 5, 46], [17, 5, 46], [18, 5, 46], [19, 5, 46], [20, 5, 46],
        [21, 5, 46], [22, 5, 46], [23, 5, 46], [24, 5, 46], [25, 5, 46],
        [26, 5, 46], [27, 5, 46], [28, 5, 46], [29, 5, 46],
      ],
      blockedRects: [
        [0, 0, 48, 1],     // Outer wall (north)
        [17, 1, 14, 6],    // Sunroom bay window glass, curtains & sill (tx 17..30, ty 1..6)
        [0, 0, 2, 16],     // Outer wall (west, bedroom side)
        [0, 16, 5, 14],    // South-west void (living room wall frame is x4..5)
        [0, 30, 48, 2],    // Outer wall (south, full width including doormat edge)
        [47, 0, 1, 32],    // Outer wall (east)
        [15, 1, 2, 8],     // Wall between bedroom and sunroom (x15..16; ty 9..12 open archway)
        [31, 1, 2, 8],     // Wall between sunroom and study (x31..32; ty 9..12 open archway)
        [31, 13, 2, 8],    // Divider upper wall & window panel (tx 31..32, ty 13..20; ty 21..25 open)
        [31, 26, 2, 4],    // Divider lower pillar down to south baseboard (tx 31..32, ty 26..29)
        [2, 13, 8, 3],     // Bedroom south wall & baseboard, left of doorway (tx 2..9, ty 13..15)
        [12, 13, 4, 3],    // Wall block right of the bedroom doorway
        [15, 13, 2, 2],    // Sunroom west pillar base (ty 9..12 open bedroom-sunroom passage)
        [33, 15, 4, 1],    // Foyer top wall, west of doorway
        [41, 15, 5, 1],    // Foyer top wall, east of doorway
        [5, 3, 5, 9],      // Blue bed (bedroom)
        [2, 5, 3, 3],      // Nightstand
        [11, 2, 3, 5],     // Wardrobe
        [14, 6, 1, 3],     // Mirror
        [2, 9, 2, 4],      // Bedroom plant
        [17, 6, 2, 3],     // Sunroom plant (west)
        [27, 6, 2, 3],     // Sunroom plant (east)
        [23, 7, 3, 3],     // Sunroom tea table (aligned to layered sun_table tx 23..25, ty 7..9)
        [34, 2, 10, 5],    // Study bookshelf (ty 7 aisle open behind desk)
        [35, 8, 7, 4],     // Study desk & chair (tx 35..41, ty 8..11)
        [42, 8, 1, 4],     // Study desk lamp base (ty 8..11)
        [44, 2, 3, 8],     // Coat rack & globe
        [8, 20, 1, 1],     // Floor lamp base (shade ty 16..19 walkable behind via Y-sort)
        [7, 19, 2, 2],     // Side table with vase (ty 21 open above armchair)
        [9, 19, 3, 2],     // Side table with flowers (ty 21 open above armchair)
        [13, 18, 10, 4],   // Cream plush sofa (ty 22 aisle open between sofa & coffee table)
        [7, 22, 4, 4],     // Armchair seat/base (headrest ty 21 walkable behind)
        [14, 23, 8, 2],    // Living coffee table (ty 23..24)
        [25, 18, 4, 5],    // User's Cross-Screen Workstation (tx 25..28, ty 18..22)
        [28, 25, 2, 1],    // Living plant (east) pot base
        [6, 26, 2, 3],     // Living plant (west)
        [33, 17, 4, 3],    // Entryway wooden stools (tx 33..36, ty 17..19)
        [41, 17, 3, 4],    // Entryway palm
        [43, 23, 3, 3],    // Entryway dresser
        [28, 29, 1, 1],    // Entrance floor lamp base (shade ty 27..28 walkable behind via Y-sort)
        [23, 27, 4, 3],    // Entrance wooden door (tx 23..26, ty 27..29; tx 22 open)
      ],
      objects: [
        {
          id: 'home:bed',
          objectId: 'home:sofa',
          actionId: 'rest_nap',
          label: '独立卧室 · 蓝白大床',
          hint: '带隔断墙的静谧卧房 · 软绵绵的被窝',
          tx: 5, ty: 3, w: 5, h: 9,
          standTile: [11, 9],
          facing: 'left',
          panel: 'bed',
        },
        {
          id: 'home:window',
          objectId: 'home:window',
          actionId: 'observe_weather',
          label: '阳光玻璃花房 · 观景飘窗',
          hint: '同步实时城市天气与雨雪光影 · 点击查看或切换城市',
          tx: 17, ty: 1, w: 14, h: 6,
          standTile: [20, 8],
          facing: 'up',
          panel: 'window',
        },
        {
          id: 'home:greenhouse',
          objectId: 'home:window',
          actionId: 'observe_weather',
          label: '灵感温室 · 专注花房台',
          hint: '开启番茄专注种花，盛放的花朵将永久陈列在阳光窗台！',
          tx: 22, ty: 6, w: 4, h: 4,
          standTile: [24, 10],
          facing: 'up',
          panel: 'greenhouse',
        },
        {
          id: 'home:shelf',
          objectId: 'home:shelf',
          actionId: 'admire_shelf',
          label: '书房藏品展柜',
          hint: '陈列你从杂货铺买给 TA 的所有小物件 · 点击查看/上架',
          tx: 34, ty: 3, w: 10, h: 5,
          standTile: [34, 9],
          facing: 'up',
          panel: 'shelf',
        },
        {
          id: 'home:wall',
          objectId: 'home:wall',
          actionId: 'write_draft_note',
          label: '便签心事墙',
          hint: '贴着没发出去的小便签 · 点击翻看',
          tx: 44, ty: 2, w: 3, h: 8,
          standTile: [44, 11],
          facing: 'up',
          panel: 'wall',
        },
        {
          id: 'home:desk',
          objectId: 'home:desk',
          actionId: 'tidy_desk',
          label: '书房电脑桌与读物',
          hint: '查看工作状态、data/her_desk 在读书稿或留张纸条',
          tx: 35, ty: 8, w: 7, h: 4,
          standTile: [38, 12],
          facing: 'up',
          panel: 'desk',
        },
        {
          id: 'home:sofa',
          objectId: 'home:sofa',
          actionId: 'rest_nap',
          label: '壁炉客厅 · 沙发与茶几',
          hint: '噼啪作响的暖炉旁，摆着草莓蛋糕和热茶',
          tx: 13, ty: 18, w: 10, h: 5,
          standTile: [16, 20],
          facing: 'down',
          panel: 'sofa',
        },
        {
          id: 'home:player_desk',
          objectId: 'home:player_desk',
          actionId: 'workstation',
          label: '跨屏传讯角 · 留给你的小书桌',
          hint: '她在小屋为你留的跨屏小桌 · 热茶与便签会摆在这里 · 可开专注花房或唤 Agent',
          tx: 25, ty: 18, w: 5, h: 5,
          standTile: [24, 21],
          facing: 'up',
          panel: 'player_desk',
        },
        {
          id: 'portal:to_town',
          portalTo: 'town',
          label: '入户木门 · 前往溪畔慢街',
          hint: '推门走出玄关 → 逛逛星露谷风溪畔小镇',
          tx: 23, ty: 27, w: 4, h: 4,
          standTile: [24, 26],
          facing: 'down',
        },
      ],
      locationSpots: {
        'home:desk': [38, 12],
        'home:desk_reader': [39, 12],
        'home:player_desk': [24, 21],
        'home:greenhouse': [24, 10],
        'home:shelf': [34, 9],
        'home:window': [20, 8],
        'home:wall': [44, 11],
        'home:sofa': [16, 20],
        'home:bed': [11, 9],
        'home:balcony': [39, 25],
      },
    },
    town: {
      id: 'town',
      label: '溪畔慢街',
      cols: 48,
      rows: 36,
      doorTile: [10, 10],
      defaultPlayerTile: [24, 20],
      defaultNpcTile: [20, 19],
      // Terrain authored against assets/town/hd/town_hd.png (48x36 tiles, 1 tile = 32 art px).
      // waterSpans = [y, x0, x1] inclusive; deckRects = bridges/piers that stay walkable over water.
      waterSpans: [
        [2, 3, 5], [3, 3, 5], [4, 3, 5], [5, 3, 5],           // waterfall
        [6, 2, 6], [7, 2, 6],                                 // plunge pool
        [8, 2, 5], [9, 2, 5], [10, 2, 5], [11, 2, 5], [12, 2, 5],
        [13, 2, 6], [14, 2, 6], [15, 2, 6], [16, 2, 7], [17, 2, 7],
        [18, 3, 8], [19, 3, 8],
        [20, 5, 8], [21, 5, 8], [22, 5, 8], [23, 5, 8], [24, 5, 8], [25, 5, 8],
        [26, 4, 9], [27, 4, 9], [28, 4, 9], [29, 4, 9],       // river mouth
        [30, 0, 12], [30, 18, 47],                             // crescent beach bulge at tx 13..17 stays dry sand
        [31, 0, 47], [32, 0, 47], [33, 0, 47], [34, 0, 47], [35, 0, 47],
      ],
      sandSpans: [
        [28, 20, 24],
        [29, 11, 26],
        [30, 13, 17],
      ],
      shallowWaterSpans: [
        [30, 11, 12], [30, 18, 27],
        [31, 13, 17],
      ],
      deepWaterSpans: [
        [31, 10, 12], [31, 18, 28],
        [32, 10, 28],
        [33, 12, 27],
        [34, 18, 25],
      ],
      deckRects: [
        [1, 14, 8, 2],    // West arched wooden bridge deck
        [6, 28, 4, 1],    // SW creek footbridge planks (ty 28 only; ty 27 & 29 stay water)
        [28, 28, 8, 2],   // South pier head
        [31, 30, 5, 5],   // South pier
      ],
      // Pure cozy social Town — footprint-calibrated against layered 24-prop Y-sort layout!
      // Upper roofs, canopies, and archway lintels stay walkable behind for authentic 2.5D depth occlusion.
      blockedRects: [
        [0, 0, 48, 4],     // North forest & cliff band
        [0, 0, 2, 13],     // West cliff band
        [0, 13, 1, 7],     // West edge below the bridge
        [0, 20, 4, 10],    // South-west forest & rocks
        [47, 0, 1, 36],    // East map border
        [42, 4, 5, 5],     // NE oak grove above the east archway
        [6, 2, 1, 8],      // Rock between waterfall and cottage
        [2, 4, 1, 2],      // Waterfall crest rock
        [5, 9, 2, 4],      // River east bank rocks
        [4, 20, 2, 6],     // River bank canopy (west of the campfire)
        [6, 10, 3, 4],     // Bushes below the cottage terrace
        [7, 2, 8, 7],      // NW Whale Loft on raised stone terrace
        [6, 8, 4, 2],      // Terrace fence west of stairs
        [12, 8, 3, 2],     // Terrace fence east of stairs (tx 10..11 stairs open)
        [15, 4, 6, 7],     // North row #2: Red-roof Corner Cafe
        [21, 4, 6, 7],     // North row #3: Green-roof Indie Bookstore
        [27, 4, 7, 7],     // North row #4: Blue-gold Time-Delayed Post Office
        [34, 4, 1, 7],     // Narrow gap between Post Office & Vinyl Pavilion
        [35, 4, 7, 7],     // North row #5: Dark-wood Street Vinyl Music Pavilion
        [42, 12, 1, 1],    // East archway west stone pillar base (passage tx 43..45 open!)
        [46, 12, 1, 1],    // East archway east stone pillar base
        [15, 13, 2, 1],    // NW Plaza daisy stone bowl planter
        [12, 16, 4, 2],    // Wooden Bulletin Board base (roof ty 14..15 walkable behind)
        [23, 14, 5, 1],    // Pelican fountain basin north rim (statue ty 12..13 walkable behind)
        [21, 16, 1, 2],    // Pelican fountain basin west stone rim protrusion (tx 21, ty 16..17)
        [22, 15, 7, 4],    // Pelican fountain octagonal basin core (tx 22..28, ty 15..18)
        [23, 19, 5, 1],    // Pelican fountain basin south stone rim (tx 23..27, ty 19)
        [28, 18, 2, 1],    // SE Plaza lavender oak barrel base
        [32, 14, 7, 6],    // Warm Gift Shop body (pitched roof ty 12..13 walkable behind)
        [40, 16, 2, 2],    // East oak tree trunk base (canopy ty 12..15 walkable behind)
        [8, 16, 1, 2],     // Bridge SE railing pillar & bank edge above river
        [9, 18, 3, 3],     // Ground tree below bridge east end
        [15, 19, 2, 2],    // Ground bush-tree west of plaza south edge
        [12, 21, 4, 1],    // Park wooden bench seat
        [7, 23, 1, 1],     // Campfire left tree-stump stool
        [9, 23, 2, 2],     // SW Creek Park campfire stone ring
        [12, 23, 2, 2],    // Campfire right horizontal log bench
        [15, 26, 2, 2],    // SW park big oak trunk base (canopy ty 22..25 walkable behind)
        [18, 24, 1, 1],    // SW park streetlamp base
        [19, 25, 2, 2],    // Ground flower bed east of SW park
        [25, 24, 1, 2],    // Ground flower cluster west of Market Stall 1
        [26, 24, 4, 2],    // Market Stall 1 counter base (awning ty 22..23 walkable behind)
        [31, 24, 4, 2],    // Market Stall 2 counter base (tx 31..34 full width; tx 30 alley open)
        [35, 22, 1, 1],    // East streetlamp base
        [36, 22, 5, 5],    // East Street Neighbor Cottage #1 (sage roof body)
        [41, 22, 6, 5],    // East Street Neighbor Cottage #2 (honey roof body)
        [46, 14, 1, 4],    // East border garden fence
        [10, 26, 2, 2],    // River mouth rocks
      ],
      objects: [
        {
          id: 'portal:to_home',
          portalTo: 'home',
          arrivalTile: [23, 26],
          label: '高台蓝顶小屋',
          hint: '← 走上石阶推门回到栖隅公寓',
          tx: 7, ty: 2, w: 8, h: 7,
          standTile: [10, 10],
          facing: 'up',
        },
        {
          id: 'portal:to_sandbox',
          portalTo: 'sandbox',
          arrivalTile: [3, 16],
          label: '东门木拱门 · 山谷自由领地',
          hint: '➔ 穿过东门进入你的自由沙盒（铺路、围栏、盖房、农田牧场与全部 Mod）',
          tx: 42, ty: 9, w: 5, h: 5,
          standTile: [44, 13],
          facing: 'right',
        },
        {
          id: 'portal:to_west_peninsula',
          portalTo: 'west_peninsula',
          arrivalTile: [28, 12],
          label: '西河拱桥 · 河西灯塔半岛',
          hint: '⬅ 走过拱形木桥前往静谧的灯塔半岛（观星露台、海角钓台、野餐草坪）',
          tx: 1, ty: 13, w: 8, h: 4,
          standTile: [10, 15],
          facing: 'left',
        },
        {
          id: 'town:post_office',
          objectId: 'town:post_office',
          actionId: 'visit_post_office',
          label: '溪畔时空邮局',
          hint: '红瓦暖檐小邮局 · 未来将支持寄给未来自己的延时信与 TA 亲笔回信',
          tx: 15, ty: 4, w: 6, h: 7,
          standTile: [18, 12],
          facing: 'up',
          panel: 'post_office',
        },
        {
          id: 'town:bookstore',
          objectId: 'home:desk_reader',
          actionId: 'read_desk_book',
          label: '咖啡书香巷 · Claude 溪畔图书馆',
          hint: '推门进入翠绿拱窗图书馆 · 翻阅工坊档案、记忆典藏与栖隅编年史',
          tx: 21, ty: 4, w: 6, h: 7,
          standTile: [24, 12],
          facing: 'up',
          panel: 'bookstore',
        },
        {
          id: 'town:cafe',
          objectId: 'town:cafe',
          actionId: 'browse_hot_topics',
          label: '蓝金甜品屋 · Qwen 大小姐奶茶店',
          hint: '青瓷蓝金橱窗飘着奶香 · 进店手摇特调奶茶、看冲浪热榜或邀 TA 同行',
          tx: 27, ty: 4, w: 7, h: 7,
          standTile: [30, 12],
          facing: 'up',
          panel: 'cafe',
        },
        {
          id: 'town:vinyl_kiosk',
          objectId: 'town:vinyl_kiosk',
          actionId: 'listen_vinyl',
          label: '街角黑胶唱片亭',
          hint: '暖木音像小亭 · 转动中的复古黑胶与街角白噪音氛围站',
          tx: 35, ty: 4, w: 7, h: 7,
          standTile: [38, 12],
          facing: 'up',
          panel: 'vinyl_kiosk',
        },
        {
          id: 'town:bulletin',
          objectId: 'town:bulletin',
          actionId: 'read_bulletin',
          label: '水鸟广场 · 小镇木质布告栏',
          hint: '查看今日小镇天气简报、居民动向与四方传送路标',
          tx: 12, ty: 14, w: 4, h: 4,
          standTile: [14, 19],
          facing: 'up',
          panel: 'bulletin',
        },
        {
          id: 'town:board',
          objectId: 'town:board',
          actionId: 'admire_fountain',
          label: '水鸟石雕喷泉广场',
          hint: '八角石雕水鸟喷泉 · 听水声放空，或招手叫 TA 来广场碰头',
          tx: 22, ty: 12, w: 7, h: 7,
          standTile: [25, 20],
          facing: 'up',
          panel: 'fountain',
        },
        {
          id: 'town:shop',
          objectId: 'home:shelf',
          actionId: 'admire_shelf',
          label: '暖灯集市 · 杂货礼品铺',
          hint: '用贝壳币买小礼物进背包送给 TA，南面有 2 个街角集市摊位',
          tx: 32, ty: 12, w: 7, h: 8,
          standTile: [35, 20],
          facing: 'up',
          panel: 'shop',
        },
        {
          id: 'town:neighbor_1',
          objectId: 'town:neighbor_1',
          actionId: 'visit_neighbor',
          label: '东街青苔小屋 · 居民宅邸 1 号',
          hint: '预留给多人设邻居入住的精致小院（阶段 2 解锁 AI 邻居串门八卦）',
          tx: 36, ty: 20, w: 5, h: 7,
          standTile: [38, 27],
          facing: 'up',
          panel: 'neighbor',
        },
        {
          id: 'town:neighbor_2',
          objectId: 'town:neighbor_2',
          actionId: 'visit_neighbor',
          label: '东街暖蜜小屋 · 居民宅邸 2 号',
          hint: '预留给多人设邻居入住的暖黄小院（阶段 2 解锁 AI 邻居串门八卦）',
          tx: 41, ty: 20, w: 6, h: 7,
          standTile: [44, 27],
          facing: 'up',
          panel: 'neighbor',
        },
        {
          id: 'town:park',
          objectId: 'town:park',
          actionId: 'relax_park',
          label: '西南曲溪 & 篝火草坪',
          hint: '在蜿蜒曲溪、小木桥与暖篝火旁吹风发呆',
          tx: 8, ty: 22, w: 4, h: 3,
          standTile: [10, 25],
          facing: 'up',
          panel: 'park',
        },
        {
          id: 'town:bottle_cove',
          objectId: 'town:bottle_cove',
          actionId: 'pick_bottle',
          label: '南湾金沙 · 漂流瓶沙滩',
          hint: '捡起随波漂来的旅人/时空来信，或写一只漂流瓶投进南湾！',
          tx: 12, ty: 28, w: 12, h: 2,
          standTile: [18, 29],
          facing: 'down',
          panel: 'bottles',
        },
        {
          id: 'town:ferry_dock',
          objectId: 'town:ferry_dock',
          actionId: 'open_ferry',
          label: '南湾扩展渡口 · 远航航线牌',
          hint: '快速乘船前往各区域，并预留给未来自定义地图 Mod（map.json）自动挂接航线！',
          tx: 31, ty: 30, w: 5, h: 5,
          standTile: [33, 28],
          facing: 'down',
          panel: 'ferry',
        },
        // Town-native street stall plots ONLY!
        ...Object.values(PLOT_METADATA).filter((p) => p.scene === 'town').map((p) => ({
          id: p.id,
          plotId: p.id,
          label: p.label,
          hint: p.hint,
          tx: p.tx,
          ty: p.ty,
          w: p.w,
          h: p.h,
          standTile: p.standTile,
          facing: 'up',
          panel: 'plot',
        })),
      ],
      locationSpots: {
        'town:post_office': [18, 12],
        'town:bookstore': [24, 12],
        'town:cafe': [30, 12],
        'town:vinyl_kiosk': [38, 12],
        'town:bulletin': [14, 19],
        'town:board': [25, 20],
        'town:shop': [35, 20],
        'town:neighbor_1': [38, 27],
        'town:neighbor_2': [44, 27],
        'town:park': [10, 25],
        'town:bottle_cove': [18, 29],
        'town:ferry_dock': [33, 28],
        ...Object.fromEntries(Object.values(PLOT_METADATA).filter((p) => p.scene === 'town').map((p) => [p.id, p.standTile])),
      },
    },
    sandbox: {
      id: 'sandbox',
      label: '山谷自由领地',
      cols: 64,
      rows: 44,
      doorTile: [3, 16],
      defaultPlayerTile: [3, 16],
      defaultNpcTile: [14, 16],
      // Expanded 64x44 layered terrain authored against assets/town/hd/layers/sandbox/ground.png (2048x1408, 1 tile = 32 art px).
      waterSpans: [
        [37, 0, 9], [37, 57, 63],
        [38, 0, 63], [39, 0, 63], [40, 0, 63], [41, 0, 63], [42, 0, 63], [43, 0, 63],
      ],
      blockedRects: [
        [0, 0, 64, 8],     // North cliff, forest & crystal mine cliff band
        [28, 0, 7, 7],     // Natural North Cliff Crystal Mine Mouth (plot:mine_cave)
        [0, 0, 3, 12],     // West forest above archway
        [0, 12, 2, 3],     // West archway upper left post
        [2, 12, 5, 2],     // West archway north pillar base (ty 14..17 open to walk UNDER the wooden lintel!)
        [5, 17, 2, 1],     // West archway south right pillar base
        [0, 18, 4, 19],    // West forest below archway down to lake
        [58, 8, 6, 5],     // NE border forest above east trail
        [57, 13, 2, 2],    // East expansion trail signpost base
        [59, 18, 1, 2],    // East expansion trail lantern post base
        [58, 20, 6, 17],   // SE border forest below east trail (tx 56..63, ty 15..17 stays open!)
        [5, 8, 2, 1],      // NW mushroom stump
        [6, 13, 1, 1],     // West archway lantern post base
        [6, 36, 2, 1],     // SW lakeside blossom shrub
        [15, 36, 1, 1],    // South-west lakeside lantern
        [16, 36, 2, 1],    // South-west lakeside park bench
        [44, 36, 2, 1],    // South-east lakeside park bench
        [47, 36, 1, 1],    // South-east lakeside lantern
        [55, 36, 2, 1],    // SE lakeside blossom shrub
      ],
      objects: [
        {
          id: 'portal:sandbox_to_town',
          portalTo: 'town',
          arrivalTile: [44, 12],
          label: '西门木拱门 · 返回溪畔慢街',
          hint: '← 穿过木拱门回到溪畔慢街中心广场',
          tx: 0, ty: 12, w: 7, h: 6,
          standTile: [3, 16],
          facing: 'left',
        },
        // Anchored North Cliff Crystal Mine Cave Mouth
        {
          id: 'plot:mine_cave',
          plotId: 'plot:mine_cave',
          label: PLOT_METADATA['plot:mine_cave'].label,
          hint: PLOT_METADATA['plot:mine_cave'].hint,
          tx: PLOT_METADATA['plot:mine_cave'].tx,
          ty: PLOT_METADATA['plot:mine_cave'].ty,
          w: PLOT_METADATA['plot:mine_cave'].w,
          h: PLOT_METADATA['plot:mine_cave'].h,
          standTile: PLOT_METADATA['plot:mine_cave'].standTile,
          facing: 'up',
          panel: 'plot',
        },
        {
          id: 'sandbox:east_trail',
          objectId: 'sandbox:east_trail',
          actionId: 'open_ferry',
          label: '东谷石阶 · 预留扩建小路',
          hint: '通往东谷深处的石阶小路 · 为未来二期新地图与自定义扩图 Mod 预留入口',
          tx: 56, ty: 13, w: 8, h: 6,
          standTile: [58, 16],
          facing: 'right',
          panel: 'east_trail',
        },
      ],
      locationSpots: {
        'sandbox:free': [14, 16],
        'sandbox:east_trail': [58, 16],
        ...Object.fromEntries(Object.values(PLOT_METADATA).filter((p) => p.scene === 'sandbox').map((p) => [p.id, p.standTile])),
      },
    },
    west_peninsula: {
      id: 'west_peninsula',
      label: '河西灯塔半岛',
      cols: 36,
      rows: 27,
      doorTile: [28, 12],
      defaultPlayerTile: [28, 12],
      defaultNpcTile: [19, 14],
      // Island scene: everything outside landSpans is sea. Authored against
      // layers/west_peninsula/ + shared layers/props/ (36x27 tiles, 1 tile = 32 art px).
      landSpans: [
        [7, 4, 15], [7, 25, 28],
        [8, 4, 30],
        [9, 5, 29],
        [10, 6, 28],
        [11, 6, 28],
        [12, 6, 28],
        [13, 5, 28],
        [14, 4, 28],
        [15, 3, 28],
        [16, 3, 30],
        [17, 5, 31],
        [18, 8, 11], [18, 14, 16], [18, 23, 32],
        [19, 14, 24], [19, 28, 31],
        [20, 16, 24], [20, 28, 28],
        [21, 20, 27],
      ],
      sandSpans: [
        [16, 29, 30],
        [17, 29, 31],
        [18, 28, 32],
        [19, 14, 24], [19, 28, 31],
        [20, 16, 24], [20, 28, 28],
        [21, 20, 27],
      ],
      shallowWaterSpans: [
        [20, 13, 15],
        [21, 15, 19], [21, 28, 28],
        [22, 20, 28],
      ],
      deepWaterSpans: [
        [21, 13, 14],
        [22, 11, 19],
        [23, 12, 25],
        [24, 17, 24],
      ],
      waterSpans: [
        [9, 29, 35], [10, 29, 35], [11, 29, 35], [12, 29, 35], [13, 29, 35], [14, 29, 35], [15, 29, 35],
      ],
      deckRects: [
        [18, 5, 6, 1],    // Stargazing wooden terrace walkway (tx 18..23, ty 5)
        [22, 6, 1, 3],    // Stargazing terrace wooden staircase (tx 22, ty 6..8)
        [29, 12, 7, 2],   // East arched bridge deck (ty 12..13 clear of railings)
        [8, 17, 4, 2],    // Fishing pier stone approach & upper deck
        [8, 19, 3, 1],    // Diagonal fishing pier deck (row 19)
        [7, 20, 4, 1],    // Diagonal fishing pier deck (row 20)
        [6, 21, 4, 1],    // Diagonal fishing pier deck (row 21)
        [5, 22, 4, 1],    // Diagonal fishing pier deck (row 22)
        [4, 23, 4, 1],    // Diagonal fishing pier tip platform (row 23)
      ],
      blockedRects: [
        [7, 8, 3, 2],      // Cape Starlight Lighthouse stone base (ty 7 walkable behind via Y-sort!)
        [4, 10, 6, 1],     // Lighthouse plateau cliff face (use stone stairs at tx 10..11)
        [16, 4, 9, 1],     // Stargazing terrace north railing & telescope/bench back
        [16, 5, 2, 4],     // Stargazing terrace west railing & corner
        [24, 5, 1, 4],     // Stargazing terrace east railing
        [18, 6, 4, 3],     // Stargazing terrace front railing left of stairs
        [23, 6, 1, 3],     // Stargazing terrace front railing right of stairs
        [4, 7, 1, 1],      // Outer NW coastal pine trunk
        [13, 7, 2, 1],     // Mushroom stump under pine
        [26, 7, 3, 1],     // East bluff oak trunk
        [29, 8, 2, 1],     // NE cliff white-blossom shrub
        [6, 9, 1, 1],      // Wildflower clay pot beside lighthouse
        [4, 9, 2, 1],      // West cliff white-blossom shrub
        [12, 10, 1, 1],    // Garden lantern post beside lighthouse stairs
        [27, 11, 1, 1],    // Sea-blue coastal mailbox post base (ty 10 walkable behind via Y-sort)
        [14, 11, 1, 1],    // Lighthouse painting easel base (canvas ty 9..10 walkable behind via Y-sort)
        [16, 12, 7, 1],    // Camp chair + picnic blanket + brass camping lantern row (ty 11 walkable behind)
        [4, 13, 3, 1],     // SW cliffside oak trunk
        [27, 13, 1, 1],    // Hydrangea barrel south of east bridge entrance
        [24, 14, 2, 1],    // Acoustic guitar & tree stump base (neck ty 13 walkable behind)
        [3, 15, 2, 2],     // West coastal flower bush
        [5, 16, 1, 1],     // Wildflower clay pot beside park bench
        [6, 16, 3, 1],     // Front-facing slatted wooden park bench base
        [17, 16, 2, 2],    // South cliff coastal rocks & lavender wildflowers
        [19, 16, 3, 2],    // Low rustic wooden fence & south cliff edge strip
        [22, 17, 1, 1],    // Garden lantern post base along south path
        [27, 16, 1, 1],    // SE bluff white-blossom shrub
        [25, 18, 1, 1],    // Coastal seashell directional signpost post base (west:trailhead)
        [10, 17, 2, 2],    // Woven fishing basket & message bottles at pier entrance
        [12, 18, 1, 1],    // Pier entrance lamp post
        [7, 20, 2, 1],     // Pier upper tackle crate
        [6, 21, 2, 1],     // Pier upper crate lower corner & west railing
        [4, 22, 3, 2],     // Pier tip green fishing crate & rod (east planks tx 7..8 open!)
        [29, 9, 7, 3],     // Bridge north railing
        [29, 14, 7, 2],    // Bridge south railing
      ],
      objects: [
        {
          id: 'portal:west_to_town',
          portalTo: 'town',
          arrivalTile: [10, 15],
          label: '东侧拱形木桥 · 返回溪畔慢街',
          hint: '➔ 过桥回到热闹温暖的溪畔慢街',
          tx: 29, ty: 9, w: 7, h: 7,
          standTile: [28, 12],
          facing: 'right',
        },
        {
          id: 'west:lighthouse',
          objectId: 'west:lighthouse',
          actionId: 'admire_lighthouse',
          label: '星见海角灯塔',
          hint: '黄昏与夜晚会亮起旋转金光束 · 登塔远眺实时海风与天空',
          tx: 6, ty: 0, w: 7, h: 11,
          standTile: [11, 11],
          facing: 'up',
          panel: 'lighthouse',
        },
        {
          id: 'west:stargaze_deck',
          objectId: 'west:stargaze_deck',
          actionId: 'stargaze',
          label: '观星木露台 · 黄铜望远镜',
          hint: '远离喧嚣的静谧木露台 · 吹海风、看星空、拍一张半岛拍立得',
          tx: 16, ty: 2, w: 9, h: 7,
          standTile: [19, 5],
          facing: 'up',
          panel: 'stargaze',
        },
        {
          id: 'west:picnic',
          objectId: 'west:picnic',
          actionId: 'picnic_rest',
          label: '林间野餐草坪',
          hint: '铺着红白格野餐布与藤编野餐篮 · 适合叫上 TA 晒太阳聊天',
          tx: 17, ty: 11, w: 5, h: 2,
          standTile: [19, 14],
          facing: 'up',
          panel: 'picnic',
        },
        {
          id: 'west:trailhead',
          objectId: 'west:trailhead',
          actionId: 'open_ferry',
          label: '西海秘境路标（扩图 Mod 入口）',
          hint: '快速切换世界各区域 · 未来支持挂载第三方扩图 Mod 航线',
          tx: 24, ty: 16, w: 3, h: 3,
          standTile: [26, 18],
          facing: 'left',
          panel: 'ferry',
        },
        {
          id: 'plot:fishing_pier',
          plotId: 'plot:fishing_pier',
          label: PLOT_METADATA['plot:fishing_pier'].label,
          hint: PLOT_METADATA['plot:fishing_pier'].hint,
          tx: PLOT_METADATA['plot:fishing_pier'].tx,
          ty: PLOT_METADATA['plot:fishing_pier'].ty,
          w: PLOT_METADATA['plot:fishing_pier'].w,
          h: PLOT_METADATA['plot:fishing_pier'].h,
          standTile: PLOT_METADATA['plot:fishing_pier'].standTile,
          facing: 'down',
          panel: 'plot',
        },
      ],
      locationSpots: {
        'west:lighthouse': [11, 11],
        'west:stargaze_deck': [19, 5],
        'west:picnic': [19, 14],
        'plot:fishing_pier': [9, 16],
      },
    },
    teashop: {
      id: 'teashop',
      label: 'Qwen 大小姐奶茶店',
      cols: 24,
      rows: 16,
      doorTile: [12, 11],
      defaultPlayerTile: [12, 11],
      defaultNpcTile: [10, 9],
      // Pixel-exact indoor collision boxes (includes narrow behind-bar corridor y=82..94 + right entry x=154..170).
      blockedPxRects: [
        [0, 0, 170, 82],         // Back-bar north wall (leaves behind-bar corridor y=82..94 open!)
        [170, 0, 214, 106],      // Bay window bench & east north wall (prevents climbing window seat)
        [0, 208, 384, 48],       // South dark wainscoting wall
        [0, 0, 18, 256],         // West wall
        [366, 0, 18, 256],       // East wall
        [174, 194, 52, 62],      // South exit door frame & hanging lantern
        [12, 82, 42, 68],        // Left silver tea urns & L-return counter
        [54, 95, 100, 55],       // Marble shaker counter & cake showcase (x=154..170 entry beside lucky cat!)
        [12, 168, 30, 42],       // Left flower vase console
        [245, 96, 92, 27],       // Upper velvet dessert booth (both armchairs + round table)
        [245, 154, 92, 28],      // Lower velvet dessert booth (both armchairs + round table)
        [338, 96, 30, 24],       // Top-right porcelain potted plant
        [344, 128, 26, 82],      // Right brass lamp & flower vase console
      ],
      // Authored against layered assets/town/hd/layers/teashop/ground.png (24x16 tiles, 1 tile = 32 art px).
      // Only ground-contact bases are blocked; upper chair backs, cake stands & counter top are Y-sorted!
      landSpans: [
        [5, 1, 10],
        [6, 1, 22], [7, 1, 22], [8, 1, 22], [9, 1, 22],
        [10, 1, 22], [11, 1, 22], [12, 1, 22], [13, 1, 22],
      ],
      blockedRects: [
        [1, 6, 9, 4],      // Marble milk-tea shaker counter & cake cabinet (ty=5 behind bar is 1-tile corridor so head stays 100% above jars!)
        [16, 6, 5, 2],     // Upper velvet dessert booth base (ty=8..9 open aisle between booths!)
        [16, 10, 5, 2],    // Lower velvet dessert booth base (ty=12..13 open south walkway!)
        [21, 6, 2, 2],     // Top-right porcelain potted plant base
        [22, 8, 2, 6],     // Right-wall brass lamp console & carved flower-vase console base
        [1, 12, 2, 2],     // Left-wall carved console base (ty=10..11 upper vase stays walkable for Y-sort!)
        [11, 12, 4, 4],    // South exit door frame & right hanging lantern (doorTile=[12, 11] stays open)
      ],
      objects: [
        {
          id: 'teashop:counter',
          objectId: 'teashop:counter',
          actionId: 'mix_drink',
          label: 'Qwen 大小姐手摇奶茶吧台',
          hint: '2 步自由手摇特调（含雨天桂花冻 & 鲸鱼娘白米饭奶盖），递给不同 AI 试喝触发反差吐槽！',
          tx: 1, ty: 6, w: 9, h: 4,
          standTile: [6, 10],
          facing: 'up',
          panel: 'teashop_mixer',
        },
        {
          id: 'teashop:booths',
          objectId: 'teashop:booths',
          actionId: 'teashop_gather',
          label: '蓝金丝绒甜品卡座',
          hint: '点一壶下午茶，随时邀大家在店里开一场热搜或特调茶话会！',
          tx: 16, ty: 5, w: 6, h: 8,
          standTile: [14, 9],
          facing: 'right',
          panel: 'teashop_booths',
        },
        {
          id: 'teashop:window',
          objectId: 'teashop:window',
          actionId: 'check_weather',
          label: '拱形观景大窗',
          hint: '实时同步窗外城市天气与光影 · 点击可切换城市定位',
          tx: 10, ty: 0, w: 6, h: 6,
          standTile: [12, 6],
          facing: 'up',
          panel: 'window',
        },
        {
          id: 'portal:teashop_to_town',
          portalTo: 'town',
          arrivalTile: [30, 11],
          label: '木门 · 回到溪畔慢街',
          hint: '推开风铃木门，回到热闹的溪畔慢街',
          tx: 11, ty: 12, w: 4, h: 4,
          standTile: [12, 11],
          facing: 'down',
        },
      ],
      locationSpots: {
        'teashop:counter': [6, 10],
        'teashop:bar_inside': [4, 5],
        'teashop:booths': [14, 9],
        'teashop:window': [12, 6],
        'town:cafe': [6, 10],
      },
    },
    library: {
      id: 'library',
      label: 'Claude 溪畔图书馆',
      cols: 24,
      rows: 16,
      doorTile: [11, 11],
      defaultPlayerTile: [11, 11],
      defaultNpcTile: [12, 8],
      blockedPxRects: [
        [0, 0, 384, 102],        // North bookshelves & bay window bench
        [0, 206, 384, 50],       // South dark wood wall
        [0, 0, 20, 256],         // West wall
        [364, 0, 20, 256],       // East wall
        [164, 194, 58, 62],      // South exit door frame & lantern
        [22, 128, 94, 34],       // Reading desk (leaves y=102..128 open behind desk for Claude!)
        [50, 162, 24, 20],       // Front wooden visitor chair
        [278, 144, 25, 16],      // Round tea side table
        [304, 126, 43, 30],      // Terracotta armchair & orange cat
        [344, 126, 20, 18],      // Right brass floor lamp base
        [312, 182, 52, 24],      // Bottom-right book cabinet & plant
        [16, 184, 28, 22],       // Bottom-left potted plant
      ],
      // Authored against layered assets/town/hd/layers/library/ground.png (24x16 tiles, 1 tile = 32 art px).
      // North wall bookshelves + window sill (ty=5) are blocked; desk top row (ty=7) & librarian chair (ty=6) stay open for Y-sort!
      landSpans: [
        [6, 1, 22], [7, 1, 22], [8, 1, 22], [9, 1, 22],
        [10, 1, 22], [11, 1, 22], [12, 1, 22], [13, 1, 22],
      ],
      blockedRects: [
        [1, 1, 5, 5],      // Bookshelf 1 (workshop archive)
        [6, 1, 4, 5],      // Bookshelf 2 (memory collection)
        [16, 1, 5, 5],     // Bookshelf 3 (chronicle) + ladder
        [1, 8, 7, 2],      // Banker's lamp reading desk base (ty=6..7 behind/top desk open for Claude & Y-sort!)
        [3, 10, 2, 1],     // South visitor desk chair (ty=11 open so left corner stays connected!)
        [17, 9, 2, 1],     // Round tea side table base
        [19, 8, 3, 2],     // Terracotta armchair & orange cat base
        [21, 7, 2, 2],     // Right warm floor lamp base
        [20, 11, 3, 2],    // Bottom-right book cabinet & plant base
        [1, 12, 2, 2],     // Bottom-left potted plant base (ty=11 upper leaves stay Y-sorted!)
        [10, 12, 4, 4],    // South exit door frame & right hanging lantern (doorTile=[11, 11] stays open)
      ],
      objects: [
        {
          id: 'library:shelf_workshop',
          objectId: 'library:shelf_workshop',
          actionId: 'open_memory_shelf',
          label: '书架 1 · 记忆典藏架',
          hint: '浑天仪档案柜 · 按类别翻阅长期记忆分卷与金色书签核心卷',
          tx: 1, ty: 1, w: 5, h: 5,
          standTile: [3, 6],
          facing: 'up',
          panel: 'library_memory_shelf',
        },
        {
          id: 'library:shelf_memory',
          objectId: 'library:shelf_memory',
          actionId: 'open_diary_shelf',
          label: '书架 2 · 日记与心事架',
          hint: '窗边蓝星光瓶 · 翻阅她眼中的你、按月装订的每日日记与漂流瓶',
          tx: 6, ty: 1, w: 4, h: 5,
          standTile: [8, 6],
          facing: 'up',
          panel: 'library_diary_shelf',
        },
        {
          id: 'library:shelf_chronicle',
          objectId: 'library:shelf_chronicle',
          actionId: 'open_chronicle_shelf',
          label: '书架 3 · 编年史与工坊架',
          hint: '木梯与地球仪 · 翻阅栖隅编年史、茶话会剧集、置物图鉴与 Mod 卷宗',
          tx: 16, ty: 1, w: 5, h: 5,
          standTile: [15, 6],
          facing: 'up',
          panel: 'library_chronicle',
        },
        {
          id: 'library:reading_desk',
          objectId: 'library:reading_desk',
          actionId: 'library_study',
          label: '绿灯阅读长桌',
          hint: '续读上次翻开的书、全馆关键词检索，或和 Claude 开场书友漫谈',
          tx: 1, ty: 6, w: 7, h: 5,
          standTile: [8, 8],
          facing: 'left',
          panel: 'library_desk',
        },
        {
          id: 'library:cat_nook',
          objectId: 'library:cat_nook',
          actionId: 'pet_library_cat',
          label: '橘猫暖椅阅读角',
          hint: '轻轻摸摸蜷在扶手椅旁打盹的图书馆橘猫',
          tx: 16, ty: 6, w: 6, h: 5,
          standTile: [15, 8],
          facing: 'right',
          panel: 'library_cat',
        },
        {
          id: 'library:window',
          objectId: 'library:window',
          actionId: 'check_weather',
          label: '溪畔观雨大窗',
          hint: '听雨翻书的最佳机位 · 点击切换实时城市天气',
          tx: 10, ty: 0, w: 6, h: 6,
          standTile: [12, 6],
          facing: 'up',
          panel: 'window',
        },
        {
          id: 'portal:library_to_town',
          portalTo: 'town',
          arrivalTile: [23, 11],
          label: '木门 · 回到溪畔慢街',
          hint: '推开黄铜风铃木门，回到溪畔慢街',
          tx: 10, ty: 12, w: 4, h: 4,
          standTile: [11, 11],
          facing: 'down',
        },
      ],
      locationSpots: {
        'library:reading_desk': [8, 8],
        'library:librarian_seat': [4, 6],
        'library:shelf_workshop': [3, 6],
        'library:shelf_memory': [8, 6],
        'library:shelf_chronicle': [15, 6],
        'library:cat_nook': [15, 8],
        'library:window': [12, 6],
        'town:bookstore': [8, 8],
      },
    },
    vinyl_room: {
      id: 'vinyl_room',
      label: 'Grok 黑胶电台屋',
      cols: 24,
      rows: 16,
      doorTile: [12, 11],
      defaultPlayerTile: [12, 11],
      defaultNpcTile: [14, 8],
      // Pixel-exact indoor collision boxes: half-tile velvet sofa backrest keeps cushion y=185..198 sit-in above coffee table!
      blockedPxRects: [
        [0, 0, 384, 96],         // North brick wall, window sill & rear vinyl shelves
        [0, 222, 384, 34],       // South wooden baseboard wall
        [0, 0, 32, 256],         // West brick wall
        [352, 0, 32, 256],       // East brick wall
        [164, 192, 56, 64],      // South wooden double entrance door
        [32, 96, 128, 48],       // Built-in wooden rock stage
        [156, 96, 18, 19],       // Potted fern beside center window
        [252, 128, 19, 16],      // Standalone wooden record crate
        [272, 114, 82, 30],      // Front vinyl racks (aisle y=96..113 open behind!)
        [32, 186, 94, 36],       // DJ console desk & stool (y=144..185 open behind for Grok!)
        [272, 172, 67, 13],      // Velvet sofa backrest half-tile (seat cushion y=185..198 open!)
        [287, 199, 36, 26],      // Round coffee table oval base
        [251, 184, 17, 17],      // Left vacuum-tube speaker base
        [341, 184, 17, 17],      // Right vacuum-tube speaker base
      ],
      // Authored against layered assets/town/hd/layers/vinyl_room/ground.png (24x16 tiles, 1 tile = 32 art px).
      // Walls ty=0..5, ty=14..15, tx=0..1, tx=22..23 remain 0 (unwalkable); DJ booth corridor ty=10..11 stays open for Grok!
      landSpans: [
        [6, 2, 21], [7, 2, 21], [8, 2, 21], [9, 2, 21],
        [10, 2, 21], [11, 2, 21], [12, 2, 21], [13, 2, 21],
      ],
      blockedRects: [
        [2, 6, 8, 3],      // Built-in corner wooden rock stage & instruments (ty=9 wide front walkway stays open)
        [10, 6, 1, 1],     // Potted fern beside center window
        // Note: ty=6 (tx=14..21) stays open as a Y-sorted browsing aisle between back & front vinyl racks!
        [16, 7, 6, 2],     // Mid-right front browsing vinyl racks
        [15, 8, 1, 1],     // Standalone wooden record crate
        [2, 12, 6, 2],     // DJ dual-turntable console desk & stool (ty=10..11 open behind desk for Grok!)
        [15, 11, 2, 2],    // Left glowing vacuum-tube speaker base (ty=13 left rug stays open!)
        [17, 11, 4, 1],    // Velvet sofa back & seat frame (ty=12 in front of sofa stays open to sit behind coffee table!)
        [21, 11, 1, 2],    // Right glowing vacuum-tube speaker base (ty=13 right rug stays open!)
        [18, 13, 2, 1],    // Round coffee table base (surrounding Persian rug tiles stay open!)
        [10, 12, 4, 4],    // South wooden double entrance door (doorTile=[12, 11] stays open)
      ],
      objects: [
        {
          id: 'vinyl:stage',
          objectId: 'vinyl:stage',
          actionId: 'jam_stage',
          label: '迷你摇滚舞台（乐器彩蛋）',
          hint: '电吉他、爵士鼓、复古合成器与立麦 · 点击试音演奏触发 Grok 毒舌互动！',
          tx: 1, ty: 4, w: 9, h: 5,
          standTile: [5, 9],
          facing: 'up',
          panel: 'vinyl_stage',
        },
        {
          id: 'vinyl:rack',
          objectId: 'vinyl:rack',
          actionId: 'browse_vinyls',
          label: '黑胶唱片柜 · 白噪音与私藏推歌',
          hint: '用贝壳币解锁全新白噪音黑胶（同步右上角白噪音混音台），顺便听 Grok 今日推歌！',
          tx: 14, ty: 4, w: 8, h: 5,
          standTile: [18, 9],
          facing: 'up',
          panel: 'vinyl_shop',
        },
        {
          id: 'vinyl:dj_console',
          objectId: 'vinyl:dj_console',
          actionId: 'open_dj_console',
          label: 'DJ 双盘黑胶控制台（本机音频中控）',
          hint: '实时读取电脑当前正在播放的音乐，支持直接播放/暂停/切歌与切换黑胶白噪音！',
          tx: 1, ty: 10, w: 7, h: 4,
          standTile: [8, 12],
          facing: 'left',
          panel: 'vinyl_dj',
        },
        {
          id: 'vinyl:lounge',
          objectId: 'vinyl:lounge',
          actionId: 'vinyl_lounge',
          label: '真空管音箱与丝绒试听角',
          hint: '陷进墨绿丝绒沙发听暖金电子管音箱，或叫鲸鱼娘一起来串门听黑胶',
          tx: 15, ty: 10, w: 7, h: 4,
          standTile: [14, 12],
          facing: 'right',
          panel: 'vinyl_lounge',
        },
        {
          id: 'vinyl:window',
          objectId: 'vinyl:window',
          actionId: 'check_weather',
          label: '电台屋观景木窗',
          hint: '实时同步窗外城市昼夜与晴雨雪天色 · 点击可切换城市定位',
          tx: 10, ty: 1, w: 4, h: 5,
          standTile: [12, 6],
          facing: 'up',
          panel: 'window',
        },
        {
          id: 'portal:vinyl_to_town',
          portalTo: 'town',
          arrivalTile: [38, 12],
          label: '双开木门 · 回到溪畔慢街',
          hint: '推开电台屋双开木门，回到溪畔慢街街角黑胶亭',
          tx: 10, ty: 12, w: 4, h: 4,
          standTile: [12, 11],
          facing: 'down',
        },
      ],
      locationSpots: {
        'vinyl:dj_booth': [4, 10],
        'vinyl:dj_console': [8, 12],
        'vinyl:stage': [5, 9],
        'vinyl:rack': [18, 6],
        'vinyl:lounge': [18, 11],
        'vinyl:window': [12, 6],
        'town:vinyl_kiosk': [18, 11],
      },
    },
  };

  // Scenic trees per outdoor scene (ZERO shaved crowns!)
  const TOWN_DECOR_TREES = [
    [4, 0, 'teal'], [8, 0, 'sage'], [13, 0, 'bright'], [17, 0, 'olive'], [22, 0, 'teal'], [26, 0, 'bright'],
    [32, 0, 'teal'], [37, 0, 'bright'], [41, 0, 'olive'], [45, 0, 'sage'],
    [46, 5, 'bright'], [46, 10, 'teal'], [46, 21, 'olive'], [46, 27, 'teal'],
    [12, 4, 'bright'], [33, 4, 'olive'], [41, 5, 'teal'], [16, 21, 'teal'], [33, 12, 'sage'], [43, 27, 'bright'],
  ];

  const SANDBOX_DECOR_TREES = [
    [3, 0, 'teal'], [8, 0, 'bright'], [13, 0, 'olive'], [17, 0, 'sage'], [28, 0, 'teal'], [33, 0, 'bright'], [38, 0, 'olive'],
    [41, 5, 'sage'], [41, 11, 'teal'], [41, 18, 'bright'], [41, 24, 'olive'],
    [1, 6, 'bright'], [1, 10, 'olive'], [1, 21, 'teal'], [1, 25, 'sage'],
    [6, 29, 'small'], [15, 29, 'small'], [31, 29, 'small'], [38, 29, 'small'],
  ];

  const PENINSULA_DECOR_TREES = [
    [12, 4, 'teal'], [23, 6, 'bright'], [22, 16, 'sage'], [6, 16, 'small'], [25, 11, 'small'],
  ];

  // ── Pure Town (48×38) Organic Contour Functions ──
  function townCliffBottomY(tx) {
    if (tx <= 5) return 3;
    if (tx <= 14) return 2;
    if (tx <= 35) return 3;
    if (tx <= 43) return 2;
    return 3;
  }

  function townWestRiverMaxX(ty) {
    if (ty <= 8) return 3;
    if (ty <= 16) return 2;
    if (ty <= 24) return 3;
    return 4;
  }

  function townSouthShoreY(tx) {
    if (tx <= 16) return 33;
    if (tx <= 27) return 34;       // Crescent Golden Sandy Beach Cove
    if (tx <= 36) return 33;       // South Bay Expansion Ferry Dock bay
    return 32;
  }

  function townEastHillMinX(ty) {
    if (ty >= 15 && ty <= 19) return 48; // Wide-open East Valley Archway corridor to Sandbox!
    if (ty <= 9) return 45;
    if (ty <= 28) return 46;
    return 44;
  }

  function isTownWestBridge(tx, ty) {
    return tx >= 1 && tx <= 6 && ty >= 18 && ty <= 20;
  }

  function isTownCreek(tx, ty) {
    if (tx >= 3 && tx <= 6 && ty >= 24 && ty <= 25) return true;
    if (tx >= 7 && tx <= 9 && ty >= 25 && ty <= 26) return true;
    if (tx >= 10 && tx <= 11 && ty >= 26 && ty <= 28) return true;
    if (tx >= 11 && tx <= 13 && ty >= 29 && ty <= 32) return true;
    return false;
  }

  function isTownParkBridge(tx, ty) {
    return tx >= 8 && tx <= 9 && ty >= 24 && ty <= 28;
  }

  function isTownBridge(tx, ty) {
    return isTownWestBridge(tx, ty) || isTownParkBridge(tx, ty);
  }

  function isTownPierDeck(tx, ty) {
    return tx >= 32 && tx <= 34 && ty >= 32 && ty <= 35;
  }

  function isTownWater(tx, ty) {
    if (ty <= townCliffBottomY(tx)) return false;
    if (tx <= townWestRiverMaxX(ty)) return true;
    if (ty >= townSouthShoreY(tx)) return true;
    if (isTownCreek(tx, ty)) return true;
    return false;
  }

  function isTownBeach(tx, ty) {
    if (tx >= 18 && tx <= 27 && ty >= 32 && ty <= 33) return true;
    if (tx >= 19 && tx <= 26 && ty === 31) return true;
    return false;
  }

  function isTownSquare(tx, ty) {
    const dx = tx - 21;
    const dy = ty - 17;
    return (dx * dx + dy * dy * 1.25) <= 22;
  }

  function isTownRoad(tx, ty) {
    if (tx <= townWestRiverMaxX(ty) || tx >= townEastHillMinX(ty)) return false;
    if (ty <= townCliffBottomY(tx) || ty >= townSouthShoreY(tx)) return false;
    if (isTownCreek(tx, ty) && !isTownParkBridge(tx, ty)) return false;
    if (isTownBeach(tx, ty)) return false;
    if (isTownSquare(tx, ty)) return true;

    // 1. Curved lane from Home Blue Cottage stairs (8,9) to Waterbird Plaza & West River Bridge!
    if (tx >= 7 && tx <= 9 && ty >= 9 && ty <= 12) return true;
    if (tx >= 8 && tx <= 11 && ty >= 12 && ty <= 14) return true;
    if (tx >= 7 && tx <= 16 && ty >= 18 && ty <= 19) return true;
    if (tx >= 9 && tx <= 11 && ty >= 15 && ty <= 18) return true;

    // 2. SW Creek Park path across miniature footbridge
    if (tx >= 8 && tx <= 10 && ty >= 20 && ty <= 24) return true;
    if (tx >= 8 && tx <= 9 && ty >= 24 && ty <= 30) return true;

    // 3. North Civic Street: Cafe, Bookstore, Post Office & Vinyl Kiosk!
    if (tx >= 20 && tx <= 21 && ty >= 9 && ty <= 13) return true;
    if (ty >= 9 && ty <= 10 && tx >= 15 && tx <= 38) return true;

    // 4. East Boulevard through Gift Shop & Neighbor Cottages straight out East Archway -> Sandbox!
    if (ty >= 16 && ty <= 18 && tx >= 25 && tx <= 47) return true;
    if (tx >= 34 && tx <= 35 && ty >= 10 && ty <= 27) return true;
    if (ty >= 26 && ty <= 27 && tx >= 21 && tx <= 42) return true;

    // 5. South Promenade to Crescent Bottle Beach & South Bay Expansion Ferry Dock!
    if (tx >= 20 && tx <= 22 && ty >= 21 && ty <= 30) return true;
    if (ty >= 29 && ty <= 30 && tx >= 21 && tx <= 35) return true;
    if (tx >= 32 && tx <= 34 && ty >= 27 && ty <= 31) return true;
    return false;
  }

  // ── Sandbox (44×32) Fixed Natural Frame Contour Functions ──
  function sandboxCliffBottomY(tx) {
    if (tx <= 10) return 3;
    if (tx <= 19) return 2;
    if (tx <= 27) return 3;
    if (tx <= 36) return 2;
    return 3;
  }

  function sandboxEastHillMinX(ty) {
    if (ty <= 8) return 41;
    if (ty <= 22) return 42;
    return 41;
  }

  function sandboxSouthRimY(tx) {
    if (tx <= 12) return 29;
    if (tx <= 28) return 30;
    return 29;
  }

  function isSandboxWestBorder(tx, ty) {
    if (ty >= 14 && ty <= 18) return false; // Wide West Archway Entrance Portal -> Town!
    return tx <= 2;
  }

  // ── West Lighthouse Peninsula (34×26) Contour Functions ──
  function isPeninsulaBridge(tx, ty) {
    return tx >= 28 && tx <= 33 && ty >= 12 && ty <= 14;
  }

  function isPeninsulaPierDeck(tx, ty) {
    return tx >= 10 && tx <= 12 && ty >= 19 && ty <= 23;
  }

  function isPeninsulaWater(tx, ty) {
    if (ty <= 2) return true;
    if (ty === 3 && (tx < 8 || tx > 24)) return true;
    if (tx <= 2) return true;
    if (tx === 3 && (ty < 7 || ty > 17)) return true;
    if (ty >= 21) return true;
    if (ty === 20 && (tx < 8 || tx > 24)) return true;
    if (tx >= 29) return true;
    if (tx === 28 && (ty < 7 || ty > 18)) return true;
    return false;
  }

  function isPeninsulaRoad(tx, ty) {
    if (isPeninsulaWater(tx, ty) && !isPeninsulaBridge(tx, ty)) return false;
    // East bridgehead winding west to Picnic, Stargaze Deck, Lighthouse & Fishing Pier!
    if (ty >= 12 && ty <= 14 && tx >= 14 && tx <= 28) return true;
    if (tx >= 17 && tx <= 19 && ty >= 10 && ty <= 19) return true;
    if (ty >= 11 && ty <= 12 && tx >= 8 && tx <= 18) return true;
    if (tx >= 10 && tx <= 12 && ty >= 12 && ty <= 19) return true;
    if (ty >= 13 && ty <= 14 && tx >= 7 && tx <= 14) return true;
    return false;
  }

  function drawTownTree(ctx, sereneImg, tx, ty, kind) {
    if (!sereneImg?.complete) return;
    const rect = SV_TREES[kind] || SV_TREES.bright;
    const isSmall = rect[3] <= 28;
    const dx = tx * TILE + (isSmall ? 2 : 0);
    const dy = Math.max(0, ty * TILE + (isSmall ? 4 : -6));
    blitRect(ctx, sereneImg, rect[0], rect[1], rect[2], rect[3], dx, dy, rect[2], rect[3]);
  }

  // Dynamic Plot & Mod Placement Allocator: works seamlessly across `town`, `sandbox` (honoring moved mod_placements!), and `west_peninsula`!
  function resolveDynamicPlotLayout(customObjects, sceneFilter = '', sandboxState = null) {
    const allMods = Array.isArray(customObjects)
      ? customObjects.filter((m) => m && m.is_custom && m.enabled !== false)
      : [];
    const mods = sceneFilter ? allMods.filter((m) => m.scene === sceneFilter) : allMods;
    const sb = sandboxState && typeof sandboxState === 'object' ? sandboxState : {};
    const customPlacements = sb.mod_placements && typeof sb.mod_placements === 'object' ? sb.mod_placements : {};
    const byModId = {};
    const byPlotId = {};
    const dynamicObjects = [];
    const usedPresets = new Set();
    let reserveIdx = 0;

    for (const mod of mods) {
      const loc = String(mod.location || '');
      const modScene = String(mod.scene || 'sandbox');
      let slot = null;
      const placed = modScene === 'sandbox' ? customPlacements[mod.object_id] : null;
      if (placed && Number.isFinite(placed.tx) && Number.isFinite(placed.ty)) {
        const w = Math.max(2, Number(placed.w || PLOT_METADATA[loc]?.w || 4));
        const h = Math.max(2, Number(placed.h || PLOT_METADATA[loc]?.h || 4));
        slot = {
          id: loc,
          scene: 'sandbox',
          label: mod.name || loc,
          hint: PLOT_METADATA[loc]?.hint || `山谷自由领地设施（${loc}）`,
          tx: placed.tx,
          ty: placed.ty,
          w,
          h,
          standTile: [placed.tx + Math.floor(w / 2), Math.min(27, placed.ty + h)],
          isDynamicReserve: !PLOT_METADATA[loc],
          movable: !PLOT_METADATA[loc]?.anchored,
        };
      } else if (PLOT_METADATA[loc] && !usedPresets.has(loc)) {
        usedPresets.add(loc);
        slot = { ...PLOT_METADATA[loc], isDynamicReserve: false, movable: modScene === 'sandbox' && !PLOT_METADATA[loc].anchored };
      } else if (loc.startsWith('plot:') || loc.startsWith('custom:') || loc === 'sandbox:free') {
        if (reserveIdx < EXPANSION_RESERVE_LOTS.length) {
          const pad = EXPANSION_RESERVE_LOTS[reserveIdx];
          reserveIdx += 1;
          slot = {
            id: loc,
            scene: 'sandbox',
            label: mod.name || loc,
            hint: `山谷自由领地自动分配地块（${loc}）`,
            tx: pad.tx,
            ty: pad.ty,
            w: pad.w,
            h: pad.h,
            standTile: pad.standTile,
            isDynamicReserve: true,
            movable: true,
          };
        }
      }
      if (slot) {
        byModId[mod.object_id] = slot;
        if (!byPlotId[slot.id]) byPlotId[slot.id] = slot;
        if (slot.scene === 'sandbox' && slot.id !== 'plot:mine_cave') {
          dynamicObjects.push({
            id: slot.id,
            plotId: slot.id,
            modId: mod.object_id,
            label: mod.name || slot.label,
            hint: slot.hint || '山谷自建扩展设施 · 点击互动或在建造模式中挪动',
            tx: slot.tx,
            ty: slot.ty,
            w: slot.w,
            h: slot.h,
            standTile: slot.standTile,
            facing: 'up',
            panel: 'plot',
            isDynamicReserve: slot.isDynamicReserve,
            movable: slot.movable,
          });
        }
      }
    }
    return { byModId, byPlotId, dynamicObjects };
  }

  function isBlockedByPxRects(def, wx, wy) {
    const rects = def?.blockedPxRects;
    if (!Array.isArray(rects) || !rects.length) return false;
    for (let i = 0; i < rects.length; i += 1) {
      const r = rects[i];
      if (wx >= r[0] && wx < r[0] + r[2] && wy >= r[1] && wy < r[1] + r[3]) return true;
    }
    return false;
  }

  function buildStaticWalkGrid(sceneId) {
    const def = SCENES[sceneId] || SCENES.home;
    if (Array.isArray(def.blockedPxRects) && def.blockedPxRects.length > 0) {
      const grid = [];
      for (let y = 0; y < def.rows; y += 1) {
        const row = new Array(def.cols).fill(0);
        const py = y * TILE + TILE - 3;
        for (let x = 0; x < def.cols; x += 1) {
          const pxX = x * TILE + TILE / 2;
          row[x] = isBlockedByPxRects(def, pxX, py) ? 0 : 1;
        }
        grid.push(row);
      }
      const ensureOpen = (tile) => {
        if (!Array.isArray(tile)) return;
        const [tx, ty] = tile;
        if (tx >= 0 && tx < def.cols && ty >= 0 && ty < def.rows) grid[ty][tx] = 1;
      };
      ensureOpen(def.doorTile);
      ensureOpen(def.defaultPlayerTile);
      ensureOpen(def.defaultNpcTile);
      for (const obj of def.objects || []) ensureOpen(obj.standTile);
      for (const spot of Object.values(def.locationSpots || {})) ensureOpen(spot);
      return grid;
    }
    const grid = [];
    const hasWaterMap = Array.isArray(def.waterSpans) && def.waterSpans.length > 0;
    const hasLandMap = Array.isArray(def.landSpans) && def.landSpans.length > 0;
    for (let y = 0; y < def.rows; y += 1) {
      if (hasLandMap) {
        grid.push(new Array(def.cols).fill(0));
      } else if (hasWaterMap) {
        grid.push(new Array(def.cols).fill(1));
      } else if (sceneId === 'home') {
        grid.push(HOME_FLOOR_MASK[y].map((z) => (z > 0 ? 1 : 0)));
      } else if (sceneId === 'town') {
        const row = new Array(def.cols).fill(1);
        for (let x = 0; x < def.cols; x += 1) {
          if (y <= townCliffBottomY(x)) row[x] = 0;
          else if (x >= townEastHillMinX(y)) row[x] = 0;
          else if (isTownWater(x, y)) row[x] = 0;
          if (isTownBridge(x, y) || isTownPierDeck(x, y)) row[x] = 1;
        }
        grid.push(row);
      } else if (sceneId === 'sandbox') {
        const row = new Array(def.cols).fill(1);
        for (let x = 0; x < def.cols; x += 1) {
          if (y <= sandboxCliffBottomY(x)) row[x] = 0;
          else if (x >= sandboxEastHillMinX(y)) row[x] = 0;
          else if (y >= sandboxSouthRimY(x)) row[x] = 0;
          else if (isSandboxWestBorder(x, y)) row[x] = 0;
        }
        grid.push(row);
      } else if (sceneId === 'west_peninsula') {
        const row = new Array(def.cols).fill(1);
        for (let x = 0; x < def.cols; x += 1) {
          if (isPeninsulaWater(x, y)) row[x] = 0;
          if (isPeninsulaBridge(x, y) || isPeninsulaPierDeck(x, y)) row[x] = 1;
        }
        grid.push(row);
      } else if (sceneId === 'teashop' || sceneId === 'library' || sceneId === 'vinyl_room') {
        const row = new Array(def.cols).fill(0);
        for (let x = 2; x <= def.cols - 3; x += 1) {
          if (y >= 6 && y <= def.rows - 3) row[x] = 1;
        }
        grid.push(row);
      } else {
        grid.push(new Array(def.cols).fill(1));
      }
    }
    // landSpans = [y, x0, x1] inclusive; used by island scenes where everything
    // outside the land is sea. Applied before water so water can still carve in.
    for (const [ly, lx0, lx1] of def.landSpans || []) {
      if (ly < 0 || ly >= def.rows) continue;
      for (let x = Math.max(0, lx0); x <= Math.min(def.cols - 1, lx1); x += 1) grid[ly][x] = 1;
    }
    for (const [wy, wx0, wx1] of def.waterSpans || []) {
      if (wy < 0 || wy >= def.rows) continue;
      for (let x = Math.max(0, wx0); x <= Math.min(def.cols - 1, wx1); x += 1) grid[wy][x] = 0;
    }
    // Wadeable coastal shallows & deeper surf stay walkable with depth-matched wading VFX & speed.
    for (const [sy, sx0, sx1] of def.shallowWaterSpans || []) {
      if (sy < 0 || sy >= def.rows) continue;
      for (let x = Math.max(0, sx0); x <= Math.min(def.cols - 1, sx1); x += 1) grid[sy][x] = 1;
    }
    for (const [dy, dx0, dx1] of def.deepWaterSpans || []) {
      if (dy < 0 || dy >= def.rows) continue;
      for (let x = Math.max(0, dx0); x <= Math.min(def.cols - 1, dx1); x += 1) grid[dy][x] = 1;
    }
    // Bridges and piers stay walkable over water, then blockedRects carve out props/crates/railings on top.
    for (const [dx, dy, dw, dh] of def.deckRects || []) {
      for (let y = dy; y < dy + dh; y += 1) {
        if (y < 0 || y >= def.rows) continue;
        for (let x = dx; x < dx + dw; x += 1) {
          if (x < 0 || x >= def.cols) continue;
          grid[y][x] = 1;
        }
      }
    }
    for (const [bx, by, bw, bh] of def.blockedRects || []) {
      for (let y = by; y < by + bh; y += 1) {
        if (y < 0 || y >= def.rows) continue;
        for (let x = bx; x < bx + bw; x += 1) {
          if (x < 0 || x >= def.cols) continue;
          grid[y][x] = 0;
        }
      }
    }
    const ensureOpen = (tile) => {
      if (!Array.isArray(tile)) return;
      const [tx, ty] = tile;
      if (tx >= 0 && tx < def.cols && ty >= 0 && ty < def.rows) grid[ty][tx] = 1;
    };
    ensureOpen(def.doorTile);
    ensureOpen(def.defaultPlayerTile);
    ensureOpen(def.defaultNpcTile);
    for (const obj of def.objects || []) ensureOpen(obj.standTile);
    for (const spot of Object.values(def.locationSpots || {})) ensureOpen(spot);
    return grid;
  }

  const WALK_GRIDS = {
    home: buildStaticWalkGrid('home'),
    town: buildStaticWalkGrid('town'),
    sandbox: buildStaticWalkGrid('sandbox'),
    west_peninsula: buildStaticWalkGrid('west_peninsula'),
    teashop: buildStaticWalkGrid('teashop'),
    library: buildStaticWalkGrid('library'),
    vinyl_room: buildStaticWalkGrid('vinyl_room'),
  };

  function buildSurfaceMaps(sceneId) {
    const def = SCENES[sceneId];
    const deck = new Set();
    const deep = new Set();
    const shallow = new Set();
    const sand = new Set();
    if (!def) return { deck, deep, shallow, sand };
    for (const [dx, dy, dw, dh] of def.deckRects || []) {
      for (let y = dy; y < dy + dh; y += 1) {
        for (let x = dx; x < dx + dw; x += 1) deck.add(`${x},${y}`);
      }
    }
    for (const [dy, dx0, dx1] of def.deepWaterSpans || []) {
      for (let x = dx0; x <= dx1; x += 1) deep.add(`${x},${dy}`);
    }
    for (const [sy, sx0, sx1] of def.shallowWaterSpans || []) {
      for (let x = sx0; x <= sx1; x += 1) shallow.add(`${x},${sy}`);
    }
    for (const [sy, sx0, sx1] of def.sandSpans || []) {
      for (let x = sx0; x <= sx1; x += 1) sand.add(`${x},${sy}`);
    }
    return { deck, deep, shallow, sand };
  }

  const SURFACE_MAPS = {
    home: buildSurfaceMaps('home'),
    town: buildSurfaceMaps('town'),
    sandbox: buildSurfaceMaps('sandbox'),
    west_peninsula: buildSurfaceMaps('west_peninsula'),
    teashop: buildSurfaceMaps('teashop'),
    library: buildSurfaceMaps('library'),
    vinyl_room: buildSurfaceMaps('vinyl_room'),
  };

  function getSurfaceAtTile(sceneId, tx, ty) {
    const maps = SURFACE_MAPS[sceneId];
    if (!maps) return 'land';
    const key = `${tx},${ty}`;
    if (maps.deck.has(key)) return 'deck';
    if (maps.deep.has(key)) return 'deep_water';
    if (maps.shallow.has(key)) return 'shallow_water';
    if (maps.sand.has(key)) return 'sand';
    return 'land';
  }

  function getSurfaceAtPx(sceneId, pxX, pxY) {
    return getSurfaceAtTile(sceneId, Math.floor(Number(pxX || 0) / TILE), Math.floor(Number(pxY || 0) / TILE));
  }

  function getSpeedMultiplierAtPx(sceneId, pxX, pxY) {
    const surf = getSurfaceAtPx(sceneId, pxX, pxY);
    if (surf === 'deep_water') return 0.64;
    if (surf === 'shallow_water') return 0.88;
    return 1.0;
  }

  let cachedSandboxWalkSig = '';
  let cachedSandboxWalkGrid = WALK_GRIDS.sandbox;

  function sandboxSignature(sb, customObjects) {
    if (!sb && !customObjects) return 'base';
    const tileKeys = sb?.tiles ? Object.entries(sb.tiles).filter(([, v]) => v === 'pond').map(([k]) => k).join(';') : '';
    const fenceKeys = sb?.fences ? Object.keys(sb.fences).join(';') : '';
    const stSig = Array.isArray(sb?.structures) ? sb.structures.map((s) => `${s.sid}:${s.tx},${s.ty},${s.w},${s.h}`).join(';') : '';
    const mpSig = sb?.mod_placements ? Object.entries(sb.mod_placements).map(([k, v]) => `${k}:${v.tx},${v.ty}`).join(';') : '';
    const modSig = Array.isArray(customObjects) ? customObjects.filter((m) => m?.is_custom && m.scene === 'sandbox').map((m) => m.object_id).join(',') : '';
    return `${tileKeys}|${fenceKeys}|${stSig}|${mpSig}|${modSig}`;
  }

  function getWalkGrid(sceneId, state, customObjects) {
    if (sceneId !== 'sandbox') return WALK_GRIDS[sceneId] || WALK_GRIDS.home;
    const sb = state?.sandbox || null;
    if (!sb && (!Array.isArray(customObjects) || !customObjects.length)) return WALK_GRIDS.sandbox;
    const sig = sandboxSignature(sb, customObjects);
    if (sig === cachedSandboxWalkSig && cachedSandboxWalkGrid) return cachedSandboxWalkGrid;

    const base = WALK_GRIDS.sandbox;
    const grid = base.map((row) => row.slice());
    const def = SCENES.sandbox;

    const blockCell = (tx, ty) => {
      if (tx <= 6 && ty >= 12 && ty <= 17) return; // Protected West Entrance Archway!
      if (tx >= 0 && tx < def.cols && ty >= 0 && ty < def.rows) grid[ty][tx] = 0;
    };

    if (sb?.tiles) {
      for (const [k, v] of Object.entries(sb.tiles)) {
        if (v !== 'pond') continue;
        const [sx, sy] = k.split(',').map(Number);
        if (Number.isFinite(sx) && Number.isFinite(sy)) blockCell(sx, sy);
      }
    }
    if (sb?.fences) {
      for (const k of Object.keys(sb.fences)) {
        const [sx, sy] = k.split(',').map(Number);
        if (Number.isFinite(sx) && Number.isFinite(sy)) blockCell(sx, sy);
      }
    }
    for (const s of sb?.structures || []) {
      for (let y = s.ty; y < s.ty + s.h; y += 1) {
        for (let x = s.tx; x < s.tx + s.w; x += 1) blockCell(x, y);
      }
    }
    const sbLayout = resolveDynamicPlotLayout(customObjects, 'sandbox', sb);
    for (const dyn of sbLayout.dynamicObjects) {
      // Leave perimeter edges of large farms/ranches neat and block inner bed/pasture
      const padX = dyn.w >= 7 ? 1 : 0;
      const padY = dyn.h >= 6 ? 1 : 0;
      for (let y = dyn.ty + padY; y < dyn.ty + dyn.h - padY; y += 1) {
        for (let x = dyn.tx + padX; x < dyn.tx + dyn.w - padX; x += 1) blockCell(x, y);
      }
    }
    // Always guarantee portal entrance & standTiles stay walkable
    grid[16][3] = 1;
    grid[7][23] = 1;
    for (const s of sb?.structures || []) {
      const sx = s.tx + Math.floor(s.w / 2);
      const sy = Math.min(def.rows - 1, s.ty + s.h);
      if (grid[sy]) grid[sy][sx] = 1;
    }
    for (const dyn of sbLayout.dynamicObjects) {
      const [sx, sy] = dyn.standTile;
      if (grid[sy]) grid[sy][sx] = 1;
    }
    cachedSandboxWalkSig = sig;
    cachedSandboxWalkGrid = grid;
    return grid;
  }

  function isWalkablePx(sceneId, wx, wy, state, customObjects) {
    const def = SCENES[sceneId] || SCENES.home;
    if (wx < 0 || wy < 0 || wx >= def.cols * TILE || wy >= def.rows * TILE) return false;
    if (Array.isArray(def.blockedPxRects) && def.blockedPxRects.length > 0) {
      return !isBlockedByPxRects(def, wx, wy);
    }
    const grid = getWalkGrid(sceneId, state, customObjects);
    const tx = Math.floor(wx / TILE);
    const ty = Math.floor(wy / TILE);
    if (tx < 0 || ty < 0 || tx >= def.cols || ty >= def.rows) return false;
    return grid[ty][tx] === 1;
  }

  function getSandboxTileType(state, wx, wy) {
    const tiles = state?.sandbox?.tiles;
    if (!tiles) return 'grass';
    const tx = Math.floor(wx / TILE);
    const ty = Math.floor(wy / TILE);
    return tiles[`${tx},${ty}`] || 'grass';
  }

  function findNearestWalkable(sceneId, tx, ty, state, customObjects) {
    const def = SCENES[sceneId] || SCENES.home;
    const grid = getWalkGrid(sceneId, state, customObjects);
    const cx = Math.max(0, Math.min(def.cols - 1, Math.round(tx)));
    const cy = Math.max(0, Math.min(def.rows - 1, Math.round(ty)));
    if (grid[cy]?.[cx] === 1) return [cx, cy];
    for (let r = 1; r <= 6; r += 1) {
      for (let dy = -r; dy <= r; dy += 1) {
        for (let dx = -r; dx <= r; dx += 1) {
          const nx = cx + dx;
          const ny = cy + dy;
          if (nx >= 0 && nx < def.cols && ny >= 0 && ny < def.rows && grid[ny][nx] === 1) {
            return [nx, ny];
          }
        }
      }
    }
    return [cx, cy];
  }

  function findGridPath(sceneId, startTile, goalTile, state, customObjects) {
    const def = SCENES[sceneId] || SCENES.home;
    const grid = getWalkGrid(sceneId, state, customObjects);
    const [sx, sy] = findNearestWalkable(sceneId, startTile[0], startTile[1], state, customObjects);
    const [gx, gy] = findNearestWalkable(sceneId, goalTile[0], goalTile[1], state, customObjects);
    if (sx === gx && sy === gy) return [[gx, gy]];

    const total = def.cols * def.rows;
    const visited = new Uint8Array(total);
    const parent = new Int16Array(total).fill(-1);
    const queue = [sy * def.cols + sx];
    visited[sy * def.cols + sx] = 1;
    const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    let found = false;

    for (let head = 0; head < queue.length; head += 1) {
      const cur = queue[head];
      const cx = cur % def.cols;
      const cy = Math.floor(cur / def.cols);
      if (cx === gx && cy === gy) {
        found = true;
        break;
      }
      for (const [dx, dy] of dirs) {
        const nx = cx + dx;
        const ny = cy + dy;
        if (nx < 0 || nx >= def.cols || ny < 0 || ny >= def.rows) continue;
        if (grid[ny][nx] !== 1) continue;
        const idx = ny * def.cols + nx;
        if (visited[idx]) continue;
        visited[idx] = 1;
        parent[idx] = cur;
        queue.push(idx);
      }
    }

    if (!found) return [[gx, gy]];
    const path = [];
    let cur = gy * def.cols + gx;
    while (cur !== -1) {
      path.push([cur % def.cols, Math.floor(cur / def.cols)]);
      if (cur === sy * def.cols + sx) break;
      cur = parent[cur];
    }
    path.reverse();
    return path.length > 1 ? path.slice(1) : path;
  }

  function hasClearLineOfSight(sceneId, tileA, tileB, state, customObjects) {
    const def = SCENES[sceneId] || SCENES.home;
    if (Array.isArray(def.blockedPxRects) && def.blockedPxRects.length > 0) {
      const p0 = tileCenterPx(tileA);
      const p1 = tileCenterPx(tileB);
      const dist = Math.hypot(p1.x - p0.x, p1.y - p0.y);
      const steps = Math.max(2, Math.ceil(dist / 4));
      for (let i = 1; i < steps; i += 1) {
        const t = i / steps;
        const sx = p0.x + (p1.x - p0.x) * t;
        const sy = p0.y + (p1.y - p0.y) * t;
        for (const [ox, oy] of [[0, 0], [-3, 0], [3, 0], [0, -3], [0, 3]]) {
          if (!isWalkablePx(sceneId, sx + ox, sy + oy, state, customObjects)) return false;
        }
      }
      return true;
    }
    const grid = getWalkGrid(sceneId, state, customObjects);
    const x0 = tileA[0] + 0.5;
    const y0 = tileA[1] + 0.5;
    const x1 = tileB[0] + 0.5;
    const y1 = tileB[1] + 0.5;
    const dist = Math.hypot(x1 - x0, y1 - y0);
    const steps = Math.max(2, Math.ceil(dist * 3));
    for (let i = 1; i < steps; i += 1) {
      const t = i / steps;
      const sx = x0 + (x1 - x0) * t;
      const sy = y0 + (y1 - y0) * t;
      for (const [ox, oy] of [[0, 0], [-0.22, 0], [0.22, 0], [0, -0.22], [0, 0.22]]) {
        const tx = Math.floor(sx + ox);
        const ty = Math.floor(sy + oy);
        if (!grid[ty] || grid[ty][tx] !== 1) return false;
      }
    }
    return true;
  }

  function smoothGridPath(sceneId, startTile, rawPath, state, customObjects) {
    if (!Array.isArray(rawPath) || rawPath.length <= 2) return rawPath || [];
    const pts = [startTile, ...rawPath];
    const out = [];
    let anchorIdx = 0;
    while (anchorIdx < pts.length - 1) {
      let best = anchorIdx + 1;
      for (let probe = pts.length - 1; probe > anchorIdx + 1; probe -= 1) {
        if (hasClearLineOfSight(sceneId, pts[anchorIdx], pts[probe], state, customObjects)) {
          best = probe;
          break;
        }
      }
      out.push(pts[best]);
      anchorIdx = best;
    }
    return out;
  }

  function tileCenterPx(tile) {
    return {
      x: Math.round(tile[0] * TILE + TILE / 2),
      y: Math.round(tile[1] * TILE + TILE - 3),
    };
  }

  function resolveSpotForLocation(sceneId, locationKey, customObjects, state) {
    const def = SCENES[sceneId] || SCENES.home;
    const key = String(locationKey || '').trim();
    if (sceneId === 'sandbox') {
      const layout = resolveDynamicPlotLayout(customObjects, 'sandbox', state?.sandbox);
      if (layout.byPlotId[key]?.standTile) return layout.byPlotId[key].standTile;
    }
    if (def.locationSpots?.[key]) return def.locationSpots[key];
    if (Array.isArray(customObjects) && customObjects.length) {
      const layout = resolveDynamicPlotLayout(customObjects, sceneId, state?.sandbox);
      if (layout.byPlotId[key]?.standTile) return layout.byPlotId[key].standTile;
    }
    return def.defaultNpcTile;
  }

  function hitTestObject(sceneId, worldX, worldY, customObjects, state) {
    const def = SCENES[sceneId] || SCENES.home;
    const tx = worldX / TILE;
    const ty = worldY / TILE;
    if (sceneId === 'sandbox') {
      const sb = state?.sandbox || {};
      // 1. Check user-placed Sandbox Structures first
      const structs = Array.isArray(sb.structures) ? sb.structures : [];
      for (let i = structs.length - 1; i >= 0; i -= 1) {
        const s = structs[i];
        if (tx >= s.tx && tx <= s.tx + s.w && ty >= s.ty && ty <= s.ty + s.h) {
          return {
            id: s.sid,
            structureId: s.sid,
            blueprint: s.blueprint,
            label: s.name || SANDBOX_BLUEPRINTS[s.blueprint]?.label || '山谷建筑',
            hint: '点击查看或互动 · 开启建造模式可挪动或拆除',
            tx: s.tx,
            ty: s.ty,
            w: s.w,
            h: s.h,
            flipX: Boolean(s.flipX),
            rot: Number(s.rot || 0),
            standTile: [s.tx + Math.floor(s.w / 2), Math.min(SANDBOX_BOUNDS.y1, s.ty + s.h)],
            facing: 'up',
            panel: 'sandbox_structure',
          };
        }
      }
      // 2. Check installed Sandbox Mods (movable or reserve-allocated!)
      if (Array.isArray(customObjects) && customObjects.length) {
        const layout = resolveDynamicPlotLayout(customObjects, 'sandbox', sb);
        for (let i = layout.dynamicObjects.length - 1; i >= 0; i -= 1) {
          const dyn = layout.dynamicObjects[i];
          if (tx >= dyn.tx && tx <= dyn.tx + dyn.w && ty >= dyn.ty && ty <= dyn.ty + dyn.h) {
            return dyn;
          }
        }
      }
    }
    for (let i = def.objects.length - 1; i >= 0; i -= 1) {
      const obj = def.objects[i];
      if (tx >= obj.tx && tx <= obj.tx + obj.w && ty >= obj.ty && ty <= obj.ty + obj.h) {
        return obj;
      }
    }
    return null;
  }

  function px(ctx, x, y, w, h, color) {
    ctx.fillStyle = color;
    ctx.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
  }

  function localTimeForTimezone(tz) {
    const now = new Date();
    try {
      if (tz && typeof Intl !== 'undefined' && Intl.DateTimeFormat) {
        const parts = new Intl.DateTimeFormat('en-GB', {
          hour: '2-digit',
          minute: '2-digit',
          hour12: false,
          timeZone: tz,
        }).formatToParts(now);
        const h = Number(parts.find((p) => p.type === 'hour')?.value ?? now.getHours());
        const m = Number(parts.find((p) => p.type === 'minute')?.value ?? now.getMinutes());
        return { hour: h % 24, minute: m, hhmm: `${String(h % 24).padStart(2, '0')}:${String(m).padStart(2, '0')}` };
      }
    } catch { /* fallback to system clock */ }
    const h = now.getHours();
    const m = now.getMinutes();
    return { hour: h, minute: m, hhmm: `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}` };
  }

  function blit(ctx, img, sc, sr, dx, dy, wTiles = 1, hTiles = 1) {
    if (!img || !img.complete || !img.naturalWidth) return false;
    ctx.drawImage(
      img,
      sc * TILE,
      sr * TILE,
      wTiles * TILE,
      hTiles * TILE,
      Math.round(dx * TILE),
      Math.round(dy * TILE),
      wTiles * TILE,
      hTiles * TILE,
    );
    return true;
  }

  function blitRect(ctx, img, sx, sy, sw, sh, dx, dy, dw, dh) {
    if (!img || !img.complete || !img.naturalWidth) return false;
    ctx.drawImage(img, sx, sy, sw, sh, Math.round(dx), Math.round(dy), Math.round(dw ?? sw), Math.round(dh ?? sh));
    return true;
  }

  // Declarative layered scene manifests (ground + Y-sorted transparent props, 1:1 with manifest.json)
  // World coordinates are 16px/tile (half of 32px art px).
  const SCENE_LAYER_CONFIGS = {
    home: {
      ground: 'assets/town/hd/layers/home/ground.png',
      windowBackdrop: {
        x: 292.0,
        y: 20.0,
        w: 185.0,
        h: 79.0,
        variants: {
          day_clear: 'assets/town/hd/layers/home/windows/day_clear.png',
          dawn: 'assets/town/hd/layers/home/windows/dawn.png',
          dusk: 'assets/town/hd/layers/home/windows/dusk.png',
          night_clear: 'assets/town/hd/layers/home/windows/night_clear.png',
          cloudy: 'assets/town/hd/layers/home/windows/cloudy.png',
          rain: 'assets/town/hd/layers/home/windows/rain.png',
          night_rain: 'assets/town/hd/layers/home/windows/night_rain.png',
          snow: 'assets/town/hd/layers/home/windows/snow.png',
        },
      },
      props: [
        { id: 'wardrobe', sprite: 'wardrobe', file: 'assets/town/hd/layers/home/wardrobe.png', x: 187.0, y: 35.0, w: 42.5, h: 74.0, footY: 102.0 },
        { id: 'study_bookshelf', sprite: 'study_bookshelf', file: 'assets/town/hd/layers/home/study_bookshelf.png', x: 530.5, y: 17.0, w: 135.0, h: 102.0, footY: 111.0 },
        { id: 'nightstand', sprite: 'nightstand', file: 'assets/town/hd/layers/home/nightstand.png', x: 38.0, y: 56.0, w: 38.0, h: 65.0, footY: 114.0 },
        { id: 'sun_plant_w', sprite: 'potted_plant', file: 'assets/town/hd/layers/home/potted_plant.png', x: 283.5, y: 92.5, w: 39.0, h: 54.5, footY: 140.0 },
        { id: 'sun_plant_e', sprite: 'potted_plant', file: 'assets/town/hd/layers/home/potted_plant.png', x: 443.5, y: 92.5, w: 39.0, h: 54.5, footY: 140.0 },
        { id: 'sun_table', sprite: 'sunroom_table', file: 'assets/town/hd/layers/home/sunroom_table.png', x: 358.0, y: 82.0, w: 52.5, h: 70.0, footY: 143.0 },
        { id: 'mirror', sprite: 'mirror', file: 'assets/town/hd/layers/home/mirror.png', x: 222.0, y: 89.0, w: 30.0, h: 61.0, footY: 144.0 },
        { id: 'coat_rack', sprite: 'coat_rack', file: 'assets/town/hd/layers/home/coat_rack.png', x: 703.0, y: 59.0, w: 40.5, h: 109.0, footY: 160.0 },
        { id: 'bed', sprite: 'bed', file: 'assets/town/hd/layers/home/bed.png', x: 78.5, y: 54.0, w: 91.5, h: 123.0, footY: 167.0 },
        { id: 'study_lamp', sprite: 'door_lamp', file: 'assets/town/hd/layers/home/door_lamp.png', x: 672.5, y: 111.5, w: 21.5, h: 67.5, footY: 173.0 },
        { id: 'study_desk', sprite: 'study_desk', file: 'assets/town/hd/layers/home/study_desk.png', x: 568.0, y: 114.5, w: 108.0, h: 74.5, footY: 180.0 },
        { id: 'study_chair', sprite: 'blue_chair', file: 'assets/town/hd/layers/home/blue_chair.png', x: 591.5, y: 156.0, w: 29.0, h: 43.0, footY: 192.0 },
        { id: 'bed_plant', sprite: 'potted_plant', file: 'assets/town/hd/layers/home/potted_plant.png', x: 29.5, y: 158.0, w: 41.0, h: 57.0, footY: 208.0 },
        { id: 'entry_stool_l', sprite: 'wood_stool', file: 'assets/town/hd/layers/home/wood_stool.png', x: 528.0, y: 295.0, w: 26.0, h: 28.0, footY: 318.0 },
        { id: 'entry_stool_r', sprite: 'wood_stool', file: 'assets/town/hd/layers/home/wood_stool.png', x: 557.0, y: 295.0, w: 26.0, h: 28.0, footY: 318.0 },
        { id: 'entry_palm', sprite: 'potted_plant', file: 'assets/town/hd/layers/home/potted_plant.png', x: 660.0, y: 269.5, w: 52.0, h: 72.5, footY: 334.0 },
        { id: 'floor_lamp', sprite: 'floor_lamp', file: 'assets/town/hd/layers/home/floor_lamp.png', x: 122.5, y: 258.0, w: 33.5, h: 85.0, footY: 336.0 },
        { id: 'side_table_w', sprite: 'flower_side_table', file: 'assets/town/hd/layers/home/flower_side_table.png', x: 155.5, y: 290.0, w: 31.0, h: 64.0, footY: 347.0 },
        { id: 'sofa', sprite: 'sofa', file: 'assets/town/hd/layers/home/sofa.png', x: 207.5, y: 288.0, w: 167.5, h: 76.0, footY: 330.0 },
        { id: 'workstation', sprite: 'workstation', file: 'assets/town/hd/layers/home/workstation.png', x: 410.0, y: 293.5, w: 56.0, h: 73.5, footY: 359.0 },
        { id: 'coffee_table', sprite: 'coffee_table', file: 'assets/town/hd/layers/home/coffee_table.png', x: 235.5, y: 324.5, w: 105.5, h: 75.5, footY: 391.0 },
        { id: 'armchair', sprite: 'armchair', file: 'assets/town/hd/layers/home/armchair.png', x: 112.5, y: 336.5, w: 69.0, h: 82.5, footY: 410.0 },
        { id: 'living_plant_e', sprite: 'potted_plant', file: 'assets/town/hd/layers/home/potted_plant.png', x: 442.5, y: 362.0, w: 41.5, h: 58.0, footY: 413.0 },
        { id: 'living_plant_w', sprite: 'potted_plant', file: 'assets/town/hd/layers/home/potted_plant.png', x: 92.0, y: 400.0, w: 40.0, h: 56.0, footY: 449.0 },
        { id: 'entry_dresser', sprite: 'entry_dresser', file: 'assets/town/hd/layers/home/entry_dresser.png', x: 686.0, y: 381.0, w: 42.0, h: 81.0, footY: 454.0 },
        { id: 'door_lamp', sprite: 'door_lamp', file: 'assets/town/hd/layers/home/door_lamp.png', x: 444.5, y: 435.0, w: 19.5, h: 61.0, footY: 490.0 },
        { id: 'door_plant', sprite: 'potted_plant', file: 'assets/town/hd/layers/home/potted_plant.png', x: 326.0, y: 446.0, w: 38.5, h: 54.0, footY: 493.0 },
      ],
    },
    town: {
      ground: 'assets/town/hd/layers/town/ground.png',
      props: [
        { id: 'whale_loft', sprite: 'whale_loft', file: 'assets/town/hd/layers/town/whale_loft.png', x: 113.0, y: 15.0, w: 122.5, h: 128.0, footY: 136.0 },
        { id: 'cafe_red', sprite: 'cafe_red', file: 'assets/town/hd/layers/town/cafe_red.png', x: 241.5, y: 65.0, w: 101.0, h: 112.0, footY: 171.0 },
        { id: 'bookstore_green', sprite: 'bookstore_green', file: 'assets/town/hd/layers/town/bookstore_green.png', x: 336.0, y: 57.0, w: 102.0, h: 120.0, footY: 171.0 },
        { id: 'post_office_tea', sprite: 'post_office_tea', file: 'assets/town/hd/layers/town/post_office_tea.png', x: 435.0, y: 61.0, w: 114.0, h: 116.5, footY: 171.5 },
        { id: 'vinyl_dark', sprite: 'vinyl_dark', file: 'assets/town/hd/layers/town/vinyl_dark.png', x: 560.5, y: 56.5, w: 105.0, h: 121.0, footY: 171.5 },
        { id: 'east_arch', sprite: 'east_arch', file: 'assets/town/hd/layers/town/east_arch.png', x: 661.0, y: 138.0, w: 94.0, h: 77.0, footY: 210.0 },
        { id: 'pot_nw_daisy', sprite: 'daisy_bowl', file: 'assets/town/hd/layers/town/daisy_bowl.png', x: 243.0, y: 199.0, w: 32.0, h: 31.0, footY: 224.0 },
        { id: 'east_oak_tree', sprite: 'oak_tree', file: 'assets/town/hd/layers/town/oak_tree.png', x: 614.5, y: 199.0, w: 73.0, h: 88.0, footY: 278.0 },
        { id: 'bulletin', sprite: 'bulletin', file: 'assets/town/hd/layers/town/bulletin.png', x: 186.0, y: 228.0, w: 72.0, h: 68.0, footY: 291.0 },
        { id: 'fountain', sprite: 'fountain', file: 'assets/town/hd/layers/town/fountain.png', x: 346.0, y: 193.0, w: 120.0, h: 118.0, footY: 300.0 },
        { id: 'pot_se_lavender', sprite: 'lavender_barrel', file: 'assets/town/hd/layers/town/lavender_barrel.png', x: 454.0, y: 272.0, w: 26.0, h: 38.0, footY: 303.0 },
        { id: 'shop_red', sprite: 'shop_red', file: 'assets/town/hd/layers/town/shop_red.png', x: 511.0, y: 174.0, w: 110.0, h: 149.0, footY: 315.0 },
        { id: 'bench_sw', sprite: 'bench', file: 'assets/town/hd/layers/town/bench.png', x: 196.0, y: 319.5, w: 60.0, h: 38.5, footY: 353.0 },
        { id: 'east_lamp', sprite: 'streetlamp', file: 'assets/town/hd/layers/town/streetlamp.png', x: 552.0, y: 319.0, w: 14.0, h: 54.0, footY: 369.0 },
        { id: 'stump_left', sprite: 'stump_stool', file: 'assets/town/hd/layers/town/stump_stool.png', x: 105.5, y: 370.0, w: 27.0, h: 24.0, footY: 388.0 },
        { id: 'campfire', sprite: 'campfire', file: 'assets/town/hd/layers/town/campfire.png', x: 131.0, y: 357.0, w: 54.0, h: 41.0, footY: 388.0 },
        { id: 'log_bench_right', sprite: 'log_bench', file: 'assets/town/hd/layers/town/log_bench.png', x: 185.0, y: 370.0, w: 40.0, h: 29.0, footY: 392.0 },
        { id: 'sw_lamp', sprite: 'streetlamp', file: 'assets/town/hd/layers/town/streetlamp.png', x: 288.5, y: 347.0, w: 13.5, h: 51.0, footY: 394.0 },
        { id: 'stall_blue', sprite: 'stall_blue', file: 'assets/town/hd/layers/town/stall_blue.png', x: 408.0, y: 358.0, w: 66.0, h: 66.0, footY: 419.0 },
        { id: 'stall_red', sprite: 'stall_red', file: 'assets/town/hd/layers/town/stall_red.png', x: 485.5, y: 355.0, w: 65.5, h: 69.0, footY: 419.0 },
        { id: 'neighbor1_green', sprite: 'neighbor1_green', file: 'assets/town/hd/layers/town/neighbor1_green.png', x: 565.0, y: 311.0, w: 92.5, h: 117.0, footY: 421.0 },
        { id: 'neighbor2_yellow', sprite: 'neighbor2_yellow', file: 'assets/town/hd/layers/town/neighbor2_yellow.png', x: 658.0, y: 311.0, w: 92.5, h: 117.0, footY: 421.0 },
        { id: 'sw_big_tree', sprite: 'oak_tree', file: 'assets/town/hd/layers/town/oak_tree.png', x: 217.0, y: 352.0, w: 82.5, h: 99.0, footY: 442.0 },
        { id: 'lighthouse', sprite: 'lighthouse', file: 'assets/town/hd/layers/town/lighthouse.png', x: 643.5, y: 432.0, w: 101.5, h: 137.0, footY: 557.0 },
      ],
    },
    west_peninsula: {
      ground: 'assets/town/hd/layers/west_peninsula/ground.png',
      props: [
        { id: 'stargaze_deck', sprite: 'stargaze_deck', file: 'assets/town/hd/layers/west_peninsula/stargaze_deck.png', x: 262.0, y: 37.5, w: 142.0, h: 100.5, footY: 76.0 },
        { id: 'pine_nw', sprite: 'coastal_pine', file: 'assets/town/hd/layers/west_peninsula/coastal_pine.png', x: 76.5, y: 43.0, w: 39.0, h: 66.0, footY: 101.0 },
        { id: 'pine_west_deck', sprite: 'coastal_pine', file: 'assets/town/hd/layers/west_peninsula/coastal_pine.png', x: 218.5, y: 40.0, w: 41.5, h: 71.0, footY: 103.0 },
        { id: 'pine_ne_lh', sprite: 'coastal_pine', file: 'assets/town/hd/layers/west_peninsula/coastal_pine.png', x: 165.5, y: 50.0, w: 37.5, h: 64.0, footY: 106.0 },
        { id: 'oak_east_bluff', sprite: 'coastal_oak', file: 'assets/town/hd/layers/west_peninsula/coastal_oak.png', x: 407.5, y: 48.0, w: 61.5, h: 80.0, footY: 118.0 },
        { id: 'pine_nw_outer', sprite: 'coastal_pine', file: 'assets/town/hd/layers/west_peninsula/coastal_pine.png', x: 47.0, y: 59.0, w: 40.0, h: 68.0, footY: 119.0 },
        { id: 'stargaze_deck_front', sprite: 'stargaze_deck_front', file: 'assets/town/hd/layers/west_peninsula/stargaze_deck_front.png', x: 262.0, y: 95.5, w: 142.0, h: 42.5, footY: 128.0 },
        { id: 'mushroom_stump', sprite: 'mushroom_stump', file: 'assets/town/hd/layers/props/mushroom_stump.png', x: 214.0, y: 114.0, w: 24.0, h: 18.0, footY: 128.0 },
        { id: 'shrub_ne_cliff', sprite: 'blossom_shrub', file: 'assets/town/hd/layers/props/blossom_shrub.png', x: 459.0, y: 123.0, w: 26.0, h: 23.0, footY: 141.0 },
        { id: 'lighthouse', sprite: 'lighthouse', file: 'assets/town/hd/layers/west_peninsula/lighthouse.png', x: 114.0, y: 3.0, w: 50.0, h: 150.0, footY: 144.0 },
        { id: 'pot_lighthouse', sprite: 'wildflower_pot', file: 'assets/town/hd/layers/props/wildflower_pot.png', x: 101.5, y: 139.0, w: 17.5, h: 22.0, footY: 158.0 },
        { id: 'shrub_w_cliff', sprite: 'blossom_shrub', file: 'assets/town/hd/layers/props/blossom_shrub.png', x: 58.5, y: 143.0, w: 25.0, h: 22.0, footY: 160.0 },
        { id: 'lantern_stairs', sprite: 'garden_lantern', file: 'assets/town/hd/layers/props/garden_lantern.png', x: 191.5, y: 142.0, w: 11.0, h: 35.0, footY: 173.0 },
        { id: 'mailbox_bridge', sprite: 'coastal_mailbox', file: 'assets/town/hd/layers/props/coastal_mailbox.png', x: 428.5, y: 153.0, w: 19.0, h: 30.0, footY: 179.0 },
        { id: 'easel_lighthouse', sprite: 'easel_lighthouse', file: 'assets/town/hd/layers/props/easel_lighthouse.png', x: 217.5, y: 153.0, w: 23.0, h: 38.0, footY: 186.0 },
        { id: 'picnic_set', sprite: 'picnic_set', file: 'assets/town/hd/layers/west_peninsula/picnic_set.png', x: 271.5, y: 168.5, w: 73.0, h: 39.5, footY: 200.0 },
        { id: 'camping_lantern', sprite: 'camping_lantern_book', file: 'assets/town/hd/layers/props/camping_lantern_book.png', x: 343.0, y: 180.0, w: 22.0, h: 26.0, footY: 202.0 },
        { id: 'camp_chair', sprite: 'camp_chair', file: 'assets/town/hd/layers/props/camp_chair.png', x: 248.0, y: 177.0, w: 22.0, h: 31.0, footY: 203.0 },
        { id: 'oak_sw_edge', sprite: 'coastal_oak', file: 'assets/town/hd/layers/west_peninsula/coastal_oak.png', x: 55.0, y: 147.0, w: 58.5, h: 76.0, footY: 213.0 },
        { id: 'hydrangea_bridge', sprite: 'hydrangea_barrel', file: 'assets/town/hd/layers/props/hydrangea_barrel.png', x: 430.0, y: 203.0, w: 22.5, h: 25.0, footY: 224.0 },
        { id: 'guitar_stump', sprite: 'guitar_stump', file: 'assets/town/hd/layers/props/guitar_stump.png', x: 379.5, y: 201.5, w: 27.0, h: 31.5, footY: 228.0 },
        { id: 'shrub_se_bluff', sprite: 'blossom_shrub', file: 'assets/town/hd/layers/props/blossom_shrub.png', x: 425.0, y: 243.0, w: 26.0, h: 23.0, footY: 261.0 },
        { id: 'bench_west', sprite: 'park_bench', file: 'assets/town/hd/layers/props/park_bench.png', x: 99.0, y: 242.0, w: 40.0, h: 27.0, footY: 264.0 },
        { id: 'pot_bench', sprite: 'wildflower_pot', file: 'assets/town/hd/layers/props/wildflower_pot.png', x: 83.5, y: 249.0, w: 17.5, h: 22.0, footY: 268.0 },
        { id: 'fence_south', sprite: 'low_fence', file: 'assets/town/hd/layers/props/low_fence.png', x: 311.0, y: 252.0, w: 36.0, h: 24.0, footY: 271.0 },
        { id: 'lantern_south', sprite: 'garden_lantern', file: 'assets/town/hd/layers/props/garden_lantern.png', x: 361.5, y: 243.0, w: 11.0, h: 35.0, footY: 274.0 },
        { id: 'rocks_south_w', sprite: 'coastal_rocks_flowers', file: 'assets/town/hd/layers/props/coastal_rocks_flowers.png', x: 266.5, y: 256.0, w: 31.5, h: 25.0, footY: 275.0 },
        { id: 'fishing_basket', sprite: 'fishing_basket', file: 'assets/town/hd/layers/props/fishing_basket.png', x: 153.5, y: 274.0, w: 33.0, h: 22.0, footY: 292.0 },
        { id: 'signpost_south', sprite: 'coastal_signpost', file: 'assets/town/hd/layers/props/coastal_signpost.png', x: 400.5, y: 263.0, w: 23.0, h: 36.0, footY: 294.0 },
      ],
    },
    sandbox: {
      ground: 'assets/town/hd/layers/sandbox/ground.png',
      props: [
        { id: 'oak_n_west_mine', sprite: 'valley_oak', file: 'assets/town/hd/layers/sandbox/valley_oak.png', x: 327.0, y: 33.0, w: 66.5, h: 85.0, footY: 107.0 },
        { id: 'oak_nw_2', sprite: 'valley_oak', file: 'assets/town/hd/layers/sandbox/valley_oak.png', x: 148.5, y: 38.0, w: 63.5, h: 81.0, footY: 108.0 },
        { id: 'oak_n_east_mine', sprite: 'valley_oak', file: 'assets/town/hd/layers/sandbox/valley_oak.png', x: 632.0, y: 34.0, w: 66.5, h: 85.0, footY: 108.0 },
        { id: 'oak_ne_1', sprite: 'valley_oak', file: 'assets/town/hd/layers/sandbox/valley_oak.png', x: 812.0, y: 38.0, w: 66.0, h: 84.0, footY: 111.0 },
        { id: 'oak_nw_1', sprite: 'valley_oak', file: 'assets/town/hd/layers/sandbox/valley_oak.png', x: 5.5, y: 42.0, w: 67.5, h: 86.0, footY: 117.0 },
        { id: 'crystal_mine_w', sprite: 'crystal_cluster_a', file: 'assets/town/hd/layers/sandbox/crystal_cluster_a.png', x: 411.0, y: 96.0, w: 34.0, h: 31.0, footY: 122.0 },
        { id: 'crystal_mine_e', sprite: 'crystal_cluster_b', file: 'assets/town/hd/layers/sandbox/crystal_cluster_b.png', x: 580.0, y: 96.0, w: 34.0, h: 31.0, footY: 122.0 },
        { id: 'oak_ne_2', sprite: 'valley_oak', file: 'assets/town/hd/layers/sandbox/valley_oak.png', x: 943.0, y: 48.0, w: 70.5, h: 90.0, footY: 127.0 },
        { id: 'stump_nw', sprite: 'mushroom_stump', file: 'assets/town/hd/layers/props/mushroom_stump.png', x: 77.5, y: 122.5, w: 23.0, h: 17.5, footY: 136.0 },
        { id: 'lantern_west_gate', sprite: 'garden_lantern', file: 'assets/town/hd/layers/props/garden_lantern.png', x: 99.5, y: 195.0, w: 11.5, h: 36.0, footY: 227.0 },
        { id: 'sign_east_trail', sprite: 'coastal_signpost', file: 'assets/town/hd/layers/props/coastal_signpost.png', x: 911.5, y: 205.0, w: 23.0, h: 36.0, footY: 236.0 },
        { id: 'west_arch', sprite: 'west_arch', file: 'assets/town/hd/layers/sandbox/west_arch.png', x: 11.0, y: 203.0, w: 98.0, h: 85.0, footY: 278.0 },
        { id: 'lantern_east_trail', sprite: 'garden_lantern', file: 'assets/town/hd/layers/props/garden_lantern.png', x: 937.5, y: 273.0, w: 11.5, h: 36.0, footY: 305.0 },
        { id: 'oak_sw_1', sprite: 'valley_oak', file: 'assets/town/hd/layers/sandbox/valley_oak.png', x: -2.5, y: 309.0, w: 67.5, h: 86.0, footY: 384.0 },
        { id: 'oak_se_1', sprite: 'valley_oak', file: 'assets/town/hd/layers/sandbox/valley_oak.png', x: 949.0, y: 329.0, w: 70.0, h: 89.0, footY: 407.0 },
        { id: 'oak_sw_2', sprite: 'valley_oak', file: 'assets/town/hd/layers/sandbox/valley_oak.png', x: 8.5, y: 443.0, w: 71.5, h: 91.0, footY: 523.0 },
        { id: 'oak_se_2', sprite: 'valley_oak', file: 'assets/town/hd/layers/sandbox/valley_oak.png', x: 932.5, y: 464.0, w: 71.5, h: 91.0, footY: 544.0 },
        { id: 'shrub_sw', sprite: 'blossom_shrub', file: 'assets/town/hd/layers/props/blossom_shrub.png', x: 97.0, y: 566.0, w: 26.0, h: 23.0, footY: 584.0 },
        { id: 'shrub_se', sprite: 'blossom_shrub', file: 'assets/town/hd/layers/props/blossom_shrub.png', x: 877.0, y: 566.0, w: 26.0, h: 23.0, footY: 584.0 },
        { id: 'bench_south_w', sprite: 'park_bench', file: 'assets/town/hd/layers/props/park_bench.png', x: 251.5, y: 564.5, w: 41.0, h: 27.5, footY: 587.0 },
        { id: 'bench_south_e', sprite: 'park_bench', file: 'assets/town/hd/layers/props/park_bench.png', x: 699.5, y: 564.5, w: 41.0, h: 27.5, footY: 587.0 },
        { id: 'lantern_south_w', sprite: 'garden_lantern', file: 'assets/town/hd/layers/props/garden_lantern.png', x: 233.5, y: 557.0, w: 11.5, h: 36.0, footY: 589.0 },
        { id: 'lantern_south_e', sprite: 'garden_lantern', file: 'assets/town/hd/layers/props/garden_lantern.png', x: 747.5, y: 557.0, w: 11.5, h: 36.0, footY: 589.0 },
      ],
    },
    teashop: {
      ground: 'assets/town/hd/layers/teashop/ground.png',
      windowBackdrop: {
        x: 155.0,
        y: 10.0,
        w: 80.0,
        h: 59.0,
        variants: {
          day_clear: 'assets/town/hd/layers/teashop/windows/day_clear.png',
          dawn: 'assets/town/hd/layers/teashop/windows/dawn.png',
          dusk: 'assets/town/hd/layers/teashop/windows/dusk.png',
          night_clear: 'assets/town/hd/layers/teashop/windows/night_clear.png',
          cloudy: 'assets/town/hd/layers/teashop/windows/cloudy.png',
          rain: 'assets/town/hd/layers/teashop/windows/rain.png',
          night_rain: 'assets/town/hd/layers/teashop/windows/night_rain.png',
          snow: 'assets/town/hd/layers/teashop/windows/snow.png',
        },
      },
      props: [
        { id: 'window_vase', sprite: 'window_vase', file: 'assets/town/hd/layers/teashop/window_vase.png', x: 216.0, y: 46.0, w: 27.0, h: 35.0, footY: 78.0 },
        { id: 'back_bar_shelf', sprite: 'back_bar_shelf', file: 'assets/town/hd/layers/teashop/back_bar_shelf.png', x: 16.0, y: 38.0, w: 106.0, h: 109.0, footY: 76.0 },
        { id: 'plant_tr', sprite: 'porcelain_plant', file: 'assets/town/hd/layers/teashop/porcelain_plant.png', x: 338.5, y: 48.0, w: 34.0, h: 71.0, footY: 111.0 },
        { id: 'booth_up_ch_l', sprite: 'velvet_chair_l', file: 'assets/town/hd/layers/teashop/velvet_chair_l.png', x: 247.0, y: 77.0, w: 28.0, h: 44.0, footY: 115.0 },
        { id: 'booth_up_ch_r', sprite: 'velvet_chair_r', file: 'assets/town/hd/layers/teashop/velvet_chair_r.png', x: 307.5, y: 77.0, w: 28.0, h: 44.0, footY: 115.0 },
        { id: 'booth_up_table', sprite: 'dessert_table', file: 'assets/town/hd/layers/teashop/dessert_table.png', x: 271.0, y: 69.0, w: 40.0, h: 54.0, footY: 117.0 },
        { id: 'bar_counter', sprite: 'bar_counter', file: 'assets/town/hd/layers/teashop/bar_counter.png', x: 11.0, y: 74.0, w: 143.0, h: 78.0, footY: 145.0 },
        { id: 'lamp_right', sprite: 'lamp_console', file: 'assets/town/hd/layers/teashop/lamp_console.png', x: 349.0, y: 112.0, w: 24.0, h: 49.0, footY: 155.0 },
        { id: 'booth_lo_ch_l', sprite: 'velvet_chair_l', file: 'assets/town/hd/layers/teashop/velvet_chair_l.png', x: 247.0, y: 137.0, w: 28.0, h: 44.0, footY: 175.0 },
        { id: 'booth_lo_ch_r', sprite: 'velvet_chair_r', file: 'assets/town/hd/layers/teashop/velvet_chair_r.png', x: 307.5, y: 137.0, w: 28.0, h: 44.0, footY: 175.0 },
        { id: 'booth_lo_table', sprite: 'dessert_table', file: 'assets/town/hd/layers/teashop/dessert_table.png', x: 271.0, y: 129.0, w: 40.0, h: 54.0, footY: 177.0 },
        { id: 'console_right', sprite: 'console_vase', file: 'assets/town/hd/layers/teashop/console_vase.png', x: 348.0, y: 144.0, w: 26.0, h: 74.0, footY: 212.0 },
        { id: 'console_left', sprite: 'console_vase', file: 'assets/town/hd/layers/teashop/console_vase.png', x: 10.0, y: 133.0, w: 29.0, h: 85.0, footY: 212.0 },
        { id: 'door_lantern', sprite: 'door_lantern', file: 'assets/town/hd/layers/teashop/door_lantern.png', x: 209.0, y: 199.0, w: 15.0, h: 27.0, footY: 224.0 },
      ],
    },
    library: {
      ground: 'assets/town/hd/layers/library/ground.png',
      windowBackdrop: {
        x: 160.0,
        y: 12.0,
        w: 95.0,
        h: 58.0,
        variants: {
          day_clear: 'assets/town/hd/layers/library/windows/day_clear.png',
          dawn: 'assets/town/hd/layers/library/windows/dawn.png',
          dusk: 'assets/town/hd/layers/library/windows/dusk.png',
          night_clear: 'assets/town/hd/layers/library/windows/night_clear.png',
          cloudy: 'assets/town/hd/layers/library/windows/cloudy.png',
          rain: 'assets/town/hd/layers/library/windows/rain.png',
          night_rain: 'assets/town/hd/layers/library/windows/night_rain.png',
          snow: 'assets/town/hd/layers/library/windows/snow.png',
        },
      },
      props: [
        { id: 'window_pot', sprite: 'window_pot', file: 'assets/town/hd/layers/library/window_pot.png', x: 229.0, y: 54.0, w: 21.0, h: 27.0, footY: 78.0 },
        { id: 'shelf_workshop', sprite: 'shelf_workshop', file: 'assets/town/hd/layers/library/shelf_workshop.png', x: 14.0, y: 9.0, w: 74.0, h: 93.0, footY: 82.0 },
        { id: 'shelf_memory', sprite: 'shelf_memory', file: 'assets/town/hd/layers/library/shelf_memory.png', x: 98.0, y: 15.0, w: 58.0, h: 83.0, footY: 82.0 },
        { id: 'shelf_chronicle', sprite: 'shelf_chronicle', file: 'assets/town/hd/layers/library/shelf_chronicle.png', x: 274.0, y: 13.0, w: 69.0, h: 91.0, footY: 82.0 },
        { id: 'librarian_chair', sprite: 'librarian_chair', file: 'assets/town/hd/layers/library/librarian_chair.png', x: 60.0, y: 92.0, w: 24.0, h: 31.0, footY: 98.0 },
        { id: 'floor_lamp', sprite: 'floor_lamp', file: 'assets/town/hd/layers/library/floor_lamp.png', x: 344.0, y: 91.0, w: 21.0, h: 55.0, footY: 140.0 },
        { id: 'terracotta_armchair', sprite: 'terracotta_armchair', file: 'assets/town/hd/layers/library/terracotta_armchair.png', x: 304.0, y: 110.0, w: 43.0, h: 48.0, footY: 152.0 },
        { id: 'tea_side_table', sprite: 'tea_side_table', file: 'assets/town/hd/layers/library/tea_side_table.png', x: 278.0, y: 130.0, w: 25.0, h: 32.0, footY: 157.0 },
        { id: 'reading_desk', sprite: 'reading_desk', file: 'assets/town/hd/layers/library/reading_desk.png', x: 23.0, y: 107.0, w: 91.0, h: 59.0, footY: 158.0 },
        { id: 'desk_chair_front', sprite: 'desk_chair_front', file: 'assets/town/hd/layers/library/desk_chair_front.png', x: 49.0, y: 154.0, w: 26.0, h: 31.0, footY: 180.0 },
        { id: 'corner_book_cabinet', sprite: 'corner_book_cabinet', file: 'assets/town/hd/layers/library/corner_book_cabinet.png', x: 311.0, y: 169.0, w: 53.0, h: 38.0, footY: 202.0 },
        { id: 'corner_plant_bl', sprite: 'corner_plant_bl', file: 'assets/town/hd/layers/library/corner_plant_bl.png', x: 12.0, y: 172.0, w: 30.0, h: 37.0, footY: 204.0 },
        { id: 'door_lantern', sprite: 'door_lantern', file: 'assets/town/hd/layers/library/door_lantern.png', x: 211.0, y: 206.0, w: 12.0, h: 22.0, footY: 226.0 },
      ],
    },
    vinyl_room: {
      ground: 'assets/town/hd/layers/vinyl_room/ground.png',
      windowBackdrop: {
        x: 171.0,
        y: 26.0,
        w: 43.0,
        h: 45.0,
        variants: {
          day_clear: 'assets/town/hd/layers/library/windows/day_clear.png',
          dawn: 'assets/town/hd/layers/library/windows/dawn.png',
          dusk: 'assets/town/hd/layers/library/windows/dusk.png',
          night_clear: 'assets/town/hd/layers/library/windows/night_clear.png',
          cloudy: 'assets/town/hd/layers/library/windows/cloudy.png',
          rain: 'assets/town/hd/layers/library/windows/rain.png',
          night_rain: 'assets/town/hd/layers/library/windows/night_rain.png',
          snow: 'assets/town/hd/layers/library/windows/snow.png',
        },
      },
      props: [
        { id: 'vinyl_rack_fl', sprite: 'vinyl_rack_fl', file: 'assets/town/hd/layers/vinyl_room/vinyl_rack_fl.png', x: 272.0, y: 106.0, w: 53.0, h: 38.0, footY: 142.0 },
        { id: 'vinyl_rack_fr', sprite: 'vinyl_rack_fr', file: 'assets/town/hd/layers/vinyl_room/vinyl_rack_fr.png', x: 327.0, y: 105.0, w: 37.0, h: 39.0, footY: 142.0 },
        { id: 'vinyl_crate_l', sprite: 'vinyl_crate_l', file: 'assets/town/hd/layers/vinyl_room/vinyl_crate_l.png', x: 251.0, y: 122.5, w: 19.0, h: 22.0, footY: 143.0 },
        { id: 'lounge_sofa', sprite: 'lounge_sofa', file: 'assets/town/hd/layers/vinyl_room/lounge_sofa.png', x: 272.0, y: 161.0, w: 67.0, h: 37.0, footY: 184.0 },
        { id: 'speaker_l', sprite: 'speaker_l', file: 'assets/town/hd/layers/vinyl_room/speaker_l.png', x: 249.5, y: 159.0, w: 20.0, h: 43.0, footY: 200.0 },
        { id: 'speaker_r', sprite: 'speaker_r', file: 'assets/town/hd/layers/vinyl_room/speaker_r.png', x: 340.5, y: 159.0, w: 20.0, h: 43.0, footY: 200.0 },
        { id: 'dj_console', sprite: 'dj_console', file: 'assets/town/hd/layers/vinyl_room/dj_console.png', x: 23.0, y: 155.0, w: 101.0, h: 66.0, footY: 218.0 },
        { id: 'lounge_table', sprite: 'lounge_table', file: 'assets/town/hd/layers/vinyl_room/lounge_table.png', x: 285.0, y: 194.0, w: 40.0, h: 34.0, footY: 226.0 },
        { id: 'dj_stool', sprite: 'dj_stool', file: 'assets/town/hd/layers/vinyl_room/dj_stool.png', x: 65.0, y: 203.0, w: 17.0, h: 24.0, footY: 227.0 },
      ],
    },
  };

  // Phase 1 Living World InterestZones (logical px, 1 tile = 16px) — replaces rigid single-tile standing with natural zone sampling & pacing!
  const INTEREST_ZONES = {
    home: [
      { id: 'home:sofa', rect: { x: 196, y: 332, w: 180, h: 22 }, lookAt: { x: 288, y: 382 }, tags: ['cozy', 'rest', 'social'] },
      { id: 'home:living_rug', rect: { x: 196, y: 396, w: 204, h: 48 }, lookAt: { x: 288, y: 338 }, tags: ['cozy', 'social'] },
      { id: 'home:window', rect: { x: 316, y: 148, w: 132, h: 52 }, lookAt: { x: 384, y: 56 }, tags: ['scenic', 'window', 'calm'] },
      { id: 'home:greenhouse', rect: { x: 324, y: 150, w: 120, h: 48 }, lookAt: { x: 384, y: 120 }, tags: ['plant', 'calm'] },
      { id: 'home:desk', rect: { x: 560, y: 198, w: 128, h: 34 }, lookAt: { x: 620, y: 154 }, tags: ['study', 'book'] },
      { id: 'home:shelf', rect: { x: 534, y: 116, w: 140, h: 22 }, lookAt: { x: 600, y: 78 }, tags: ['book', 'curious'] },
      { id: 'home:bed', rect: { x: 174, y: 126, w: 46, h: 74 }, lookAt: { x: 124, y: 130 }, tags: ['cozy', 'rest'] },
      { id: 'home:balcony', rect: { x: 540, y: 340, w: 136, h: 96 }, lookAt: { x: 618, y: 452 }, tags: ['foyer', 'stroll'] },
      { id: 'home:player_desk', rect: { x: 378, y: 318, w: 28, h: 70 }, lookAt: { x: 438, y: 340 }, tags: ['desk', 'social'] },
    ],
    teashop: [
      { id: 'teashop:bar_inside', rect: { x: 56, y: 82, w: 96, h: 13 }, lookAt: { x: 100, y: 142 }, tags: ['tea', 'work'] },
      { id: 'teashop:counter', rect: { x: 46, y: 154, w: 118, h: 44 }, lookAt: { x: 90, y: 118 }, tags: ['tea', 'social'] },
      { id: 'teashop:window', rect: { x: 168, y: 108, w: 72, h: 32 }, lookAt: { x: 198, y: 48 }, tags: ['window', 'scenic'] },
      { id: 'teashop:booths', rect: { x: 186, y: 126, w: 58, h: 66 }, lookAt: { x: 290, y: 150 }, tags: ['tea', 'cozy', 'social'] },
    ],
    library: [
      { id: 'library:librarian_seat', rect: { x: 34, y: 103, w: 90, h: 24 }, lookAt: { x: 70, y: 148 }, tags: ['book', 'work'] },
      { id: 'library:shelf_workshop', rect: { x: 24, y: 103, w: 74, h: 22 }, lookAt: { x: 52, y: 65 }, tags: ['book', 'curious'] },
      { id: 'library:shelf_memory', rect: { x: 100, y: 103, w: 62, h: 24 }, lookAt: { x: 128, y: 65 }, tags: ['book', 'calm'] },
      { id: 'library:shelf_chronicle', rect: { x: 242, y: 103, w: 94, h: 24 }, lookAt: { x: 306, y: 65 }, tags: ['book', 'curious'] },
      { id: 'library:window', rect: { x: 162, y: 103, w: 86, h: 30 }, lookAt: { x: 205, y: 44 }, tags: ['window', 'scenic'] },
      { id: 'library:reading_desk', rect: { x: 120, y: 130, w: 76, h: 58 }, lookAt: { x: 70, y: 140 }, tags: ['book', 'social'] },
      { id: 'library:cat_nook', rect: { x: 210, y: 126, w: 66, h: 64 }, lookAt: { x: 324, y: 140 }, tags: ['cozy', 'cat'] },
    ],
    vinyl_room: [
      { id: 'vinyl:dj_booth', rect: { x: 36, y: 148, w: 96, h: 36 }, lookAt: { x: 76, y: 205 }, tags: ['music', 'work'] },
      { id: 'vinyl:stage', rect: { x: 40, y: 146, w: 124, h: 36 }, lookAt: { x: 96, y: 112 }, tags: ['music', 'stage'] },
      { id: 'vinyl:rack', rect: { x: 248, y: 97, w: 100, h: 16 }, lookAt: { x: 304, y: 128 }, tags: ['music', 'curious'] },
      { id: 'vinyl:lounge', rect: { x: 274, y: 185, w: 64, h: 14 }, lookAt: { x: 304, y: 214 }, tags: ['music', 'cozy'] },
      { id: 'vinyl:window', rect: { x: 166, y: 100, w: 66, h: 42 }, lookAt: { x: 192, y: 50 }, tags: ['window', 'scenic'] },
    ],
    town: [
      { id: 'town:board', rect: { x: 320, y: 280, w: 144, h: 72 }, lookAt: { x: 400, y: 244 }, tags: ['scenic', 'social'] },
      { id: 'town:bulletin', rect: { x: 192, y: 288, w: 72, h: 44 }, lookAt: { x: 224, y: 252 }, tags: ['curious', 'news'] },
      { id: 'town:park', rect: { x: 124, y: 388, w: 104, h: 52 }, lookAt: { x: 160, y: 374 }, tags: ['cozy', 'scenic'] },
      { id: 'town:bottle_cove', rect: { x: 204, y: 448, w: 144, h: 36 }, lookAt: { x: 276, y: 520 }, tags: ['sea', 'scenic'] },
      { id: 'town:shop', rect: { x: 512, y: 312, w: 96, h: 48 }, lookAt: { x: 560, y: 276 }, tags: ['shop', 'curious'] },
      { id: 'town:cafe', rect: { x: 448, y: 176, w: 80, h: 36 }, lookAt: { x: 488, y: 140 }, tags: ['tea', 'shelter'] },
      { id: 'town:bookstore', rect: { x: 352, y: 176, w: 80, h: 36 }, lookAt: { x: 392, y: 140 }, tags: ['book', 'shelter'] },
      { id: 'town:vinyl_kiosk', rect: { x: 576, y: 176, w: 80, h: 36 }, lookAt: { x: 616, y: 140 }, tags: ['music', 'shelter'] },
    ],
    west_peninsula: [
      { id: 'west:stargaze_deck', rect: { x: 288, y: 76, w: 96, h: 20 }, lookAt: { x: 336, y: 20 }, tags: ['scenic', 'sea'] },
      { id: 'west:lighthouse', rect: { x: 160, y: 160, w: 64, h: 44 }, lookAt: { x: 140, y: 120 }, tags: ['scenic', 'shelter'] },
      { id: 'west:picnic', rect: { x: 256, y: 208, w: 112, h: 48 }, lookAt: { x: 310, y: 185 }, tags: ['cozy', 'social'] },
      { id: 'plot:fishing_pier', rect: { x: 128, y: 248, w: 48, h: 40 }, lookAt: { x: 110, y: 330 }, tags: ['sea', 'calm'] },
    ],
    sandbox: [
      { id: 'sandbox:free', rect: { x: 176, y: 208, w: 280, h: 176 }, lookAt: { x: 320, y: 260 }, tags: ['stroll', 'curious'] },
    ],
  };

  // En-route scenic pause points for long paths (>14 BFS steps)
  const SCENE_SCENIC_STOPS = {
    town: [
      { tile: [14, 19], lookAt: { x: 224, y: 252 }, icon: '📰' },
      { tile: [25, 20], lookAt: { x: 400, y: 244 }, icon: '✨' },
      { tile: [10, 25], lookAt: { x: 160, y: 374 }, icon: '🔥' },
      { tile: [35, 20], lookAt: { x: 560, y: 276 }, icon: '🎁' },
    ],
    west_peninsula: [
      { tile: [19, 14], lookAt: { x: 310, y: 185 }, icon: '☕' },
      { tile: [11, 11], lookAt: { x: 140, y: 120 }, icon: '✨' },
    ],
    sandbox: [
      { tile: [14, 16], lookAt: { x: 240, y: 220 }, icon: '🌿' },
      { tile: [30, 16], lookAt: { x: 480, y: 160 }, icon: '✨' },
    ],
    home: [
      { tile: [24, 10], lookAt: { x: 384, y: 56 }, icon: '✨' },
      { tile: [16, 20], lookAt: { x: 288, y: 380 }, icon: '☕' },
    ],
  };

  // Outdoor eaves/doorway rain-shelter targets (actors dash here at 1.25x speed when rain/snow begins!)
  const OUTDOOR_SHELTER_SPOTS = {
    town: [
      { tile: [30, 11], lookAt: { x: 488, y: 140 }, zoneId: 'town:cafe' },
      { tile: [24, 11], lookAt: { x: 392, y: 140 }, zoneId: 'town:bookstore' },
      { tile: [38, 12], lookAt: { x: 616, y: 140 }, zoneId: 'town:vinyl_kiosk' },
    ],
    west_peninsula: [
      { tile: [11, 11], lookAt: { x: 140, y: 120 }, zoneId: 'west:lighthouse' },
    ],
    sandbox: [
      { tile: [4, 16], lookAt: { x: 48, y: 240 }, zoneId: 'sandbox:free' },
    ],
  };

  function facingTowardPoint(fromX, fromY, lookAt) {
    if (!lookAt || !Number.isFinite(lookAt.x) || !Number.isFinite(lookAt.y)) return 'down';
    const dx = lookAt.x - fromX;
    const dy = lookAt.y - fromY;
    if (Math.abs(dx) < 2 && Math.abs(dy) < 2) return 'down';
    if (Math.abs(dx) > Math.abs(dy)) return dx < 0 ? 'left' : 'right';
    return dy < 0 ? 'up' : 'down';
  }

  function listInterestZones(sceneId) {
    return INTEREST_ZONES[sceneId] || [];
  }

  function resolveInterestZone(sceneId, locKey) {
    const zones = INTEREST_ZONES[sceneId];
    if (!Array.isArray(zones) || !zones.length) return null;
    const key = String(locKey || '').trim();
    const exact = zones.find((z) => z.id === key);
    if (exact) return exact;
    return zones[0];
  }

  function collectWalkableZoneTiles(sceneId, zone, state, customObjects) {
    if (!zone || !zone.rect) return [];
    const def = SCENES[sceneId] || SCENES.home;
    const { x, y, w, h } = zone.rect;
    const minTx = Math.max(0, Math.floor(x / TILE));
    const maxTx = Math.min(def.cols - 1, Math.floor((x + w) / TILE));
    const minTy = Math.max(0, Math.floor(y / TILE));
    const maxTy = Math.min(def.rows - 1, Math.floor((y + h) / TILE));
    const tiles = [];
    for (let ty = minTy; ty <= maxTy; ty += 1) {
      for (let tx = minTx; tx <= maxTx; tx += 1) {
        const c = tileCenterPx([tx, ty]);
        if (c.x < x || c.x > x + w || c.y < y || c.y > y + h) continue;
        if (isWalkablePx(sceneId, c.x, c.y, state, customObjects)) {
          tiles.push([tx, ty]);
        }
      }
    }
    return tiles;
  }

  function sampleInterestZoneTile(sceneId, zoneOrKey, occupiedPx = [], state = null, customObjects = null, rand = Math.random) {
    const zone = typeof zoneOrKey === 'string'
      ? resolveInterestZone(sceneId, zoneOrKey)
      : zoneOrKey;
    if (!zone) return null;
    const allTiles = collectWalkableZoneTiles(sceneId, zone, state, customObjects);
    if (!allTiles.length) return null;
    const occ = Array.isArray(occupiedPx) ? occupiedPx : [];
    const free = allTiles.filter((t) => {
      const c = tileCenterPx(t);
      return occ.every((o) => !o || Math.hypot(c.x - o.x, c.y - o.y) >= 18);
    });
    const pool = free.length ? free : allTiles;
    const pick = pool[Math.floor(Math.max(0, Math.min(0.999999, rand())) * pool.length)];
    const center = tileCenterPx(pick);
    return {
      zoneId: zone.id,
      tile: pick,
      x: center.x,
      y: center.y,
      facing: facingTowardPoint(center.x, center.y, zone.lookAt),
      tags: zone.tags || [],
    };
  }

  function sampleMicroStepInZone(sceneId, zoneOrKey, curX, curY, occupiedPx = [], state = null, customObjects = null, rand = Math.random) {
    const zone = typeof zoneOrKey === 'string'
      ? resolveInterestZone(sceneId, zoneOrKey)
      : zoneOrKey;
    if (!zone) return null;
    const allTiles = collectWalkableZoneTiles(sceneId, zone, state, customObjects);
    if (allTiles.length < 2) return null;
    const occ = Array.isArray(occupiedPx) ? occupiedPx : [];
    // Stay within 1–2.5 tiles (12..44px) of current position for natural gentle pacing!
    const nearby = allTiles.filter((t) => {
      const c = tileCenterPx(t);
      const d = Math.hypot(c.x - curX, c.y - curY);
      if (d < 12 || d > 44) return false;
      return occ.every((o) => !o || Math.hypot(c.x - o.x, c.y - o.y) >= 16);
    });
    if (!nearby.length) return null;
    const pick = nearby[Math.floor(Math.max(0, Math.min(0.999999, rand())) * nearby.length)];
    const center = tileCenterPx(pick);
    return {
      zoneId: zone.id,
      tile: pick,
      x: center.x,
      y: center.y,
      facing: facingTowardPoint(center.x, center.y, zone.lookAt),
      tags: zone.tags || [],
    };
  }

  const api = {
    TILE,
    MINI_W,
    MINI_H,
    SKIN_SLOT_CATALOG,
    PALETTE_PRESET_HEX,
    SV_TREES,
    PLOT_METADATA,
    EXPANSION_RESERVE_LOTS,
    SANDBOX_BLUEPRINTS,
    SANDBOX_BOUNDS,
    DIR_OFFSET,
    HOME_FLOOR_MASK,
    SCENES,
    SCENE_LAYER_CONFIGS,
    INTEREST_ZONES,
    SCENE_SCENIC_STOPS,
    OUTDOOR_SHELTER_SPOTS,
    TOWN_DECOR_TREES,
    SANDBOX_DECOR_TREES,
    PENINSULA_DECOR_TREES,
    WALK_GRIDS,
    SURFACE_MAPS,
    townCliffBottomY,
    townWestRiverMaxX,
    townSouthShoreY,
    townEastHillMinX,
    isTownWestBridge,
    isTownCreek,
    isTownParkBridge,
    isTownBridge,
    isTownPierDeck,
    isTownWater,
    isTownBeach,
    isTownSquare,
    isTownRoad,
    sandboxCliffBottomY,
    sandboxEastHillMinX,
    sandboxSouthRimY,
    isSandboxWestBorder,
    isPeninsulaBridge,
    isPeninsulaPierDeck,
    isPeninsulaWater,
    isPeninsulaRoad,
    drawTownTree,
    resolveDynamicPlotLayout,
    getSurfaceAtTile,
    getSurfaceAtPx,
    getSpeedMultiplierAtPx,
    getWalkGrid,
    isWalkablePx,
    getSandboxTileType,
    findNearestWalkable,
    findGridPath,
    smoothGridPath,
    tileCenterPx,
    resolveSpotForLocation,
    facingTowardPoint,
    listInterestZones,
    resolveInterestZone,
    sampleInterestZoneTile,
    sampleMicroStepInZone,
    hitTestObject,
    px,
    blit,
    blitRect,
    localTimeForTimezone,
  };

  if (globalScope && typeof globalScope === 'object') {
    globalScope.WhaleTownRendererScenes = Object.freeze(api);
  }
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
