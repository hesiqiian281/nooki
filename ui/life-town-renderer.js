(function initWhaleLifeTownRenderer(globalScope) {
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
      doorTile: [23, 26],
      defaultPlayerTile: [23, 26],
      defaultNpcTile: [23, 16],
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
          standTile: [10, 9],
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
          standTile: [12, 20],
          facing: 'left',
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
        'home:sofa': [12, 20],
        'home:bed': [10, 9],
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
          standTile: [15, 9],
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
        'teashop:bar_inside': [5, 5],
        'teashop:booths': [15, 9],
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

  function buildStaticWalkGrid(sceneId) {
    const def = SCENES[sceneId] || SCENES.home;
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
      } else if (sceneId === 'teashop' || sceneId === 'library') {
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

  // 4-period local timezone atmosphere (dawn / day / dusk / night)
  // <WATER_RUNTIME_META_START>
  const WATER_RUNTIME_META = {
    town: {"crescent":{"x0":172,"step":2,"swashW":8.0,"crestY":[478.0,478.4,479.3,480.5,481.4,482.2,482.7,483.4,484.3,485.1,485.6,486.3,487.3,488.2,488.9,489.4,490.0,490.4,490.8,491.0,491.3,491.7,492.3,492.8,493.3,493.8,494.3,494.6,494.8,494.9,495.1,495.5,495.9,496.2,496.4,496.4,496.4,496.5,496.7,496.8,496.6,496.0,495.5,495.3,495.1,494.9,494.8,494.5,494.1,493.7,493.4,493.2,492.8,492.5,492.1,491.5,491.1,490.8,490.6,490.4,490.3,489.7,488.8,488.0,487.6,487.2,486.8,486.5,486.2,485.8,485.3,485.0,484.9,484.8,484.6,484.4,484.4,484.5,484.5,484.4,484.4,484.4,484.2,483.8,483.5,483.8,484.6,485.5,486.3,487.0,487.7,488.1,488.3,487.9,487.0,486.1,485.4,485.0,484.9,485.0,485.2,485.4,485.2,485.0,484.6,484.3,484.0,484.5,485.8,486.2,484.8,483.1,482.5,482.5,482.7,482.6,482.4,482.2,482.0,481.7,481.2,480.6,480.3,480.0,479.5,478.9,478.6,478.5,478.6,478.5,478.4,478.0,477.3,476.7,476.5],"seaRgb":[34,153,193]},"rockCoast":[[662.0,476.0,0.0,1.0],[597.0,477.0,0.0,-1.0],[608.0,477.0,-0.71,-0.7],[618.0,477.0,-1.0,0.03],[637.0,477.0,0.02,-1.0],[641.0,477.0,0.02,-1.0],[645.0,477.0,0.0,1.0],[654.0,477.0,0.03,-1.0],[696.0,477.0,0.33,0.94],[709.0,477.0,0.33,0.94],[729.0,477.0,0.02,-1.0],[585.0,478.0,0.0,-1.0],[623.0,478.0,0.02,-1.0],[630.0,478.0,0.04,-1.0],[649.0,478.0,0.0,1.0],[674.0,478.0,0.0,-1.0],[692.0,478.0,-0.7,0.71],[702.0,478.0,0.0,-1.0],[589.0,479.0,-0.2,0.98],[593.0,479.0,0.0,1.0],[600.0,479.0,0.0,-1.0],[604.0,479.0,0.0,-1.0],[612.0,479.0,-0.47,0.88],[658.0,479.0,-0.2,0.98],[665.0,479.0,-0.2,0.98],[669.0,479.0,0.0,1.0],[717.0,479.0,0.02,-1.0],[724.0,479.0,0.03,-1.0],[705.0,480.0,0.0,-1.0],[711.0,480.0,-1.0,0.0],[695.0,481.0,0.76,-0.65],[729.0,481.0,1.0,-0.04],[674.0,482.0,-0.99,0.1],[719.0,482.0,0.25,-0.97],[692.0,483.0,0.0,-1.0],[707.0,483.0,-0.02,1.0],[723.0,483.0,0.47,-0.88],[677.0,485.0,-0.47,0.88],[703.0,485.0,-0.03,1.0],[728.0,485.0,-0.88,-0.47],[681.0,486.0,0.01,-1.0],[685.0,486.0,0.0,-1.0],[689.0,486.0,0.05,-1.0],[725.0,487.0,-1.0,-0.02],[701.0,488.0,-0.77,-0.64],[730.0,488.0,-0.77,0.64],[735.0,489.0,-1.0,0.02],[745.0,489.0,-0.72,-0.69],[695.0,491.0,-0.33,-0.94],[727.0,491.0,0.71,-0.71],[738.0,491.0,-0.47,0.88],[731.0,492.0,0.0,-1.0],[742.0,492.0,0.28,0.96],[747.0,492.0,-0.71,0.71],[751.0,493.0,0.0,-1.0],[585.0,494.0,0.0,1.0],[589.0,494.0,0.2,-0.98],[593.0,495.0,0.1,-0.99],[696.0,495.0,1.0,-0.02],[755.0,495.0,-0.35,0.94],[730.0,496.0,-1.0,-0.01],[759.0,496.0,-0.38,0.92],[597.0,497.0,0.02,1.0],[601.0,497.0,0.2,-0.98],[763.0,497.0,0.0,-1.0],[605.0,499.0,0.03,1.0],[697.0,499.0,-0.33,0.94],[728.0,499.0,0.04,-1.0],[102.0,500.0,-1.0,0.0],[609.0,500.0,0.43,-0.9],[701.0,500.0,-0.04,-1.0],[705.0,501.0,-0.01,-1.0],[723.0,501.0,0.33,0.94],[612.0,502.0,0.03,1.0],[709.0,502.0,0.0,-1.0],[718.0,502.0,-1.0,0.05],[99.0,503.0,-1.0,0.03],[713.0,503.0,0.0,-1.0],[615.0,504.0,0.05,1.0],[104.0,505.0,1.0,0.05],[619.0,505.0,0.47,-0.88],[96.0,506.0,-0.72,-0.7],[108.0,506.0,-0.03,-1.0],[90.0,507.0,-0.71,-0.71],[621.0,508.0,-1.0,-0.02],[739.0,508.0,-0.35,-0.94],[743.0,508.0,0.02,1.0],[104.0,509.0,-0.24,-0.97],[108.0,510.0,0.0,1.0],[735.0,510.0,-0.05,1.0],[746.0,510.0,0.04,1.0],[89.0,511.0,-1.0,0.02],[100.0,511.0,-0.2,-0.98],[622.0,512.0,0.98,0.2],[732.0,512.0,-0.43,-0.9],[749.0,512.0,-1.0,-0.05],[80.0,513.0,0.58,0.82],[96.0,513.0,-0.05,1.0],[85.0,514.0,0.03,-1.0],[752.0,514.0,0.88,-0.47],[620.0,515.0,-1.0,0.0],[729.0,515.0,-0.88,-0.47],[93.0,516.0,-0.94,-0.33],[82.0,517.0,0.0,-1.0],[618.0,518.0,-1.0,0.03],[727.0,518.0,-0.88,-0.47],[753.0,518.0,-1.0,-0.02],[62.0,519.0,0.0,-1.0],[90.0,519.0,-0.47,-0.88],[67.0,520.0,0.51,0.86],[71.0,520.0,-0.45,0.89],[79.0,520.0,0.04,-1.0],[94.0,520.0,-1.0,0.0],[57.0,521.0,0.89,0.45],[75.0,521.0,0.0,-1.0],[755.0,521.0,-1.0,-0.05],[64.0,522.0,-0.2,0.98],[87.0,522.0,-0.71,-0.71],[616.0,522.0,0.76,0.65],[725.0,522.0,1.0,-0.05],[2.0,523.0,1.0,0.05],[59.0,525.0,0.88,-0.47],[614.0,525.0,-1.0,0.05],[754.0,525.0,0.05,-1.0],[4.0,526.0,-0.88,0.47],[8.0,526.0,0.0,-1.0],[15.0,526.0,0.0,-1.0],[24.0,526.0,0.0,-1.0],[85.0,526.0,-0.76,-0.65],[726.0,526.0,-0.43,0.9],[585.0,527.0,-0.05,-1.0],[730.0,527.0,-0.28,0.96],[744.0,527.0,0.02,-1.0],[750.0,527.0,0.04,-1.0],[18.0,528.0,-0.01,-1.0],[590.0,528.0,0.0,1.0],[606.0,528.0,0.02,-1.0],[610.0,528.0,0.25,0.97],[734.0,528.0,-0.38,0.92],[61.0,529.0,0.98,-0.2],[594.0,529.0,0.0,1.0],[598.0,529.0,0.0,-1.0],[602.0,529.0,0.0,-1.0],[738.0,529.0,-0.03,-1.0],[24.0,530.0,1.0,-0.03],[84.0,530.0,1.0,0.0],[587.0,530.0,0.0,1.0],[60.0,533.0,0.92,0.38],[86.0,533.0,0.0,1.0],[109.0,533.0,1.0,0.0],[24.0,534.0,-0.71,0.71],[94.0,534.0,-0.71,-0.7],[53.0,535.0,-0.71,-0.7],[57.0,535.0,0.64,0.77],[89.0,535.0,-0.1,0.99],[102.0,535.0,0.02,-1.0],[97.0,536.0,-0.24,0.97],[107.0,536.0,1.0,-0.02],[27.0,537.0,-0.2,0.98],[64.0,537.0,-0.43,-0.9],[68.0,537.0,0.43,-0.9],[31.0,538.0,-0.03,-1.0],[48.0,538.0,0.02,-1.0],[59.0,538.0,0.71,-0.71],[35.0,539.0,-0.14,0.99],[39.0,539.0,0.0,-1.0],[43.0,539.0,0.01,-1.0],[109.0,539.0,-0.03,-1.0],[51.0,540.0,1.0,0.0],[68.0,541.0,1.0,0.0],[72.0,541.0,0.47,-0.88],[47.0,542.0,-0.92,-0.38],[65.0,544.0,-0.71,-0.71],[74.0,544.0,0.99,0.1],[47.0,546.0,-0.47,0.88],[70.0,546.0,0.58,0.82],[51.0,548.0,-0.1,0.99],[55.0,548.0,0.25,0.97],[61.0,548.0,-1.0,0.05],[65.0,548.0,0.05,-1.0]],"ribbons":[[201.5,520.0,24.0,1.8,0.04,4.5,1.5,0.96],[246.5,523.0,28.0,2.0,0.34,5.0,-1.2,1.0],[303.0,515.0,26.0,1.8,0.66,4.5,1.5,0.96],[363.0,510.0,25.0,1.8,0.19,4.8,-1.5,0.94],[418.0,507.0,23.0,1.5,0.52,4.2,1.2,0.92],[224.0,540.0,22.0,1.5,0.78,4.0,1.0,0.84],[281.0,536.0,24.0,1.6,0.12,4.2,1.2,0.86],[338.0,539.0,25.0,1.5,0.46,4.2,-1.2,0.84],[399.0,534.0,22.0,1.4,0.88,4.0,1.0,0.82],[256.5,557.0,23.0,1.3,0.58,3.8,1.2,0.78],[321.5,561.0,24.0,1.3,0.25,3.8,-1.0,0.78],[386.5,556.0,22.0,1.2,0.92,3.8,1.0,0.76],[662.5,532.5,20.9,1.5,0.475,4.0,-0.9,0.92],[124.0,551.0,21.5,1.5,0.774,4.0,0.2,0.8],[679.0,504.5,24.4,1.5,0.426,4.0,-1.4,0.81],[594.0,545.0,23.5,1.5,0.021,4.0,1.0,0.85],[18.0,554.5,22.1,1.5,0.024,4.0,1.2,0.92],[721.0,547.5,22.7,1.5,0.461,4.0,-0.7,0.92],[639.5,491.0,25.4,1.5,0.939,4.0,1.1,0.87],[675.5,560.5,22.6,1.5,0.352,4.0,0.2,0.86],[149.0,513.0,20.6,1.5,0.597,4.0,1.4,0.92],[70.0,564.0,24.9,1.5,0.499,4.0,1.1,0.91]],"wavelets":[[136.5,565.5,8.5,0.816,-2.06,0.8,1],[187.5,499.5,6.4,0.711,-1.73,0.87,0],[677.5,523.5,8.5,0.213,2.34,0.9,0],[668.5,504.0,8.1,0.202,2.19,0.89,0],[418.5,497.5,6.1,0.947,2.13,0.95,1],[236.0,550.5,5.9,0.363,1.88,0.89,0],[754.0,552.5,7.4,0.181,-2.01,0.95,0],[147.0,524.0,6.9,0.739,2.08,0.89,0],[201.0,545.5,7.6,0.941,-1.78,0.95,0],[304.5,566.0,6.6,0.902,2.14,0.92,1],[107.5,545.5,7.1,0.65,-1.73,0.99,1],[446.0,522.0,8.6,0.642,2.56,0.9,0],[24.5,553.0,5.8,0.936,2.1,0.99,0],[89.5,559.0,7.9,0.876,-1.83,0.92,1],[417.0,550.0,8.7,0.411,2.58,1.0,0],[184.5,557.0,5.8,0.38,-2.4,0.94,0],[597.5,562.5,8.0,0.794,1.91,0.79,1],[411.5,512.0,8.2,0.866,-2.35,0.93,0],[10.0,546.0,8.5,0.168,2.14,0.86,0],[322.0,516.5,8.1,0.941,1.75,0.81,0],[426.5,567.0,8.5,0.647,1.99,0.98,0],[200.5,531.5,6.8,0.743,2.44,0.94,1],[659.0,569.0,7.6,0.319,2.39,0.91,0],[576.0,568.5,8.3,0.769,2.76,0.81,0],[286.5,541.0,6.2,0.564,-1.91,0.82,1],[367.5,563.0,6.3,0.496,2.2,0.97,1],[222.5,508.0,8.7,0.275,-1.7,0.82,0],[751.5,568.5,7.7,0.424,-1.98,0.84,0],[337.5,508.0,5.8,0.539,-1.98,1.0,0],[693.5,530.5,7.5,0.858,1.81,0.81,1],[437.0,510.5,5.8,0.351,1.82,0.9,0],[629.0,511.0,6.0,0.846,2.75,0.79,1],[57.0,558.0,7.5,0.417,2.21,0.86,0],[235.0,530.5,6.1,0.063,2.68,0.94,1],[715.0,531.5,7.5,0.492,2.12,0.83,1],[145.0,492.0,8.6,0.877,2.05,0.99,1],[380.0,557.0,8.0,0.696,2.22,0.91,0],[354.5,529.5,7.6,0.511,-2.48,0.95,1],[407.0,530.5,7.4,0.032,2.78,0.92,0],[171.5,552.5,6.3,0.855,2.74,0.96,0],[535.0,567.0,8.9,0.008,-2.64,0.84,0],[186.5,518.5,8.6,0.022,2.23,0.81,1],[133.5,514.0,6.2,0.407,2.6,0.95,1],[700.0,514.0,8.9,0.225,1.69,0.84,0],[644.0,491.0,6.9,0.96,-1.93,0.84,0],[390.0,520.0,7.6,0.419,-2.78,0.89,0],[640.0,503.0,5.8,0.334,2.26,0.82,0],[153.5,567.0,7.4,0.381,2.49,0.81,1],[550.0,565.5,7.5,0.315,1.92,0.97,1],[440.5,537.5,8.4,0.873,1.86,0.94,0],[340.0,534.5,8.6,0.167,-1.82,0.95,0],[141.0,555.0,8.4,0.549,1.74,0.89,1],[353.0,567.0,6.3,0.545,2.5,0.86,0],[252.0,566.0,5.4,0.071,2.31,0.86,0],[385.0,501.5,8.8,0.082,-2.04,0.95,0],[638.5,550.0,7.7,0.475,-2.5,0.79,0],[18.0,532.5,6.7,0.726,1.93,0.98,1],[324.0,553.5,5.6,0.958,-2.45,0.89,0],[684.0,551.0,5.4,0.976,-2.17,0.97,0],[183.5,570.5,5.5,0.629,2.06,0.91,1],[325.5,567.0,8.0,0.085,2.24,0.88,0],[675.0,535.5,8.7,0.166,-2.78,0.95,0],[619.0,539.0,9.0,0.282,2.1,0.89,0],[302.0,535.0,8.3,0.46,2.55,0.81,0],[325.5,530.5,8.5,0.85,-2.35,0.87,1],[375.5,535.5,8.3,0.103,2.02,0.8,0],[163.5,492.0,5.6,0.765,2.76,0.89,0],[679.0,563.0,7.4,0.747,1.75,1.0,1],[712.5,570.0,8.5,0.344,2.37,0.86,0],[650.0,524.0,7.5,0.718,2.71,0.85,0],[703.5,559.5,7.0,0.908,-1.6,0.85,0],[257.5,513.5,7.3,0.239,-2.43,0.96,0],[154.5,500.0,7.4,0.865,2.21,0.95,0],[213.5,563.0,7.6,0.364,1.66,0.94,1],[237.5,516.5,7.1,0.502,2.66,0.94,0],[460.5,560.0,8.6,0.333,2.67,0.9,1],[616.5,492.0,6.9,0.798,1.82,0.84,1],[344.0,520.5,8.7,0.806,-1.71,0.89,0],[620.0,528.5,7.8,0.47,1.94,0.96,0],[616.0,551.5,5.6,0.398,-1.79,0.97,1],[756.5,537.5,7.9,0.243,2.79,0.89,0],[68.5,526.5,8.4,0.373,-2.17,0.93,1],[170.0,513.0,6.3,0.687,-1.74,0.87,1],[735.5,501.5,6.2,0.847,-2.25,0.89,1],[481.0,556.5,8.3,0.604,1.77,0.85,0],[711.0,547.5,7.5,0.901,-2.24,0.8,1],[752.5,500.0,8.8,0.411,-2.19,0.99,1],[268.0,520.5,8.6,0.639,2.65,0.95,1],[405.5,541.5,6.9,0.004,2.43,0.87,1],[519.5,566.0,5.4,0.767,-2.31,0.79,0]],"stars":[[304.0,533.0,0.08,2],[408.0,555.0,0.42,2],[214.0,544.0,0.72,2],[262.0,524.0,0.26,1],[358.0,526.0,0.58,1],[62.5,560.0,0.628,0],[154.5,539.5,0.052,0],[91.0,566.5,0.472,2],[442.5,522.5,0.922,0],[611.0,535.0,0.656,2],[128.0,479.5,0.55,0],[362.5,570.5,0.192,1],[425.0,501.0,0.328,0],[667.0,526.0,0.623,0],[666.5,551.5,0.553,1],[434.0,551.0,0.321,1],[416.5,525.5,0.132,2],[95.0,545.5,0.733,0],[279.5,566.0,0.163,2],[641.0,540.0,0.035,1],[644.0,506.5,0.069,2],[375.0,503.0,0.148,1],[688.5,567.0,0.647,0],[610.0,491.5,0.394,1],[180.0,499.5,0.035,1],[731.5,556.5,0.099,0],[761.0,527.0,0.859,0],[754.5,566.5,0.292,1]],"wfRows":[[44,55,89],[45,55,89],[46,55,89],[47,55,89],[48,55,89],[49,54,89],[50,54,89],[51,54,89],[52,54,89],[53,54,91],[54,54,91],[55,54,89],[56,54,89],[57,54,89],[58,54,89],[59,54,89],[60,54,89],[61,54,91],[62,54,91],[63,54,89],[64,55,89],[65,54,89],[66,54,89],[67,54,89],[68,53,91],[69,54,89],[70,54,89],[71,54,91],[72,54,89],[73,54,89],[74,54,89],[75,54,91],[76,54,91],[77,54,91],[78,54,91],[79,53,91],[80,53,91],[81,53,89],[82,53,89],[83,53,89],[84,54,89],[85,54,89],[86,53,91],[87,53,91],[88,53,91],[89,54,91],[90,54,91],[91,54,91],[92,54,91],[93,54,91],[94,53,91],[95,53,91],[96,53,91],[97,53,91],[98,53,91],[99,53,91],[100,53,91],[101,53,91]],"creekStreams":[[61.0,179.0,9.3,0.677,0.98],[75.0,187.0,7.0,0.763,0.8],[95.0,284.0,8.7,0.807,0.94],[122.0,302.0,7.2,0.925,0.93],[62.0,124.0,9.6,0.401,0.79],[65.0,137.0,7.1,0.567,0.8],[99.0,332.0,10.0,0.451,0.83],[112.0,318.0,8.1,0.729,0.93],[107.0,281.0,9.6,0.109,0.82],[84.0,145.0,6.0,0.621,0.9],[71.0,167.0,10.0,0.742,0.81],[82.0,294.0,10.0,0.796,0.97],[45.0,198.0,10.0,0.025,0.94],[89.0,318.0,9.6,0.864,0.96],[70.0,199.0,8.6,0.984,0.79],[48.0,423.0,8.6,0.406,0.96],[73.0,279.0,7.4,0.54,0.81],[80.0,307.0,9.8,0.953,0.87],[69.0,296.0,6.8,0.607,0.94],[100.0,311.0,10.2,0.198,0.91],[108.0,338.0,9.1,0.47,0.79],[72.0,109.0,7.3,0.299,0.91],[95.0,299.0,7.9,0.244,0.87],[79.0,119.0,10.4,0.658,0.84],[52.0,170.0,10.3,0.824,0.8],[126.0,313.0,7.9,0.108,0.94],[100.0,322.0,8.0,0.157,0.85],[91.0,356.0,6.9,1.0,0.81],[79.0,159.0,8.3,0.54,0.94],[107.0,294.0,8.3,0.75,0.82],[52.0,189.0,8.2,0.515,0.89],[47.0,179.0,9.2,0.488,0.98],[84.0,198.0,10.3,0.969,0.84],[55.0,411.0,10.5,0.18,0.95]],"creekFlecks":[[118.0,299.0,0.391,0.95],[130.0,317.0,0.685,0.86],[72.0,273.0,0.828,0.84],[81.0,213.0,0.518,0.88],[96.0,270.0,0.132,0.97],[7.0,178.0,0.701,0.8],[43.0,162.0,0.164,0.87],[67.0,290.0,0.396,0.77],[7.0,139.0,0.83,1.0],[66.0,439.0,0.295,0.86],[86.0,138.0,0.022,0.9],[85.0,197.0,0.707,0.89],[41.0,398.0,0.588,0.94],[50.0,149.0,0.488,0.91],[17.0,113.0,0.643,0.8],[119.0,342.0,0.658,0.99],[23.0,203.0,0.962,0.94],[147.0,440.0,0.009,0.92],[70.0,316.0,0.388,0.91],[109.0,438.0,0.851,0.79],[130.0,332.0,0.011,0.96],[109.0,288.0,0.517,0.76]],"fountainBasinSpans":[[48,42,43],[48,76,77],[48,81,83],[48,88,89],[49,31,32],[49,37,38],[49,80,85],[49,88,89],[50,30,31],[50,35,39],[50,43,44],[50,79,89],[51,30,39],[51,79,89],[52,30,40],[52,79,91],[53,28,41],[53,76,77],[53,80,92],[54,26,44],[54,76,77],[54,80,94],[55,25,44],[55,76,77],[55,80,95],[56,24,43],[56,80,97],[57,23,42],[57,80,98],[58,22,29],[58,31,41],[58,80,99],[59,21,29],[59,31,42],[59,79,100],[60,20,42],[60,79,89],[60,91,101],[61,19,42],[61,79,102],[62,19,42],[62,79,102],[63,18,42],[63,79,103],[64,18,42],[64,79,103],[65,18,42],[65,79,103],[66,18,29],[66,31,43],[66,78,91],[66,93,103],[67,18,44],[67,78,103],[68,18,44],[68,78,91],[68,93,103],[69,19,44],[69,77,102],[70,19,44],[70,76,101],[71,19,52],[71,75,95],[71,97,101],[72,20,51],[72,69,70],[72,72,100],[73,21,54],[73,66,99],[74,22,56],[74,64,98],[75,23,39],[75,41,98],[76,24,40],[76,44,97],[77,25,40],[77,45,95],[78,27,40],[78,42,59],[78,62,94],[79,28,41],[79,44,59],[79,62,92],[80,30,58],[80,61,91],[81,32,89],[82,34,59],[82,61,63],[82,65,87],[83,36,85],[84,38,59],[84,61,82],[85,40,59],[85,61,80],[86,42,78],[87,48,71]]},
    west_peninsula: {"cove":{"x0":224,"step":2,"swashW":7.0,"crestY":[324.0,324.0,324.4,324.7,324.9,324.9,324.7,323.7,322.5,322.0,322.1,322.3,322.5,322.7,322.9,323.1,323.7,324.5,324.9,325.1,325.3,325.4,325.5,326.0,326.6,326.9,327.0,327.3,327.9,328.5,328.9,329.4,330.0,330.4,330.8,331.2,331.6,332.2,332.7,333.0,333.3,333.8,334.4,334.9,335.3,335.7,336.1,336.9,337.7,338.3,339.2,339.9,340.7,341.6,342.7,343.8,344.5,345.3,346.5,347.5,348.2,348.7,349.0,349.4,350.4,351.7,353.7,355.5,356.5,356.8,357.1,357.7,358.3,358.7,358.8,358.6,358.5,358.6,358.7,358.5,358.4,358.4,358.4,358.5,359.0,360.0,360.2,359.2,358.4,357.8,357.2,357.0,357.3,357.8,357.5,356.5,356.1,356.2,355.8,353.8,351.0,349.5,349.1,348.9,348.5,348.1,347.6,347.2,347.0],"seaRgb":[34,148,192]},"rockCoast":[[488.0,29.0,-0.1,-0.99],[485.0,31.0,-0.05,1.0],[491.0,31.0,-0.71,0.7],[481.0,33.0,-0.03,1.0],[495.0,33.0,0.05,1.0],[479.0,36.0,1.0,-0.03],[497.0,36.0,0.94,-0.33],[477.0,39.0,-0.97,-0.24],[499.0,39.0,0.9,-0.43],[475.0,43.0,-0.38,-0.92],[500.0,43.0,0.02,1.0],[503.0,45.0,0.94,-0.35],[472.0,46.0,-0.9,-0.43],[505.0,49.0,-1.0,-0.03],[471.0,50.0,1.0,-0.01],[505.0,53.0,0.71,0.71],[472.0,54.0,-0.88,0.47],[478.0,54.0,0.72,-0.7],[498.0,55.0,0.45,0.89],[502.0,55.0,0.0,-1.0],[481.0,56.0,-0.25,0.97],[495.0,57.0,-0.71,-0.7],[485.0,58.0,-0.65,0.76],[489.0,59.0,-0.33,0.94],[426.0,60.0,0.0,-1.0],[430.0,61.0,0.03,1.0],[412.0,62.0,0.0,-1.0],[408.0,63.0,-0.47,-0.88],[419.0,63.0,-0.47,-0.88],[423.0,63.0,0.72,0.7],[434.0,63.0,-0.72,0.7],[403.0,64.0,-0.2,-0.98],[438.0,64.0,0.14,-0.99],[442.0,65.0,0.35,-0.94],[400.0,66.0,-0.33,-0.94],[446.0,67.0,0.71,-0.71],[266.0,68.0,-0.1,-0.99],[144.0,69.0,-0.1,-0.99],[261.0,69.0,-0.2,-0.98],[270.0,69.0,0.1,-0.99],[348.0,69.0,-0.1,-0.99],[395.0,69.0,-0.03,1.0],[344.0,70.0,-0.2,-0.98],[352.0,70.0,0.02,1.0],[358.0,70.0,-0.2,-0.98],[364.0,70.0,-0.2,-0.98],[449.0,70.0,0.98,-0.2],[139.0,71.0,-0.03,1.0],[148.0,71.0,-0.71,0.7],[235.0,71.0,-0.2,-0.98],[257.0,71.0,-0.47,-0.88],[274.0,71.0,0.71,-0.71],[368.0,71.0,0.05,1.0],[384.0,71.0,-0.2,-0.98],[388.0,71.0,-0.25,-0.97],[392.0,71.0,-0.43,-0.9],[239.0,72.0,0.04,1.0],[253.0,72.0,-0.35,-0.94],[313.0,72.0,-0.2,-0.98],[318.0,72.0,0.1,-0.99],[338.0,72.0,-0.2,-0.98],[100.0,73.0,-0.1,-0.99],[104.0,73.0,0.2,-0.98],[108.0,73.0,-0.47,-0.88],[112.0,73.0,0.43,-0.9],[117.0,73.0,-0.1,-0.99],[121.0,73.0,-0.03,1.0],[125.0,73.0,0.02,1.0],[135.0,73.0,-0.47,-0.88],[230.0,73.0,-0.35,-0.94],[278.0,73.0,0.04,1.0],[286.0,73.0,-0.2,-0.98],[298.0,73.0,-0.1,-0.99],[302.0,73.0,0.0,-1.0],[306.0,73.0,0.2,-0.98],[322.0,73.0,0.2,-0.98],[371.0,73.0,0.35,-0.94],[375.0,73.0,0.47,-0.88],[380.0,73.0,-0.33,-0.94],[452.0,73.0,-0.02,1.0],[129.0,74.0,0.01,1.0],[151.0,74.0,-0.71,0.71],[242.0,74.0,0.9,-0.43],[250.0,74.0,-0.05,1.0],[282.0,74.0,0.28,-0.96],[290.0,74.0,0.0,-1.0],[310.0,74.0,-0.71,-0.71],[328.0,74.0,-0.2,-0.98],[332.0,74.0,0.01,1.0],[95.0,75.0,-0.47,-0.88],[294.0,75.0,-0.12,-0.99],[456.0,75.0,-1.0,-0.05],[461.0,75.0,-0.38,-0.92],[465.0,75.0,0.2,-0.98],[91.0,76.0,-0.03,1.0],[132.0,76.0,-0.72,0.7],[226.0,76.0,-0.43,-0.9],[245.0,76.0,0.0,1.0],[154.0,77.0,-1.0,-0.05],[158.0,77.0,-0.2,-0.98],[468.0,77.0,0.35,-0.94],[88.0,78.0,-0.85,-0.52],[162.0,78.0,0.03,1.0],[224.0,79.0,1.0,-0.04],[471.0,79.0,-1.0,-0.03],[85.0,80.0,-0.85,-0.52],[166.0,80.0,0.85,-0.52],[170.0,81.0,0.02,1.0],[82.0,82.0,-0.47,-0.88],[222.0,82.0,-0.94,-0.33],[174.0,83.0,-0.71,0.71],[473.0,83.0,-0.71,0.7],[477.0,84.0,0.0,1.0],[79.0,85.0,-0.03,1.0],[219.0,85.0,-0.47,-0.88],[481.0,85.0,0.58,-0.82],[67.0,86.0,-0.35,-0.94],[71.0,86.0,0.0,1.0],[176.0,86.0,-0.7,0.71],[485.0,86.0,0.58,-0.82],[75.0,87.0,0.0,-1.0],[213.0,87.0,-0.47,-0.88],[63.0,88.0,-0.47,-0.88],[179.0,88.0,0.24,-0.97],[183.0,88.0,0.0,1.0],[195.0,88.0,-0.1,-0.99],[203.0,88.0,-0.1,-0.99],[488.0,88.0,0.9,-0.43],[187.0,89.0,0.0,-1.0],[191.0,89.0,0.0,-1.0],[199.0,89.0,0.03,1.0],[207.0,89.0,0.0,1.0],[211.0,90.0,0.0,1.0],[498.0,90.0,-0.2,-0.98],[60.0,91.0,-0.9,-0.43],[490.0,92.0,-0.71,0.7],[502.0,92.0,0.03,1.0],[494.0,93.0,-0.24,-0.97],[58.0,95.0,-0.92,-0.38],[504.0,95.0,-0.7,0.71],[54.0,97.0,-0.33,-0.94],[507.0,97.0,0.47,-0.88],[51.0,100.0,-0.43,-0.9],[509.0,101.0,0.94,-0.35],[48.0,103.0,1.0,-0.03],[510.0,105.0,-1.0,0.03],[46.0,107.0,-0.71,-0.71],[507.0,107.0,-0.72,-0.7],[512.0,109.0,0.71,-0.71],[45.0,111.0,1.0,0.0],[510.0,112.0,0.89,0.45],[43.0,114.0,1.0,-0.02],[514.0,114.0,0.99,-0.1],[44.0,118.0,-0.71,0.71],[513.0,118.0,-1.0,-0.03],[515.0,121.0,0.94,-0.33],[39.0,122.0,-0.1,-0.99],[44.0,122.0,-0.99,-0.14],[37.0,125.0,-0.52,-0.85],[516.0,125.0,-1.0,-0.05],[35.0,128.0,-0.99,-0.1],[39.0,128.0,0.0,-1.0],[517.0,129.0,0.99,0.14],[37.0,131.0,-1.0,0.04],[514.0,132.0,-1.0,0.05],[40.0,133.0,-0.05,-1.0],[510.0,134.0,0.58,0.82],[44.0,135.0,0.0,1.0],[40.0,137.0,-0.94,0.35],[508.0,138.0,0.05,-1.0],[504.0,139.0,-1.0,0.02],[22.0,140.0,-0.1,-0.99],[44.0,140.0,-0.7,-0.71],[40.0,141.0,1.0,-0.03],[48.0,141.0,1.0,0.05],[25.0,142.0,-0.72,0.7],[33.0,142.0,-0.35,-0.94],[20.0,143.0,-0.98,-0.2],[500.0,143.0,0.02,-1.0],[29.0,144.0,0.73,0.69],[42.0,144.0,0.65,0.76],[35.0,145.0,1.0,0.0],[48.0,145.0,1.0,0.0],[17.0,146.0,-0.99,0.1],[502.0,147.0,0.88,-0.47],[32.0,148.0,-1.0,0.0],[37.0,148.0,0.88,0.47],[45.0,148.0,-0.47,-0.88],[14.0,149.0,-0.47,-0.88],[19.0,149.0,-0.94,-0.33],[499.0,150.0,-1.0,0.05],[34.0,151.0,0.52,-0.85],[43.0,152.0,-1.0,0.0],[12.0,153.0,1.0,-0.03],[18.0,153.0,-1.0,-0.02],[494.0,153.0,0.02,1.0],[36.0,154.0,0.92,-0.38],[499.0,154.0,0.71,-0.71],[564.0,154.0,-0.03,1.0],[10.0,156.0,-0.96,-0.28],[45.0,156.0,-1.0,0.0],[567.0,156.0,-1.0,-0.01],[38.0,157.0,0.43,-0.9],[562.0,157.0,-0.82,-0.58],[491.0,158.0,-1.0,0.0],[495.0,158.0,0.0,-1.0],[8.0,159.0,-0.9,-0.43],[559.0,159.0,-0.47,-0.88],[569.0,159.0,-0.71,0.71],[13.0,160.0,1.0,0.0],[17.0,160.0,1.0,0.0],[44.0,160.0,1.0,0.0],[40.0,161.0,0.98,-0.2],[572.0,161.0,0.98,-0.2],[495.0,162.0,0.88,0.47],[9.0,163.0,0.71,-0.71],[46.0,163.0,-0.01,-1.0],[558.0,163.0,-0.88,0.47],[16.0,164.0,0.0,1.0],[570.0,164.0,-1.0,0.02],[12.0,165.0,-0.01,-1.0],[38.0,165.0,0.33,0.94],[497.0,165.0,0.0,1.0],[30.0,166.0,0.0,1.0],[44.0,166.0,0.0,-1.0],[18.0,167.0,-0.65,0.76],[34.0,167.0,0.1,0.99],[524.0,167.0,-0.1,-0.99],[559.0,167.0,-1.0,0.0],[573.0,167.0,-0.89,0.45],[26.0,168.0,-0.73,-0.69],[499.0,168.0,0.99,-0.1],[21.0,169.0,-0.04,-1.0],[42.0,169.0,1.0,-0.02],[521.0,169.0,-0.71,-0.71],[528.0,169.0,0.05,1.0],[570.0,169.0,-1.0,0.01],[532.0,170.0,0.0,-1.0],[561.0,170.0,-0.03,-1.0],[507.0,171.0,-0.2,-0.98],[511.0,171.0,-0.2,-0.98],[515.0,171.0,0.0,1.0],[536.0,171.0,0.0,1.0],[540.0,171.0,-0.2,-0.98],[499.0,172.0,0.82,-0.58],[544.0,172.0,0.35,-0.94],[567.0,172.0,-1.0,0.02],[572.0,172.0,1.0,0.01],[42.0,173.0,-0.88,0.47],[503.0,173.0,-0.43,-0.9],[48.0,174.0,0.02,-1.0],[547.0,174.0,-0.72,0.7],[562.0,174.0,1.0,0.0],[551.0,175.0,0.92,-0.38],[569.0,175.0,1.0,0.0],[51.0,177.0,-0.03,-1.0],[55.0,177.0,0.0,1.0],[56.0,181.0,-0.47,0.88],[60.0,183.0,-0.24,0.97],[64.0,183.0,-0.33,0.94],[67.0,185.0,-0.01,-1.0],[71.0,185.0,-0.71,0.71],[71.0,189.0,1.0,-0.04],[72.0,193.0,-0.05,-1.0],[74.0,196.0,-0.38,0.92],[78.0,198.0,-0.05,1.0],[82.0,199.0,1.0,0.0],[76.0,201.0,1.0,-0.02],[80.0,202.0,-1.0,0.03],[78.0,206.0,-0.71,-0.71],[76.0,209.0,1.0,-0.01],[73.0,213.0,-0.47,-0.88],[71.0,216.0,1.0,0.0],[69.0,219.0,-0.86,-0.51],[70.0,223.0,-0.95,-0.32],[61.0,224.0,-0.38,-0.92],[65.0,224.0,0.0,1.0],[58.0,227.0,1.0,-0.05],[53.0,229.0,-0.2,-0.98],[50.0,232.0,-0.99,-0.1],[503.0,233.0,0.0,-1.0],[44.0,234.0,0.1,-0.99],[506.0,235.0,-0.69,-0.72],[552.0,235.0,-0.99,0.1],[40.0,236.0,-0.88,-0.47],[554.0,238.0,1.0,-0.02],[34.0,239.0,0.0,-1.0],[38.0,239.0,-0.71,-0.71],[506.0,239.0,0.97,0.24],[31.0,241.0,-0.71,-0.71],[508.0,242.0,0.99,-0.1],[552.0,242.0,-0.71,-0.71],[561.0,242.0,0.02,-1.0],[29.0,244.0,-0.43,-0.9],[564.0,244.0,1.0,0.0],[506.0,245.0,0.96,0.28],[26.0,246.0,-0.71,-0.71],[553.0,246.0,-0.05,-1.0],[559.0,246.0,0.03,-1.0],[500.0,247.0,0.04,-1.0],[556.0,248.0,0.0,-1.0],[562.0,248.0,0.0,-1.0],[24.0,249.0,1.0,-0.03],[500.0,251.0,-1.0,-0.02],[564.0,251.0,-0.2,0.98],[21.0,252.0,-0.98,-0.2],[503.0,253.0,-1.0,-0.03],[567.0,253.0,-0.47,0.88],[570.0,255.0,1.0,0.03],[19.0,256.0,-0.94,-0.33],[504.0,257.0,0.05,1.0],[573.0,257.0,-0.25,0.97],[17.0,260.0,-0.99,-0.1],[500.0,260.0,0.0,-1.0],[506.0,261.0,0.11,-0.99],[14.0,262.0,-0.88,-0.47],[503.0,263.0,0.03,1.0],[508.0,264.0,-1.0,-0.01],[13.0,266.0,1.0,-0.01],[504.0,267.0,0.02,-1.0],[508.0,268.0,0.71,-0.71],[13.0,270.0,-0.99,0.1],[509.0,272.0,0.99,0.1],[15.0,273.0,-0.47,0.88],[19.0,274.0,0.28,0.96],[506.0,275.0,0.89,0.45],[509.0,277.0,-0.71,0.7],[20.0,278.0,-0.88,0.47],[23.0,280.0,0.0,1.0],[512.0,280.0,-0.71,0.71],[25.0,283.0,-0.71,0.71],[514.0,283.0,0.82,-0.58],[29.0,285.0,-0.47,0.88],[33.0,286.0,-0.01,-1.0],[510.0,286.0,1.0,0.0],[516.0,286.0,-1.0,0.0],[36.0,289.0,-0.05,-1.0],[517.0,290.0,0.94,-0.35],[40.0,291.0,-0.47,0.88],[44.0,292.0,-0.25,0.97],[49.0,292.0,1.0,0.02],[518.0,294.0,-1.0,-0.02],[47.0,295.0,-0.88,0.47],[522.0,295.0,-0.28,-0.96],[526.0,296.0,0.47,-0.88],[49.0,298.0,-0.38,0.92],[529.0,299.0,-0.71,0.71],[531.0,302.0,0.99,-0.14],[533.0,305.0,-1.0,-0.05],[513.0,306.0,1.0,0.0],[510.0,308.0,0.61,0.79],[535.0,308.0,0.98,-0.2],[508.0,311.0,-1.0,0.03],[512.0,312.0,1.0,0.05],[534.0,312.0,0.88,0.47],[516.0,313.0,-0.33,0.94],[527.0,313.0,-1.0,0.0],[508.0,315.0,-1.0,0.05],[519.0,315.0,-0.03,-1.0],[523.0,316.0,0.01,-1.0],[505.0,317.0,-1.0,0.0],[499.0,319.0,-0.71,-0.7],[503.0,320.0,0.71,-0.7],[195.0,321.0,0.0,-1.0],[206.0,322.0,0.0,-1.0],[495.0,322.0,1.0,0.0],[192.0,323.0,-1.0,0.03],[202.0,323.0,0.02,-1.0],[499.0,323.0,-1.0,0.0],[198.0,324.0,-0.2,0.98],[209.0,325.0,-0.64,0.77],[215.0,326.0,-0.71,-0.7],[224.0,326.0,0.03,-1.0],[494.0,326.0,-1.0,0.0],[228.0,327.0,-0.94,0.33],[207.0,328.0,-0.96,-0.28],[221.0,329.0,0.77,0.64],[214.0,330.0,0.85,0.52],[495.0,330.0,-0.71,0.7],[210.0,331.0,-1.0,0.0],[228.0,331.0,-0.03,-1.0],[191.0,332.0,-1.0,-0.08],[218.0,332.0,-0.1,0.99],[207.0,333.0,-1.0,0.0],[498.0,333.0,0.99,-0.1],[213.0,334.0,-1.0,0.01],[209.0,336.0,-0.03,-1.0],[499.0,337.0,1.0,0.0],[457.0,338.0,-0.72,-0.69],[461.0,338.0,1.0,0.02],[471.0,340.0,0.0,1.0],[497.0,340.0,0.65,0.76],[454.0,341.0,1.0,0.0],[191.0,342.0,-1.0,-0.05],[463.0,342.0,-0.03,-1.0],[493.0,342.0,-0.71,-0.7],[467.0,343.0,0.0,1.0],[456.0,344.0,0.96,-0.28],[471.0,344.0,-0.99,0.12],[489.0,344.0,0.71,0.71],[485.0,345.0,0.64,0.77],[474.0,346.0,0.71,-0.7],[479.0,346.0,0.0,1.0],[441.0,347.0,-0.71,-0.71],[452.0,347.0,-0.7,-0.71],[456.0,349.0,0.98,-0.2],[449.0,350.0,0.03,1.0],[442.0,351.0,0.02,-1.0],[454.0,352.0,-1.0,0.05],[445.0,353.0,-0.03,-1.0],[451.0,355.0,0.05,-1.0],[436.0,356.0,-0.04,-1.0],[441.0,356.0,1.0,0.05],[448.0,357.0,-0.71,-0.7],[439.0,359.0,-0.47,-0.88],[443.0,359.0,0.01,1.0],[430.0,361.0,0.71,0.71],[434.0,361.0,-0.2,-0.98],[446.0,361.0,0.05,1.0],[426.0,362.0,0.0,1.0],[449.0,363.0,0.71,-0.71],[432.0,364.0,1.0,-0.03],[451.0,366.0,0.97,-0.25],[430.0,367.0,-0.1,-0.99],[427.0,370.0,1.0,-0.05],[452.0,370.0,-1.0,-0.03],[455.0,373.0,-0.72,0.7],[425.0,374.0,1.0,-0.05],[458.0,376.0,-1.0,-0.05],[423.0,377.0,1.0,-0.01],[425.0,380.0,-0.04,-1.0],[457.0,380.0,0.05,-1.0],[428.0,382.0,-0.03,-1.0],[449.0,382.0,-0.71,-0.71],[453.0,382.0,0.02,-1.0],[432.0,384.0,-0.1,0.99],[436.0,384.0,-0.02,-1.0],[443.0,384.0,-1.0,0.05],[447.0,385.0,-0.28,0.96],[58.0,399.0,0.0,-1.0],[124.0,399.0,-1.0,-0.05],[131.0,399.0,1.0,-0.04],[112.0,400.0,-0.07,-1.0],[135.0,400.0,0.99,0.1],[124.0,403.0,0.99,0.1],[113.0,404.0,-0.88,0.47],[120.0,405.0,0.02,-1.0]],"ribbons":[[228.5,351.5,22.6,1.5,0.815,-4.2,-0.8,0.93],[452.0,422.0,25.5,1.5,0.556,-4.2,0.5,0.93],[64.0,46.0,27.5,-1.3,0.578,3.8,-0.4,0.81],[291.0,378.0,20.7,1.5,0.677,-4.2,-1.1,0.84],[547.0,315.0,25.0,1.5,0.146,-4.2,0.4,0.81],[28.0,12.5,22.1,-1.3,0.201,3.8,-0.7,0.94],[453.5,24.0,27.3,-1.3,0.587,3.8,-0.0,0.78],[115.5,417.0,19.5,1.5,0.984,-4.2,-0.3,0.85],[335.0,28.5,23.1,-1.3,0.222,3.8,-1.0,0.79],[475.5,392.5,20.2,1.5,0.125,-4.2,1.1,0.91],[524.0,49.5,20.9,-1.3,0.612,3.8,-1.2,0.93],[295.0,23.0,21.2,-1.3,0.551,3.8,0.9,0.9],[47.0,77.5,26.1,-1.3,0.508,3.8,-1.1,0.89],[543.0,71.0,20.6,-1.3,0.969,3.8,0.6,0.91],[34.0,404.5,26.8,1.5,0.914,-4.2,-0.4,0.87],[551.5,148.0,21.9,-1.3,0.042,-1.8,0.9,0.89],[275.0,340.0,23.5,1.5,0.13,-4.2,1.0,0.97],[345.5,364.5,23.2,1.5,0.194,-4.2,-1.2,0.83],[28.0,190.0,24.3,-1.3,0.99,-1.8,0.7,0.85],[33.0,330.0,27.0,1.5,0.484,-4.2,1.5,0.88],[537.0,383.5,24.0,1.5,0.074,-4.2,0.6,0.93],[138.0,35.0,26.9,-1.3,0.02,3.8,-1.0,0.79],[528.5,108.5,24.3,-1.3,0.671,3.8,0.2,0.93],[395.5,20.5,21.2,-1.3,0.434,3.8,0.8,0.96],[38.5,218.5,25.2,1.5,0.439,-1.8,-0.5,0.82],[555.0,339.5,19.2,1.5,0.704,-4.2,0.2,0.93]],"wavelets":[[108.5,58.5,7.4,0.787,-2.72,0.9,0],[120.5,419.5,6.2,0.773,2.25,0.9,0],[195.0,10.5,7.7,0.003,1.67,0.98,0],[243.0,353.0,6.9,0.501,1.71,0.94,0],[149.0,42.5,7.0,0.902,-2.03,0.89,1],[286.5,402.0,8.9,0.998,2.77,0.94,1],[249.5,403.5,8.9,0.186,-1.72,0.83,0],[519.0,107.5,5.3,0.868,2.33,0.96,1],[15.0,369.0,5.7,0.584,1.71,0.79,0],[287.5,368.0,6.6,0.394,2.75,0.89,0],[274.0,413.0,6.3,0.001,2.37,0.93,0],[125.5,64.5,5.4,0.079,2.2,0.92,0],[476.5,15.0,8.7,0.984,2.2,0.83,1],[567.0,394.5,8.1,0.557,2.71,0.89,0],[47.5,88.0,8.5,0.98,-1.94,0.78,0],[538.0,294.5,8.5,0.715,2.44,0.79,0],[553.0,123.0,7.0,0.843,-2.07,0.85,1],[85.0,47.0,6.0,0.069,1.88,0.83,0],[532.5,404.0,8.2,0.915,-2.09,0.92,1],[52.5,33.0,7.1,0.735,2.59,0.9,1],[12.5,68.0,6.4,0.12,1.97,0.86,0],[207.5,397.0,6.4,0.434,1.97,0.93,0],[193.0,80.0,8.4,0.059,1.88,0.81,1],[87.5,421.5,8.1,0.094,1.91,0.94,1],[42.5,52.0,6.3,0.322,1.64,0.87,0],[324.0,385.0,8.1,0.79,-1.74,0.87,0],[190.5,68.0,6.7,0.343,1.65,0.83,0],[499.0,11.0,5.4,0.549,2.51,0.79,0],[547.5,269.5,7.0,0.394,2.69,0.92,1],[62.0,65.0,8.0,0.79,1.89,0.82,1],[540.5,428.5,7.2,0.276,2.0,0.97,0],[166.0,40.0,5.4,0.392,1.74,0.98,0],[518.0,253.0,6.6,0.854,-1.6,0.96,1],[269.5,392.0,9.0,0.757,2.31,0.8,0],[547.0,141.0,8.2,0.776,2.28,0.96,0],[44.5,72.5,5.6,0.061,2.37,0.92,0],[526.0,58.5,5.6,0.647,-1.8,0.84,0],[553.5,25.5,8.8,0.8,-1.93,1.0,1],[75.0,7.0,6.1,0.018,-2.58,0.81,0],[456.5,67.0,8.0,0.576,2.29,0.92,0],[34.5,201.5,6.3,0.598,-1.89,0.91,1],[384.5,388.0,8.0,0.79,-2.79,0.85,1],[569.5,429.0,6.8,0.297,2.8,0.97,0],[560.5,368.5,7.4,0.311,2.14,0.99,0],[106.5,45.5,7.3,0.113,2.09,0.94,1],[220.5,363.5,8.1,0.366,2.68,0.96,1],[13.0,40.0,7.9,0.673,2.8,0.95,0],[115.5,18.5,6.5,0.83,1.66,0.97,0],[106.5,407.0,8.3,0.931,1.69,0.93,0],[284.0,351.5,8.9,0.049,1.6,0.78,1],[508.0,386.5,8.3,0.185,-2.79,0.81,1],[483.5,413.5,8.5,0.377,-2.24,0.84,0],[142.0,2.0,7.4,0.91,2.3,0.81,0],[535.0,127.0,7.8,0.834,1.86,0.98,0],[36.5,421.0,8.9,0.82,2.51,0.98,0],[160.0,417.0,7.7,0.411,-2.1,0.96,1],[222.0,382.5,6.4,0.482,1.72,0.92,0],[34.5,16.0,6.0,0.61,1.75,0.93,0],[61.5,200.5,8.9,0.639,-2.46,0.95,1],[550.0,344.5,5.4,0.721,2.67,0.81,0],[504.0,62.0,6.3,0.612,2.5,0.84,1],[539.0,3.0,8.7,0.138,-1.64,0.79,1],[201.5,336.0,8.9,0.802,-2.24,0.91,0],[213.0,49.5,7.5,0.582,2.69,0.98,1],[375.0,402.0,6.3,0.034,-1.84,0.96,1],[466.5,56.5,8.1,0.148,1.7,0.88,1],[573.0,4.5,6.7,0.504,2.8,0.95,1],[461.5,422.5,5.8,0.829,-2.22,0.96,0],[131.0,30.0,5.6,0.194,1.68,0.95,1],[29.5,216.5,8.8,0.114,2.19,0.81,0],[204.5,382.0,7.3,0.359,2.51,0.94,1],[7.5,280.0,7.9,0.546,-2.23,0.87,0],[303.5,374.0,5.7,0.784,-2.61,0.97,0],[81.5,19.0,7.3,0.001,2.34,0.92,0],[453.0,19.5,7.5,0.353,1.68,0.87,1],[470.5,370.0,7.5,0.76,1.61,0.97,0],[209.5,23.5,6.9,0.488,2.32,0.93,0],[31.0,340.5,7.6,0.308,1.81,0.86,0],[557.5,95.5,6.2,0.979,2.17,0.85,1],[555.5,291.0,8.2,0.516,2.18,0.81,1],[401.5,380.5,6.5,0.562,1.85,0.82,1],[8.0,380.0,5.3,0.694,-2.65,0.93,1],[543.5,242.0,7.5,0.162,-2.06,0.78,0],[48.0,337.5,6.3,0.503,2.32,0.83,0],[139.0,415.5,7.2,0.606,2.41,0.83,0],[187.5,34.5,7.0,0.952,2.42,0.85,0],[4.0,100.0,8.0,0.618,2.76,0.84,0],[166.5,15.0,6.8,0.424,1.74,0.87,1],[515.0,89.0,6.3,0.049,2.59,0.87,1],[518.0,364.5,8.8,0.137,-2.33,0.81,0],[548.0,47.0,8.3,0.223,2.15,0.84,0],[550.0,400.5,6.1,0.043,2.15,0.92,1],[567.0,135.0,6.4,0.253,1.86,0.95,1],[21.0,298.0,7.9,0.017,2.27,0.93,0],[179.0,51.5,8.8,0.881,-2.06,0.88,1]],"stars":[[54.5,196.5,0.187,2],[22.5,402.5,0.226,1],[14.0,308.5,0.094,2],[264.5,405.0,0.514,1],[521.0,372.0,0.067,1],[543.0,344.5,0.482,0],[331.0,416.5,0.064,1],[24.5,330.5,0.453,2],[37.5,59.5,0.976,2],[473.0,358.0,0.103,0],[447.0,41.5,0.575,1],[564.0,57.5,0.524,1],[227.5,398.5,0.388,1],[566.5,285.5,0.626,0],[528.0,100.5,0.726,1],[518.0,243.5,0.398,1],[467.5,400.0,0.209,1],[476.5,67.5,0.985,0],[520.0,336.0,0.626,2],[195.5,363.5,0.122,1],[194.0,39.5,0.553,2],[295.5,396.0,0.282,1],[14.0,378.0,0.69,0],[492.5,17.0,0.803,0],[51.5,43.5,0.312,1],[294.5,377.0,0.34,0],[530.0,147.5,0.852,2],[223.5,361.0,0.541,0],[34.5,78.0,0.152,0],[259.5,429.0,0.205,1]]},
    sandbox: {"lakeEdge":[[2.0,592.0],[16.0,597.0],[5.0,598.0],[19.0,604.0],[33.0,604.0],[26.0,606.0],[38.0,609.0],[21.0,611.0],[29.0,612.0],[44.0,613.0],[52.0,615.0],[58.0,618.0],[26.0,619.0],[45.0,620.0],[67.0,621.0],[114.0,621.0],[121.0,621.0],[76.0,622.0],[85.0,622.0],[103.0,622.0],[129.0,622.0],[51.0,623.0],[96.0,623.0],[142.0,623.0],[109.0,626.0],[135.0,626.0],[73.0,628.0],[80.0,628.0],[88.0,628.0],[116.0,628.0],[100.0,629.0],[128.0,629.0],[141.0,630.0],[148.0,631.0],[106.0,632.0],[155.0,632.0],[134.0,633.0],[162.0,633.0],[91.0,634.0],[171.0,634.0],[80.0,635.0],[546.0,636.0],[141.0,637.0],[487.0,637.0],[494.0,637.0],[501.0,637.0],[530.0,637.0],[537.0,637.0],[553.0,637.0],[560.0,637.0],[149.0,638.0],[177.0,638.0],[104.0,639.0],[130.0,639.0],[467.0,639.0],[475.0,639.0],[523.0,639.0],[570.0,639.0],[581.0,639.0],[88.0,640.0],[162.0,640.0],[184.0,640.0],[169.0,641.0],[436.0,642.0],[443.0,642.0],[450.0,642.0],[457.0,642.0],[481.0,642.0],[510.0,642.0],[543.0,642.0],[587.0,642.0],[594.0,642.0],[606.0,642.0],[613.0,642.0],[75.0,643.0],[190.0,643.0],[429.0,643.0],[497.0,643.0],[517.0,643.0],[533.0,643.0],[620.0,643.0],[764.0,643.0],[94.0,644.0],[135.0,644.0],[656.0,644.0],[101.0,645.0],[156.0,645.0],[177.0,645.0],[199.0,645.0],[301.0,645.0],[395.0,645.0],[463.0,645.0],[470.0,645.0],[577.0,645.0],[644.0,645.0],[746.0,645.0],[84.0,646.0],[247.0,646.0],[279.0,646.0],[309.0,646.0],[317.0,646.0],[405.0,646.0],[412.0,646.0],[525.0,646.0],[568.0,646.0],[600.0,646.0],[636.0,646.0],[729.0,646.0],[770.0,646.0],[551.0,647.0],[626.0,647.0],[736.0,647.0],[185.0,648.0],[205.0,648.0],[254.0,648.0],[286.0,648.0],[293.0,648.0],[419.0,648.0],[447.0,648.0],[477.0,648.0],[487.0,648.0],[503.0,648.0],[561.0,648.0],[590.0,648.0],[650.0,648.0],[753.0,648.0],[777.0,648.0],[140.0,649.0],[193.0,649.0],[261.0,649.0],[327.0,649.0],[373.0,649.0],[383.0,649.0],[439.0,649.0],[454.0,649.0],[512.0,649.0],[609.0,649.0],[666.0,649.0],[676.0,649.0],[722.0,649.0],[91.0,650.0],[147.0,650.0],[212.0,650.0],[235.0,650.0],[268.0,650.0],[432.0,650.0],[519.0,650.0],[582.0,650.0],[617.0,650.0],[760.0,650.0],[784.0,650.0],[219.0,651.0],[398.0,651.0],[425.0,651.0],[466.0,651.0],[641.0,651.0],[657.0,651.0],[80.0,652.0],[228.0,652.0],[301.0,652.0],[333.0,652.0],[340.0,652.0],[365.0,652.0],[389.0,652.0],[631.0,652.0],[682.0,652.0],[709.0,652.0],[716.0,652.0],[742.0,652.0],[791.0,652.0],[247.0,653.0],[279.0,653.0],[309.0,653.0],[320.0,653.0],[623.0,653.0],[730.0,653.0],[766.0,653.0],[347.0,654.0],[378.0,654.0],[414.0,654.0],[604.0,654.0],[671.0,654.0],[689.0,654.0],[700.0,654.0],[750.0,654.0],[799.0,654.0],[829.0,654.0],[203.0,655.0],[254.0,655.0],[286.0,655.0],[354.0,655.0],[405.0,655.0],[443.0,655.0],[612.0,655.0],[773.0,655.0],[811.0,655.0],[837.0,655.0],[844.0,655.0],[87.0,656.0],[95.0,656.0],[140.0,656.0],[150.0,656.0],[238.0,656.0],[265.0,656.0],[273.0,656.0],[294.0,656.0],[458.0,656.0],[108.0,657.0],[212.0,657.0],[222.0,657.0],[384.0,657.0],[420.0,657.0],[430.0,657.0],[591.0,657.0],[636.0,657.0],[644.0,657.0],[660.0,657.0],[756.0,657.0],[784.0,657.0],[821.0,657.0],[851.0,657.0],[898.0,657.0],[163.0,658.0],[361.0,658.0],[628.0,658.0],[905.0,658.0],[134.0,659.0],[231.0,659.0],[244.0,659.0],[301.0,659.0],[316.0,659.0],[341.0,659.0],[695.0,659.0],[708.0,659.0],[733.0,659.0],[741.0,659.0],[792.0,659.0],[804.0,659.0],[858.0,659.0],[890.0,659.0],[912.0,659.0],[308.0,660.0],[373.0,660.0],[676.0,660.0],[778.0,660.0],[814.0,661.0],[834.0,661.0],[841.0,661.0],[865.0,661.0],[881.0,661.0],[100.0,662.0],[113.0,662.0],[217.0,662.0],[253.0,662.0],[260.0,662.0],[285.0,662.0],[351.0,662.0],[827.0,662.0],[874.0,662.0],[123.0,663.0],[358.0,664.0],[701.0,664.0],[758.0,664.0],[798.0,664.0],[851.0,664.0],[897.0,664.0],[130.0,665.0],[887.0,665.0],[916.0,665.0],[741.0,666.0],[95.0,667.0],[243.0,667.0],[275.0,667.0],[310.0,667.0],[844.0,667.0],[857.0,667.0],[905.0,667.0],[925.0,667.0],[109.0,668.0],[834.0,668.0],[864.0,668.0],[877.0,668.0],[951.0,668.0],[116.0,669.0],[251.0,669.0],[283.0,669.0],[547.0,669.0],[932.0,669.0],[125.0,670.0],[236.0,670.0],[268.0,670.0],[290.0,670.0],[761.0,670.0],[945.0,671.0],[132.0,672.0],[315.0,672.0],[462.0,672.0],[541.0,672.0],[553.0,672.0],[587.0,672.0],[735.0,672.0],[919.0,672.0],[101.0,673.0],[742.0,673.0],[938.0,673.0],[956.0,673.0],[245.0,674.0],[277.0,674.0],[305.0,674.0],[108.0,675.0],[119.0,675.0],[297.0,675.0],[493.0,675.0],[753.0,675.0],[823.0,675.0],[925.0,675.0],[287.0,676.0],[962.0,676.0],[254.0,677.0],[533.0,677.0],[558.0,677.0],[948.0,677.0],[312.0,678.0],[931.0,678.0],[969.0,678.0],[736.0,679.0],[747.0,679.0],[302.0,680.0],[488.0,680.0],[524.0,680.0],[938.0,680.0],[116.0,681.0],[292.0,681.0],[568.0,681.0],[756.0,681.0],[481.0,682.0],[975.0,682.0],[963.0,683.0],[516.0,684.0],[533.0,684.0],[554.0,684.0],[562.0,684.0],[982.0,684.0],[543.0,686.0],[989.0,686.0],[523.0,687.0],[487.0,688.0],[569.0,688.0],[996.0,688.0],[1003.0,688.0],[479.0,689.0],[975.0,689.0],[1011.0,689.0],[536.0,690.0],[553.0,691.0],[561.0,691.0],[1018.0,691.0],[544.0,693.0],[993.0,694.0],[554.0,698.0]],"ribbons":[[50.0,629.5,23.8,1.0,0.195,-2.6,1.0,0.85],[546.5,649.5,17.3,1.0,0.473,-2.6,0.2,0.7],[808.0,686.5,16.3,1.0,0.822,-2.6,0.4,0.7],[860.0,678.0,21.4,1.0,0.28,-2.6,0.9,0.72],[916.0,695.5,18.2,1.0,0.99,-2.6,0.3,0.82],[91.5,681.0,23.8,1.0,0.881,-2.6,-0.7,0.86],[766.0,681.0,22.4,1.0,0.485,-2.6,-0.6,0.85],[214.0,682.5,21.5,1.0,0.623,-2.6,0.0,0.68],[58.5,662.0,23.7,1.0,0.154,-2.6,-0.6,0.78],[496.5,652.5,16.2,1.0,0.79,-2.6,0.8,0.76],[685.0,687.5,23.1,1.0,0.235,-2.6,-0.3,0.82],[582.5,685.0,18.6,1.0,0.393,-2.6,0.8,0.68],[164.0,687.0,22.1,1.0,0.522,-2.6,-1.0,0.85],[643.0,671.0,18.5,1.0,0.422,-2.6,-0.2,0.83],[390.0,677.5,18.9,1.0,0.752,-2.6,0.4,0.74],[718.5,664.0,23.4,1.0,0.225,-2.6,-0.3,0.82],[311.0,692.5,17.4,1.0,0.936,-2.6,0.7,0.8],[462.5,680.0,16.3,1.0,0.419,-2.6,-1.0,0.68]],"wavelets":[[112.0,681.0,6.4,0.565,2.1,0.97,0],[847.0,698.5,6.0,0.151,-1.95,0.85,1],[984.0,695.0,6.2,0.746,2.09,0.95,0],[583.0,662.5,6.7,0.448,2.68,0.99,0],[875.5,701.0,7.8,0.148,2.21,0.87,0],[696.0,684.0,7.6,0.026,1.95,0.81,0],[41.5,650.0,8.5,0.582,2.49,0.85,1],[473.5,694.5,6.0,0.283,-2.25,0.95,0],[173.0,654.5,8.6,0.363,1.73,0.84,0],[471.5,648.5,8.0,0.938,1.84,0.96,1],[632.5,689.0,8.1,0.393,2.78,0.84,0],[516.5,668.0,5.3,0.965,-2.72,0.91,0],[189.5,690.0,7.2,0.721,-1.96,0.93,1],[391.0,685.0,7.6,0.891,2.23,0.86,1],[124.5,694.0,6.7,0.098,2.71,0.82,0],[422.0,669.0,5.9,0.87,2.03,0.85,0],[58.5,661.5,6.5,0.284,2.51,0.92,1],[427.0,697.5,7.6,0.912,-2.6,0.81,0],[776.0,677.5,8.9,0.592,-2.79,0.9,0],[76.5,665.0,6.7,0.041,-2.7,0.93,1],[499.5,645.5,7.1,0.868,2.7,0.89,0],[615.0,682.5,9.0,0.442,1.87,0.84,0],[154.5,672.0,7.3,0.273,-1.84,0.89,0],[724.0,680.0,7.7,0.807,2.09,0.87,0],[14.5,680.0,8.4,0.783,2.23,0.88,0],[585.0,700.5,8.6,0.448,-2.43,0.91,0],[416.5,685.5,6.8,0.726,2.43,0.98,1],[184.5,669.0,7.8,0.243,2.37,0.81,1],[369.5,692.5,8.0,0.239,-1.72,0.96,1],[892.5,695.5,8.1,0.312,-2.71,0.98,0],[620.0,659.5,8.9,0.235,2.58,0.89,0],[514.5,695.5,5.7,0.783,-2.05,0.81,0],[667.5,697.5,8.6,0.189,1.94,0.95,1],[286.5,686.5,6.9,0.689,2.69,0.79,0],[492.0,660.5,6.9,0.468,2.32,0.87,1],[855.0,686.0,5.7,0.184,2.28,0.83,1],[644.5,664.0,7.5,0.582,-2.47,0.88,0],[718.0,693.0,7.4,0.796,2.57,0.95,1],[565.0,694.0,6.0,0.751,-1.77,0.81,0],[14.5,634.5,7.1,0.36,2.57,0.96,1],[397.0,697.5,7.2,0.144,2.33,0.93,1],[529.0,653.5,8.5,0.963,2.06,1.0,0],[739.5,698.5,5.2,0.389,2.58,0.8,1],[241.5,694.0,8.0,0.191,-1.72,0.99,0],[934.0,700.0,7.4,0.696,2.72,0.9,0],[213.0,667.5,7.6,0.6,1.68,0.98,0]],"stars":[[22.0,696.0,0.439,1],[848.5,687.5,0.099,0],[642.0,701.0,0.6,2],[718.0,668.5,0.539,1],[536.5,663.0,0.423,0],[657.5,665.0,0.651,1],[793.5,675.5,0.947,0],[383.0,682.5,0.177,1],[703.0,691.0,0.031,1],[575.5,655.0,0.887,0],[501.5,658.5,0.306,0],[958.0,684.0,0.521,0],[94.5,689.5,0.626,1],[141.0,685.0,0.009,1],[418.5,684.5,0.862,0],[503.0,691.5,0.395,2]]},
  };
  // <WATER_RUNTIME_META_END>

  function resolveWeatherIntensity(weather) {
    const cond = String(weather?.condition || '').toLowerCase();
    const label = String(weather?.label || '');
    const isRain = Boolean(weather?.is_rain || cond === 'rain' || cond === 'storm');
    const isSnow = Boolean(weather?.is_snow || cond === 'snow');
    if (!isRain && !isSnow) return '';
    const explicit = String(weather?.intensity || '').trim().toLowerCase();
    if (explicit === 'light' || explicit === 'moderate' || explicit === 'heavy') {
      return explicit;
    }
    if (cond === 'storm' || /[暴大强雷]/.test(label)) return 'heavy';
    if (/(毛毛|细雨|小雨|小雪|微雨|微雪|米雪)/.test(label)) return 'light';
    if (/[中阵]/.test(label)) return 'moderate';
    return 'moderate';
  }

  // ── Route A: 3-Tier Snow Overlays & Organic Cobblestone Rain Puddles (Zero getImageData) ──
  const OUTDOOR_WEATHER_SCENES = new Set(['town', 'west_peninsula', 'sandbox']);
  const SNOW_SKIP_STEMS = new Set([
    'stargaze_deck_front',
    'campfire_camp',
    'campfire_camp_side',
    'campfire_camp_back',
    'campfire',
  ]);

  function snowOverlayKey(fileRel) {
    const clean = String(fileRel || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    const stripped = clean.startsWith('assets/town/hd/layers/')
      ? clean.slice('assets/town/hd/layers/'.length)
      : clean;
    return stripped.replace(/\//g, '__');
  }

  function snowStemSkipped(fileRel) {
    const clean = String(fileRel || '').replace(/\\/g, '/');
    const baseName = clean.split('/').pop() || '';
    const stem = baseName.replace(/\.png$/i, '').toLowerCase();
    return !stem || SNOW_SKIP_STEMS.has(stem) || stem.includes('campfire');
  }

  // Warm light positions in 1x world pixels for localized night puddle reflections: [x, y, [r,g,b], range]
  const OUTDOOR_NIGHT_LIGHTS = {
    town: [
      [180, 112, [255, 212, 128], 85],
      [290, 142, [255, 198, 114], 78],
      [388, 142, [255, 206, 122], 80],
      [492, 142, [255, 214, 136], 82],
      [612, 142, [255, 186, 110], 78],
      [548, 285, [255, 204, 118], 84],
      [258, 270, [255, 200, 112], 68],
      [292, 353, [255, 208, 120], 74],
      [512, 325, [255, 206, 120], 72],
      [160, 380, [255, 152, 74], 76],
    ],
    west_peninsula: [
      [128, 78, [255, 220, 125], 122],
      [193, 160, [255, 206, 118], 72],
      [268, 102, [255, 204, 118], 70],
      [395, 102, [255, 204, 118], 70],
      [192, 272, [255, 204, 118], 72],
      [471, 196, [255, 204, 118], 72],
    ],
    sandbox: [
      [492, 102, [255, 200, 112], 82],
      [92, 275, [255, 204, 118], 78],
    ],
  };

  // Organic cobblestone/dirt-path puddles in 1x world px: [cx, cy, rx, ry, seed, minTier] (1=light, 2=moderate, 3=heavy)
  const OUTDOOR_RAIN_PUDDLES = {
    town: [
      [215, 192, 17, 4.5, 101, 2],
      [288, 185, 21, 5.0, 202, 1],
      [362, 194, 14, 4.0, 303, 3],
      [448, 188, 22, 5.5, 404, 2],
      [525, 195, 17, 4.5, 505, 3],
      [292, 271, 18, 5.0, 606, 2],
      [309, 326, 23, 6.0, 707, 1],
      [396, 341, 25, 6.0, 808, 2],
      [466, 328, 20, 5.0, 909, 3],
      [491, 273, 14, 4.0, 1010, 3],
    ],
    west_peninsula: [
      [182, 198, 15, 4.0, 2101, 1],
      [234, 170, 18, 4.5, 2202, 2],
      [310, 178, 16, 4.0, 2303, 2],
      [388, 206, 17, 4.5, 2404, 1],
      [214, 260, 19, 5.0, 2505, 2],
      [276, 276, 15, 4.0, 2606, 3],
      [434, 222, 14, 4.0, 2707, 3],
    ],
    sandbox: [
      [228, 325, 21, 5.5, 3101, 1],
      [338, 368, 24, 6.0, 3202, 1],
      [442, 338, 22, 5.5, 3303, 2],
      [532, 378, 25, 6.0, 3404, 2],
      [642, 345, 21, 5.0, 3505, 2],
      [282, 432, 19, 5.0, 3606, 3],
      [472, 440, 23, 5.5, 3707, 3],
      [708, 398, 19, 5.0, 3808, 3],
      [392, 256, 20, 5.0, 3909, 2],
      [602, 262, 18, 4.5, 4010, 3],
    ],
  };

  const puddleSpanCache = new Map();

  function buildOrganicPuddleSpans(cx, cy, rx, ry, seed) {
    const key = `${cx},${cy},${rx.toFixed(1)},${ry.toFixed(1)},${seed}`;
    const cached = puddleSpanCache.get(key);
    if (cached) return cached;
    const lobes = [
      [0, 0, rx, ry],
      [(weatherHash(seed, 1) - 0.5) * rx * 1.15, (weatherHash(seed, 2) - 0.5) * ry * 0.7, rx * 0.62, ry * 0.72],
      [(weatherHash(seed, 3) - 0.5) * rx * 1.1, (weatherHash(seed, 4) - 0.5) * ry * 0.65, rx * 0.52, ry * 0.62],
    ];
    let minY = Infinity;
    let maxY = -Infinity;
    for (const [, oy, , ory] of lobes) {
      minY = Math.min(minY, cy + oy - ory);
      maxY = Math.max(maxY, cy + oy + ory);
    }
    const spans = [];
    for (let yy = Math.floor(minY); yy <= Math.ceil(maxY); yy += 1) {
      let xLo = Infinity;
      let xHi = -Infinity;
      let hit = false;
      for (let li = 0; li < lobes.length; li += 1) {
        const [ox, oy, orx, ory] = lobes[li];
        const dy = yy - (cy + oy);
        if (Math.abs(dy) > ory) continue;
        const ny = dy / Math.max(0.8, ory);
        const span = orx * Math.sqrt(Math.max(0, 1 - ny * ny));
        const jitL = (weatherHash(seed * 31 + yy * 2 + li, 5) - 0.5) * 4.0;
        const jitR = (weatherHash(seed * 31 + yy * 2 + li, 6) - 0.5) * 4.0;
        const lx = Math.floor(cx + ox - span + jitL);
        const rxP = Math.ceil(cx + ox + span + jitR);
        if (rxP - lx >= 2) {
          hit = true;
          xLo = Math.min(xLo, lx);
          xHi = Math.max(xHi, rxP);
        }
      }
      if (hit && xHi > xLo + 2) {
        spans.push([yy, xLo, xHi]);
      }
    }
    puddleSpanCache.set(key, spans);
    return spans;
  }

  function isPuddleBlockedBySandbox(sceneId, cx, cy, st) {
    if (sceneId !== 'sandbox' || !st?.sandbox) return false;
    const sb = st.sandbox;
    const tx = Math.floor(cx / TILE);
    const ty = Math.floor(cy / TILE);
    if (sb.tiles && sb.tiles[`${tx},${ty}`] === 'pond') return true;
    for (const s of sb.structures || []) {
      const x0 = (s.tx - 0.5) * TILE;
      const y0 = (s.ty - 0.5) * TILE;
      const x1 = (s.tx + (s.w || 4) + 0.5) * TILE;
      const y1 = (s.ty + (s.h || 4) + 0.5) * TILE;
      if (cx >= x0 && cx <= x1 && cy >= y0 && cy <= y1) return true;
    }
    return false;
  }

  function isPointInActivePuddle(sceneId, pxX, pxY, rainIntensity, st) {
    const list = OUTDOOR_RAIN_PUDDLES[sceneId];
    if (!list || !rainIntensity) return false;
    const tierNum = rainIntensity === 'heavy' ? 3 : (rainIntensity === 'moderate' ? 2 : 1);
    const sizeMul = tierNum === 1 ? 0.58 : (tierNum === 2 ? 0.82 : 1.0);
    for (const [cx, cy, rx, ry, , minTier] of list) {
      if (minTier > tierNum) continue;
      if (isPuddleBlockedBySandbox(sceneId, cx, cy, st)) continue;
      const erx = Math.max(5, rx * sizeMul);
      const ery = Math.max(2.5, ry * sizeMul);
      const dx = (pxX - cx) / erx;
      const dy = (pxY - cy) / ery;
      if (dx * dx + dy * dy <= 1.25) return true;
    }
    return false;
  }

  function resolveWaterPalette(sky, weather) {
    const bucket = String(sky?.bucket || 'day');
    const cond = String(weather?.condition || '').toLowerCase();
    const isRain = Boolean(weather?.is_rain || cond === 'rain' || cond === 'storm');
    const isSnow = Boolean(weather?.is_snow || cond === 'snow');
    const isCloudy = ['cloudy', 'overcast', 'fog'].includes(cond);
    const intensity = resolveWeatherIntensity(weather);
    const isStorm = Boolean(isRain && (cond === 'storm' || /雷/.test(String(weather?.label || ''))));

    if (isRain) {
      const nightRain = bucket === 'night';
      const periodTicks = intensity === 'heavy' ? 50 : (intensity === 'light' ? 76 : 64);
      const foamScaleMul = intensity === 'heavy' ? 1.16 : (intensity === 'light' ? 0.96 : 1.04);
      const wetBase = intensity === 'heavy' ? 0.30 : (intensity === 'light' ? 0.21 : 0.25);
      return {
        mode: nightRain ? 'night_rain' : 'rain',
        intensity: intensity || 'moderate',
        periodTicks,
        foamScaleMul,
        foamCore: nightRain ? [174, 206, 228] : (intensity === 'heavy' ? [214, 236, 248] : (intensity === 'light' ? [228, 244, 252] : [220, 238, 248])),
        foamLace: nightRain ? [124, 168, 198] : (intensity === 'heavy' ? [158, 204, 226] : (intensity === 'light' ? [176, 218, 236] : [166, 208, 226])),
        ribbonCore: nightRain ? [164, 198, 222] : (intensity === 'heavy' ? [198, 226, 242] : [206, 230, 244]),
        ribbonWash: nightRain ? [92, 138, 174] : (intensity === 'heavy' ? [124, 184, 216] : [132, 190, 218]),
        wavelet: nightRain ? [154, 190, 218] : [192, 224, 242],
        starCore: [255, 255, 255],
        starMid: [220, 240, 252],
        starTip: [140, 196, 228],
        starAlpha: 0,
        wetSandDark: nightRain ? wetBase * 0.80 : wetBase,
        rainRipples: true,
        snowMelts: false,
        meltAlpha: 0,
        isSnow: false,
        isStorm,
      };
    }
    if (isSnow) {
      const nightSnow = bucket === 'night';
      const periodTicks = intensity === 'heavy' ? 128 : (intensity === 'light' ? 96 : 112);
      const foamScaleMul = intensity === 'heavy' ? 1.04 : (intensity === 'light' ? 0.94 : 0.98);
      const meltAlpha = intensity === 'heavy' ? 0.60 : (intensity === 'light' ? 0.42 : 0.52);
      return {
        mode: nightSnow ? 'night_snow' : 'snow',
        intensity: intensity || 'moderate',
        periodTicks,
        foamScaleMul,
        foamCore: nightSnow ? [208, 228, 244] : [242, 250, 255],
        foamLace: nightSnow ? [146, 186, 214] : [198, 228, 244],
        ribbonCore: nightSnow ? [196, 220, 240] : [232, 246, 255],
        ribbonWash: nightSnow ? [116, 164, 198] : [156, 214, 238],
        wavelet: nightSnow ? [184, 212, 236] : [220, 242, 255],
        starCore: [255, 255, 255],
        starMid: [232, 246, 255],
        starTip: [168, 216, 244],
        starAlpha: 0,
        wetSandDark: intensity === 'light' ? 0.16 : 0.18,
        rainRipples: false,
        snowMelts: true,
        meltAlpha: nightSnow ? meltAlpha * 0.82 : meltAlpha,
        isSnow: true,
        isStorm: false,
      };
    }
    const periodTicks = 78;
    if (isCloudy) {
      const nightCloud = bucket === 'night';
      return {
        mode: nightCloud ? 'night_cloudy' : 'cloudy',
        intensity: '',
        periodTicks,
        foamScaleMul: 1.0,
        foamCore: nightCloud ? [184, 212, 232] : [228, 240, 246],
        foamLace: nightCloud ? [130, 174, 202] : [178, 212, 226],
        ribbonCore: nightCloud ? [174, 204, 226] : [212, 232, 242],
        ribbonWash: nightCloud ? [98, 146, 182] : [140, 198, 222],
        wavelet: nightCloud ? [164, 196, 222] : [198, 228, 242],
        starCore: [255, 255, 255],
        starMid: [224, 242, 252],
        starTip: [148, 204, 234],
        starAlpha: 0,
        wetSandDark: 0.21,
        rainRipples: false,
        snowMelts: false,
        meltAlpha: 0,
        isSnow: false,
        isStorm: false,
      };
    }
    if (bucket === 'night') {
      return {
        mode: 'night_clear',
        intensity: '',
        periodTicks,
        foamScaleMul: 1.0,
        foamCore: [214, 234, 250],
        foamLace: [148, 194, 228],
        ribbonCore: [202, 226, 248],
        ribbonWash: [112, 164, 206],
        wavelet: [180, 216, 246],
        starCore: [248, 252, 255],
        starMid: [206, 232, 255],
        starTip: [128, 176, 232],
        starAlpha: 0.58,
        wetSandDark: 0.18,
        rainRipples: false,
        snowMelts: false,
        meltAlpha: 0,
        isSnow: false,
        isStorm: false,
      };
    }
    if (bucket === 'dusk') {
      return {
        mode: 'dusk',
        intensity: '',
        periodTicks,
        foamScaleMul: 1.0,
        foamCore: [255, 242, 224],
        foamLace: [246, 204, 174],
        ribbonCore: [255, 232, 200],
        ribbonWash: [224, 178, 158],
        wavelet: [254, 222, 188],
        starCore: [255, 248, 226],
        starMid: [254, 214, 158],
        starTip: [248, 168, 112],
        starAlpha: 0.94,
        wetSandDark: 0.21,
        rainRipples: false,
        snowMelts: false,
        meltAlpha: 0,
        isSnow: false,
        isStorm: false,
      };
    }
    if (bucket === 'dawn') {
      return {
        mode: 'dawn',
        intensity: '',
        periodTicks,
        foamScaleMul: 1.0,
        foamCore: [255, 247, 242],
        foamLace: [248, 222, 214],
        ribbonCore: [255, 242, 232],
        ribbonWash: [212, 216, 236],
        wavelet: [252, 234, 224],
        starCore: [255, 250, 240],
        starMid: [254, 228, 206],
        starTip: [244, 186, 162],
        starAlpha: 0.88,
        wetSandDark: 0.20,
        rainRipples: false,
        snowMelts: false,
        meltAlpha: 0,
        isSnow: false,
        isStorm: false,
      };
    }
    return {
      mode: 'day_sunny',
      intensity: '',
      periodTicks,
      foamScaleMul: 1.0,
      foamCore: [248, 254, 255],
      foamLace: [206, 242, 252],
      ribbonCore: [242, 253, 255],
      ribbonWash: [156, 228, 248],
      wavelet: [218, 248, 255],
      starCore: [255, 255, 255],
      starMid: [238, 252, 255],
      starTip: [130, 226, 250],
      starAlpha: 1.0,
      wetSandDark: 0.22,
      rainRipples: false,
      snowMelts: false,
      meltAlpha: 0,
      isSnow: false,
      isStorm: false,
    };
  }

  function rgbaStr(rgb, alpha) {
    const a = Math.max(0, Math.min(1, alpha));
    return `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${a.toFixed(3)})`;
  }

  // Deterministic 32-bit avalanche hash in [0, 1) — eliminates linear-stride diagonal grid artifacts in rain/snow!
  function weatherHash(index, seed) {
    let x = (Math.imul(index + 1, 374761393) + Math.imul(seed + 1, 668265263)) | 0;
    x = Math.imul(x ^ (x >>> 13), 1274126177);
    x ^= x >>> 16;
    return (x >>> 0) / 4294967296;
  }

  // Stepped 1px pixel-art slanted rain streak aligned to wind velocity (down-left, 1px horizontal per segH vertical)
  function drawSlantedRainStreak(ctx, tipX, tipY, segCount, segH, baseAlpha, rgb, tipRgb) {
    const x0 = Math.round(tipX);
    const y0 = Math.round(tipY);
    for (let s = 0; s < segCount; s += 1) {
      const fade = segCount <= 1 ? 1 : (1 - (s / segCount) * 0.72);
      const al = baseAlpha * fade;
      if (al < 0.04) continue;
      ctx.fillStyle = rgbaStr(s === 0 && tipRgb ? tipRgb : rgb, al);
      ctx.fillRect(x0 + s, y0 - (s + 1) * segH + 1, 1, segH);
    }
    if (segCount >= 3 && tipRgb && baseAlpha >= 0.44) {
      ctx.fillStyle = rgbaStr(tipRgb, Math.min(0.92, baseAlpha * 1.18));
      ctx.fillRect(x0, y0, 1, 1);
    }
  }

  // Cozy multi-tier pixel snowflake (0 = 1x1 dust, 1 = 2x2 soft flake, 2 = 3x3 pixel plus-cross)
  function drawPixelSnowflake(ctx, cx, cy, tier, alpha, coreRgb, edgeRgb) {
    const x = Math.round(cx);
    const y = Math.round(cy);
    if (tier <= 0) {
      ctx.fillStyle = rgbaStr(coreRgb, alpha);
      ctx.fillRect(x, y, 1, 1);
      return;
    }
    if (tier === 1) {
      ctx.fillStyle = rgbaStr(edgeRgb, alpha * 0.78);
      ctx.fillRect(x, y, 2, 2);
      ctx.fillStyle = rgbaStr(coreRgb, Math.min(0.96, alpha * 1.06));
      ctx.fillRect(x, y, 1, 1);
      return;
    }
    // Tier 2: delicate 3x3 pixel plus-cross snowflake (1px bright center + 4 softer arms)
    ctx.fillStyle = rgbaStr(edgeRgb, alpha * 0.56);
    ctx.fillRect(x - 1, y, 3, 1);
    ctx.fillRect(x, y - 1, 1, 3);
    ctx.fillStyle = rgbaStr(coreRgb, Math.min(0.98, alpha));
    ctx.fillRect(x, y, 1, 1);
  }

  // Shared cozy 3-tier rain & snow renderer for indoor transparent window cutouts (home / teashop / library)
  function drawWindowWeatherParticles(ctx, x, y, w, h, animTick, opts) {
    const isSnow = Boolean(opts?.isSnow);
    const isRain = Boolean(opts?.isRain);
    const isNight = Boolean(opts?.isNight);
    const intensity = opts?.intensity || 'moderate';
    if (!isSnow && !isRain) return;

    const areaScale = Math.max(0.45, (w * h) / 4720); // 4720 ~= teashop 80x59
    if (isRain) {
      const farCol = isNight ? [146, 188, 224] : [188, 222, 246];
      const nearCol = isNight ? [178, 218, 248] : [224, 244, 255];
      const tipCol = isNight ? [214, 238, 255] : [248, 253, 255];
      const countMul = intensity === 'heavy' ? 1.65 : (intensity === 'light' ? 0.58 : 1.0);
      const speedMul = intensity === 'heavy' ? 1.28 : (intensity === 'light' ? 0.78 : 1.0);
      const alphaMul = intensity === 'heavy' ? 1.14 : (intensity === 'light' ? 0.80 : 1.0);
      const segH = intensity === 'light' ? 4 : 3;
      const padX = 12;
      const padY = 12;
      const wrapW = w + padX * 2;
      const wrapH = h + padY * 2;
      const count = Math.max(10, Math.min(110, Math.round(30 * areaScale * countMul)));

      for (let i = 0; i < count; i += 1) {
        const isNear = weatherHash(i, 11) > 0.50;
        const segCount = intensity === 'light'
          ? (isNear ? 2 : 1)
          : (intensity === 'heavy' ? (isNear ? 3 : 2) : (isNear ? (weatherHash(i, 12) > 0.45 ? 3 : 2) : 2));
        const vy = (isNear
          ? 3.1 + weatherHash(i, 13) * 1.1
          : 1.9 + weatherHash(i, 13) * 0.7) * speedMul;
        const vx = -vy / segH;
        const ox = weatherHash(i, 14) * wrapW;
        const oy = weatherHash(i, 15) * wrapH;
        const rx = x - padX + (((ox + vx * animTick) % wrapW) + wrapW) % wrapW;
        const ry = y - padY + (((oy + vy * animTick) % wrapH) + wrapH) % wrapH;
        const al = Math.min(0.90, (isNear
          ? 0.44 + weatherHash(i, 16) * 0.22
          : 0.22 + weatherHash(i, 16) * 0.14) * alphaMul);
        drawSlantedRainStreak(ctx, rx, ry, segCount, segH, al, isNear ? nearCol : farCol, isNear ? tipCol : null);
      }

      // Cozy slow rain beads clinging & trickling down the window glass pane
      const beadMul = intensity === 'heavy' ? 1.55 : (intensity === 'light' ? 0.65 : 1.0);
      const beadSpdMul = intensity === 'heavy' ? 1.38 : (intensity === 'light' ? 0.72 : 1.0);
      const beadCount = Math.max(3, Math.min(18, Math.round(6 * Math.sqrt(areaScale) * beadMul)));
      const beadCol = isNight ? [196, 228, 252] : [238, 249, 255];
      const trailCol = isNight ? [146, 188, 222] : [196, 228, 248];
      for (let b = 0; b < beadCount; b += 1) {
        const bxBase = x + 4 + weatherHash(b, 41) * Math.max(4, w - 8);
        const speed = (0.14 + weatherHash(b, 42) * 0.14) * beadSpdMul;
        const phase = weatherHash(b, 43) * 80;
        const rawT = animTick * speed + phase;
        const slipT = rawT + Math.sin(rawT * 0.7) * 0.55;
        const by = y + (((slipT * 2.4) % (h + 10)) + (h + 10)) % (h + 10) - 4;
        const bx = bxBase + Math.sin(by * 0.16 + b * 2.1) * 0.7;
        const beadA = 0.42 + 0.18 * (0.5 + 0.5 * Math.sin(rawT * 0.9 + b));
        ctx.fillStyle = rgbaStr(trailCol, beadA * 0.36);
        ctx.fillRect(Math.round(bx), Math.round(by) - 4, 1, 4);
        ctx.fillStyle = rgbaStr(beadCol, beadA);
        ctx.fillRect(Math.round(bx), Math.round(by), 1, 2);
      }
    } else if (isSnow) {
      const coreRgb = isNight ? [220, 236, 254] : [255, 255, 255];
      const edgeRgb = isNight ? [174, 208, 242] : [224, 242, 255];
      const countMul = intensity === 'heavy' ? 1.70 : (intensity === 'light' ? 0.55 : 1.0);
      const speedMul = intensity === 'heavy' ? 1.24 : (intensity === 'light' ? 0.78 : 1.0);
      const windMul = intensity === 'heavy' ? 2.00 : (intensity === 'light' ? 0.65 : 1.0);
      const swayMul = intensity === 'heavy' ? 1.22 : (intensity === 'light' ? 0.85 : 1.0);
      const t2Cut = intensity === 'heavy' ? 0.74 : (intensity === 'light' ? 0.94 : 0.85);
      const t1Cut = intensity === 'heavy' ? 0.30 : (intensity === 'light' ? 0.58 : 0.44);
      const padX = 8;
      const padY = 8;
      const wrapW = w + padX * 2;
      const wrapH = h + padY * 2;
      const count = Math.max(10, Math.min(96, Math.round(28 * areaScale * countMul)));

      for (let i = 0; i < count; i += 1) {
        const roll = weatherHash(i, 21);
        const tier = roll > t2Cut ? 2 : (roll > t1Cut ? 1 : 0);
        const vy = (tier === 2
          ? 0.58 + weatherHash(i, 22) * 0.22
          : (tier === 1 ? 0.40 + weatherHash(i, 22) * 0.18 : 0.24 + weatherHash(i, 22) * 0.14)) * speedMul;
        const vx = -(0.08 + tier * 0.06) * windMul;
        const freq = 0.045 + weatherHash(i, 23) * 0.04;
        const amp = (2.4 + weatherHash(i, 24) * 3.8) * swayMul;
        const ph = weatherHash(i, 25) * Math.PI * 2;
        const ox = weatherHash(i, 26) * wrapW;
        const oy = weatherHash(i, 27) * wrapH;
        const sway = Math.sin(animTick * freq + ph) * amp + Math.cos(animTick * freq * 0.53 + ph * 1.7) * (amp * 0.32);
        const sx = x - padX + (((ox + vx * animTick + sway) % wrapW) + wrapW) % wrapW;
        const sy = y - padY + (((oy + vy * animTick) % wrapH) + wrapH) % wrapH;
        const baseA = tier === 2 ? 0.88 : (tier === 1 ? 0.74 : 0.54);
        const tw = 0.86 + 0.14 * Math.sin(animTick * 0.09 + ph);
        drawPixelSnowflake(ctx, sx, sy, tier, baseA * tw, coreRgb, edgeRgb);
      }
    }
  }

  // Outdoor 3-tier × 3-depth-layer slanted pixel rain + micro V-splashes & tasteful storm lightning
  function drawOutdoorRain(ctx, worldW, worldH, animTick, sky, weather) {
    const isNight = sky?.bucket === 'night';
    const isDusk = sky?.bucket === 'dusk';
    const intensity = resolveWeatherIntensity(weather) || 'moderate';
    const isStorm = String(weather?.condition || '').toLowerCase() === 'storm' || /雷/.test(String(weather?.label || ''));
    const farCol = isNight ? [136, 178, 216] : (isDusk ? [196, 206, 228] : [182, 220, 246]);
    const midCol = isNight ? [168, 208, 240] : (isDusk ? [222, 228, 244] : [214, 238, 254]);
    const nearCol = isNight ? [194, 226, 250] : [234, 248, 255];
    const tipCol = isNight ? [226, 242, 255] : [252, 254, 255];

    const prof = intensity === 'heavy'
      ? { dropBase: 390, speedMul: 1.28, segHFar: 3, segHMid: 3, segHNear: 3, segCFar: 2, segCMid: 3, segCNear: 4, alphaMul: 1.18, splashes: 56 }
      : (intensity === 'light'
        ? { dropBase: 115, speedMul: 0.78, segHFar: 4, segHMid: 5, segHNear: 5, segCFar: 1, segCMid: 2, segCNear: 2, alphaMul: 0.80, splashes: 14 }
        : { dropBase: 225, speedMul: 1.00, segHFar: 3, segHMid: 4, segHNear: 4, segCFar: 2, segCMid: 3, segCNear: 3, alphaMul: 1.02, splashes: 30 });

    const areaScale = Math.max(0.55, (worldW * worldH) / (768 * 576));
    const padX = 24;
    const padY = 24;
    const wrapW = worldW + padX * 2;
    const wrapH = worldH + padY * 2;
    const totalDrops = Math.max(56, Math.min(440, Math.round(prof.dropBase * areaScale)));

    for (let i = 0; i < totalDrops; i += 1) {
      const layerRoll = weatherHash(i, 101);
      let segCount;
      let segH;
      let vy;
      let alpha;
      let col;
      let tip = null;

      if (layerRoll < 0.40) {
        segCount = prof.segCFar;
        segH = prof.segHFar;
        vy = (4.2 + weatherHash(i, 102) * 1.1) * prof.speedMul;
        alpha = (0.22 + weatherHash(i, 103) * 0.12) * prof.alphaMul;
        col = farCol;
      } else if (layerRoll < 0.84) {
        segCount = prof.segCMid;
        segH = prof.segHMid;
        vy = (6.2 + weatherHash(i, 102) * 1.4) * prof.speedMul;
        alpha = (0.40 + weatherHash(i, 103) * 0.18) * prof.alphaMul;
        col = midCol;
        tip = nearCol;
      } else {
        segCount = prof.segCNear;
        segH = prof.segHNear;
        vy = (8.4 + weatherHash(i, 102) * 1.7) * prof.speedMul;
        alpha = (0.56 + weatherHash(i, 103) * 0.20) * prof.alphaMul;
        col = nearCol;
        tip = tipCol;
      }

      const vx = -vy / segH;
      const ox = weatherHash(i, 104) * wrapW;
      const oy = weatherHash(i, 105) * wrapH;
      const rx = -padX + (((ox + vx * animTick) % wrapW) + wrapW) % wrapW;
      const ry = -padY + (((oy + vy * animTick) % wrapH) + wrapH) % wrapH;
      drawSlantedRainStreak(ctx, rx, ry, segCount, segH, Math.min(0.92, alpha), col, tip);
    }

    // Natural 5-stage dry-ground impact splashes (tiny V-crown + expanding broken micro ring)
    const splashCount = Math.max(8, Math.min(72, Math.round(prof.splashes * areaScale)));
    const spCol = isNight ? [188, 222, 248] : [236, 248, 255];
    const ringCol = isNight ? [146, 190, 224] : [198, 232, 252];
    for (let s = 0; s < splashCount; s += 1) {
      const period = (intensity === 'heavy' ? 11 : (intensity === 'light' ? 18 : 14)) + Math.floor(weatherHash(s, 201) * 9);
      const offset = Math.floor(weatherHash(s, 202) * period);
      const tVal = animTick + offset;
      const step = tVal % period;
      if (step >= 5) continue;
      const cycleIdx = Math.floor(tVal / period);
      const seed = s * 997 + cycleIdx * 131;
      const sx = Math.round(14 + weatherHash(seed, 203) * Math.max(20, worldW - 28));
      const sy = Math.round(28 + weatherHash(seed, 204) * Math.max(20, worldH - 42));

      if (step === 0) {
        ctx.fillStyle = rgbaStr(spCol, 0.72);
        ctx.fillRect(sx, sy, 1, 1);
      } else if (step === 1) {
        ctx.fillStyle = rgbaStr(spCol, 0.66);
        ctx.fillRect(sx - 1, sy - 1, 1, 1);
        ctx.fillRect(sx + 1, sy - 1, 1, 1);
        ctx.fillStyle = rgbaStr(ringCol, 0.50);
        ctx.fillRect(sx - 1, sy, 3, 1);
      } else if (step === 2) {
        ctx.fillStyle = rgbaStr(spCol, 0.42);
        ctx.fillRect(sx - 2, sy - 1, 1, 1);
        ctx.fillRect(sx + 2, sy - 1, 1, 1);
        ctx.fillStyle = rgbaStr(ringCol, 0.44);
        ctx.fillRect(sx - 2, sy, 1, 1);
        ctx.fillRect(sx + 2, sy, 1, 1);
        ctx.fillRect(sx, sy + 1, 1, 1);
      } else if (step === 3) {
        ctx.fillStyle = rgbaStr(ringCol, 0.28);
        ctx.fillRect(sx - 3, sy, 1, 1);
        ctx.fillRect(sx + 3, sy, 1, 1);
        ctx.fillRect(sx - 1, sy + 1, 3, 1);
      } else {
        ctx.fillStyle = rgbaStr(ringCol, 0.16);
        ctx.fillRect(sx - 3, sy, 1, 1);
        ctx.fillRect(sx + 3, sy, 1, 1);
      }
    }

    // Subtle, restrained distant lightning glint ONLY during thunderstorms (WMO 95/96/99)
    if (isStorm) {
      const boltStep = animTick % 210;
      const flashA = boltStep === 14 ? 0.14 : (boltStep === 15 ? 0.06 : (boltStep === 17 ? 0.10 : 0));
      if (flashA > 0) {
        ctx.fillStyle = `rgba(224,242,255,${flashA.toFixed(3)})`;
        ctx.fillRect(0, 0, worldW, worldH);
      }
    }
  }

  // Outdoor 3-tier × 3-depth-layer organic fluttering snow (1x1 dust, 2x2 soft flakes, 3x3 pixel crosses; zero grid!)
  function drawOutdoorSnow(ctx, worldW, worldH, animTick, sky, weather) {
    const isNight = sky?.bucket === 'night';
    const isWarm = sky?.bucket === 'dusk' || sky?.bucket === 'dawn';
    const intensity = resolveWeatherIntensity(weather) || 'moderate';
    const coreRgb = isNight ? [220, 236, 254] : (isWarm ? [255, 248, 240] : [255, 255, 255]);
    const edgeRgb = isNight ? [168, 204, 242] : (isWarm ? [246, 224, 212] : [220, 240, 255]);

    const prof = intensity === 'heavy'
      ? { flakeBase: 330, speedMul: 1.24, windMul: 2.10, swayMul: 1.22, t2Cut: 0.74, t1Cut: 0.30 }
      : (intensity === 'light'
        ? { flakeBase: 95, speedMul: 0.78, windMul: 0.65, swayMul: 0.85, t2Cut: 0.94, t1Cut: 0.58 }
        : { flakeBase: 185, speedMul: 1.00, windMul: 1.00, swayMul: 1.00, t2Cut: 0.85, t1Cut: 0.44 });

    const areaScale = Math.max(0.55, (worldW * worldH) / (768 * 576));
    const padX = 20;
    const padY = 16;
    const wrapW = worldW + padX * 2;
    const wrapH = worldH + padY * 2;
    const totalFlakes = Math.max(52, Math.min(380, Math.round(prof.flakeBase * areaScale)));

    for (let i = 0; i < totalFlakes; i += 1) {
      const roll = weatherHash(i, 301);
      const tier = roll > prof.t2Cut ? 2 : (roll > prof.t1Cut ? 1 : 0);
      const vy = (tier === 2
        ? 0.95 + weatherHash(i, 302) * 0.34
        : (tier === 1 ? 0.62 + weatherHash(i, 302) * 0.26 : 0.36 + weatherHash(i, 302) * 0.18)) * prof.speedMul;
      const vx = -(0.12 + tier * 0.09) * prof.windMul;
      const freq = 0.036 + weatherHash(i, 303) * 0.036;
      const amp = ((tier === 2 ? 7.5 : (tier === 1 ? 6.0 : 4.5)) + weatherHash(i, 304) * 5.0) * prof.swayMul;
      const ph = weatherHash(i, 305) * Math.PI * 2;
      const ox = weatherHash(i, 306) * wrapW;
      const oy = weatherHash(i, 307) * wrapH;
      const sway = Math.sin(animTick * freq + ph) * amp + Math.cos(animTick * freq * 0.57 + ph * 1.9) * (amp * 0.34);
      const sx = -padX + (((ox + vx * animTick + sway) % wrapW) + wrapW) % wrapW;
      const sy = -padY + (((oy + vy * animTick) % wrapH) + wrapH) % wrapH;
      const baseA = tier === 2
        ? 0.82 + weatherHash(i, 308) * 0.14
        : (tier === 1 ? 0.66 + weatherHash(i, 308) * 0.20 : 0.42 + weatherHash(i, 308) * 0.20);
      const tw = 0.84 + 0.16 * Math.sin(animTick * 0.08 + ph);
      drawPixelSnowflake(ctx, sx, sy, tier, baseA * tw, coreRgb, edgeRgb);
    }
  }

  function skyState(weather, hourOverride) {
    const tz = weather?.timezone || '';
    const tInfo = typeof hourOverride === 'number'
      ? { hour: hourOverride, minute: 0 }
      : localTimeForTimezone(tz);
    const hFloat = tInfo.hour + tInfo.minute / 60;
    const cond = String(weather?.condition || '').toLowerCase();
    const isRain = Boolean(weather?.is_rain || cond === 'rain' || cond === 'storm');
    const isSnow = Boolean(weather?.is_snow || cond === 'snow');
    const isCloudy = ['cloudy', 'overcast', 'fog'].includes(cond);
    const intensity = resolveWeatherIntensity(weather);

    if (hFloat >= 19.0 || hFloat < 6.0) {
      return {
        bucket: 'night',
        label: '夜晚',
        tint: isSnow
          ? (intensity === 'heavy' ? 'rgba(28, 42, 74, 0.36)' : 'rgba(22, 34, 64, 0.34)')
          : (isRain && intensity === 'heavy' ? 'rgba(10, 18, 44, 0.48)' : 'rgba(14, 22, 50, 0.42)'),
        skyTop: isRain ? '#111827' : '#131f3d',
        skyBot: isRain ? '#1e293b' : '#243a68',
        lightOn: true,
        lampAlpha: 0.42,
        stars: !isRain && !isSnow && !isCloudy,
        sunbeams: false,
      };
    }
    if (hFloat >= 16.5) {
      return {
        bucket: 'dusk',
        label: '傍晚',
        tint: isRain
          ? (intensity === 'heavy' ? 'rgba(48, 60, 84, 0.28)' : (intensity === 'light' ? 'rgba(72, 82, 102, 0.17)' : 'rgba(64, 72, 92, 0.22)'))
          : 'rgba(218, 114, 58, 0.20)',
        skyTop: isRain ? '#525f75' : '#bf6a52',
        skyBot: isRain ? '#748299' : '#f2aa6b',
        lightOn: true,
        lampAlpha: 0.28,
        stars: false,
        sunbeams: false,
      };
    }
    if (hFloat < 8.5) {
      return {
        bucket: 'dawn',
        label: '清晨',
        tint: isRain
          ? (intensity === 'heavy' ? 'rgba(54, 74, 100, 0.20)' : 'rgba(130, 146, 168, 0.14)')
          : 'rgba(244, 174, 138, 0.13)',
        skyTop: isRain ? '#697b91' : '#8cb3d9',
        skyBot: isRain ? '#8c9eb3' : '#f7cda8',
        lightOn: isRain || isSnow,
        lampAlpha: 0.16,
        stars: false,
        sunbeams: !isRain && !isSnow && !isCloudy,
      };
    }
    return {
      bucket: 'day',
      label: '白昼',
      tint: isRain
        ? (intensity === 'heavy' ? 'rgba(48, 68, 96, 0.22)' : (intensity === 'light' ? 'rgba(74, 98, 124, 0.10)' : 'rgba(64, 88, 116, 0.15)'))
        : (isSnow
          ? (intensity === 'heavy' ? 'rgba(196, 222, 246, 0.21)' : (intensity === 'light' ? 'rgba(210, 232, 250, 0.08)' : 'rgba(205, 228, 248, 0.14)'))
          : ''),
      skyTop: isRain ? '#637a91' : (isSnow ? '#9db6cc' : '#65b8ea'),
      skyBot: isRain ? '#8ca2b8' : (isSnow ? '#d8e6f2' : '#bce6fa'),
      lightOn: isRain,
      lampAlpha: isRain ? (intensity === 'heavy' ? 0.26 : 0.20) : 0.0,
      stars: false,
      sunbeams: !isRain && !isSnow && !isCloudy,
    };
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

  function drawWarmLightHalo(ctx, cx, cy, radius, alpha, innerColor) {
    if (alpha <= 0.01) return;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const grad = ctx.createRadialGradient(cx, cy, 2, cx, cy, radius);
    grad.addColorStop(0, innerColor || `rgba(255, 214, 130, ${alpha.toFixed(3)})`);
    grad.addColorStop(0.5, `rgba(255, 180, 92, ${(alpha * 0.45).toFixed(3)})`);
    grad.addColorStop(1, 'rgba(255, 160, 60, 0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  function drawShelfGiftIcon(ctx, iconId, pxX, pxY, interiorsImg) {
    if (iconId === 'cake' && interiorsImg?.complete) {
      ctx.drawImage(interiorsImg, 11 * 16, 14 * 16, 16, 16, pxX - 2, pxY - 2, 14, 14);
      return;
    }
    if (iconId === 'globe' && interiorsImg?.complete) {
      ctx.drawImage(interiorsImg, 12 * 16, 66 * 16, 16, 24, pxX - 1, pxY - 4, 12, 16);
      return;
    }
    if (iconId === 'plant' && interiorsImg?.complete) {
      ctx.drawImage(interiorsImg, 12 * 16, 45 * 16, 16, 16, pxX - 2, pxY - 2, 14, 14);
      return;
    }
    const palette = {
      soda: ['#38bdf8', '#e0f2fe'],
      coffee: ['#92400e', '#fde68a'],
      candle: ['#f59e0b', '#fef3c7'],
      whale: ['#5bb5cf', '#f8fafc'],
      vinyl: ['#1e293b', '#ec4899'],
    };
    const [main, hi] = palette[iconId] || ['#5bb5cf', '#fef3c7'];
    px(ctx, pxX, pxY, 10, 10, '#2c221d');
    px(ctx, pxX + 1, pxY + 1, 8, 8, main);
    px(ctx, pxX + 2, pxY + 2, 3, 3, hi);
  }

  function drawPixelModProp(ctx, wx, wy, tag, colorHex) {
    const col = colorHex || '#e59247';
    px(ctx, wx - 6, wy - 4, 12, 4, 'rgba(0,0,0,0.22)');
    if (tag === 'pet_cat' || tag === 'pet_dog') {
      px(ctx, wx - 6, wy - 12, 12, 9, col);
      px(ctx, wx - 5, wy - 15, 3, 3, col);
      px(ctx, wx + 2, wy - 15, 3, 3, col);
      px(ctx, wx - 3, wy - 9, 2, 2, '#1e1b18');
      px(ctx, wx + 1, wy - 9, 2, 2, '#1e1b18');
      return;
    }
    px(ctx, wx - 6, wy - 12, 12, 10, '#3b2b22');
    px(ctx, wx - 5, wy - 11, 10, 8, col);
    px(ctx, wx - 3, wy - 9, 6, 3, '#fffbeb');
  }

  function drawSpeechBubble(ctx, anchorX, anchorY, text, worldW) {
    const clean = String(text || '').replace(/\s+/g, ' ').trim();
    if (!clean) return;
    ctx.save();
    ctx.font = 'bold 8.5px "Segoe UI", "Microsoft YaHei", sans-serif';
    const maxLineW = 162;
    const maxLines = 3;
    const lines = [];
    let cur = '';
    for (let i = 0; i < clean.length; i += 1) {
      const ch = clean[i];
      const next = cur + ch;
      if (cur && ctx.measureText(next).width > maxLineW) {
        lines.push(cur);
        cur = ch;
        if (lines.length >= maxLines) break;
      } else {
        cur = next;
      }
    }
    if (cur && lines.length < maxLines) {
      lines.push(cur);
    } else if (lines.length === maxLines) {
      const consumed = lines.reduce((sum, l) => sum + l.length, 0);
      if (consumed < clean.length) {
        const last = lines[maxLines - 1];
        lines[maxLines - 1] = last.length > 1 ? `${last.slice(0, -1)}…` : `${last}…`;
      }
    }
    if (!lines.length) {
      ctx.restore();
      return;
    }

    let widest = 0;
    for (const line of lines) {
      const w = Math.ceil(ctx.measureText(line).width);
      if (w > widest) widest = w;
    }
    const padX = 6;
    const padY = 4;
    const lineH = 10.5;
    const boxW = Math.min(180, Math.max(46, widest + padX * 2));
    const boxH = Math.ceil(lines.length * lineH + padY * 2);
    const bx = Math.max(4, Math.min(worldW - boxW - 4, Math.round(anchorX - boxW / 2)));
    const by = Math.max(4, Math.round(anchorY - 30 - boxH));

    px(ctx, bx - 1, by, boxW + 2, boxH, '#2c221d');
    px(ctx, bx, by - 1, boxW, boxH + 2, '#2c221d');
    px(ctx, bx, by, boxW, boxH, '#fffdf7');
    px(ctx, bx, by + boxH - 2, boxW, 2, '#eadbc2');
    const tailX = Math.max(bx + 6, Math.min(bx + boxW - 10, Math.round(anchorX - 2)));
    px(ctx, tailX, by + boxH, 4, 3, '#fffdf7');
    px(ctx, tailX - 1, by + boxH, 1, 3, '#2c221d');
    px(ctx, tailX + 4, by + boxH, 1, 3, '#2c221d');

    ctx.fillStyle = '#2b211a';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let i = 0; i < lines.length; i += 1) {
      const ly = by + padY + lineH * (i + 0.5);
      ctx.fillText(lines[i], bx + boxW / 2, ly);
    }
    ctx.restore();
  }

  function drawNametag(ctx, x, y, label, bg) {
    ctx.save();
    ctx.font = '600 6.5px "Segoe UI", "Microsoft YaHei", sans-serif';
    const tw = Math.ceil(ctx.measureText(label).width);
    const w = tw + 7;
    const h = 9.5;
    const bx = Math.round(x - w / 2);
    const by = Math.round(y + 5);
    ctx.fillStyle = bg || 'rgba(18, 22, 30, 0.72)';
    ctx.fillRect(bx, by, w, h);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
    ctx.lineWidth = 0.5;
    ctx.strokeRect(bx + 0.25, by + 0.25, w - 0.5, h - 0.5);
    ctx.fillStyle = '#f8fafc';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, bx + w / 2, by + h / 2 + 0.3);
    ctx.restore();
  }

  function resolveWindowBackdropVariant(weather, sky) {
    const cond = String(weather?.condition || '').toLowerCase();
    const isSnow = Boolean(weather?.is_snow || cond === 'snow');
    if (isSnow) return 'snow';
    const isRain = Boolean(weather?.is_rain || cond === 'rain' || cond === 'storm');
    const bucket = sky?.bucket || 'day';
    if (isRain) return bucket === 'night' ? 'night_rain' : 'rain';
    const isCloudy = ['cloudy', 'overcast', 'fog'].includes(cond);
    if (bucket === 'night') return isCloudy ? 'night_rain' : 'night_clear';
    if (isCloudy) return 'cloudy';
    if (bucket === 'dawn') return 'dawn';
    if (bucket === 'dusk') return 'dusk';
    return 'day_clear';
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
        { id: 'sofa', sprite: 'sofa', file: 'assets/town/hd/layers/home/sofa.png', x: 207.5, y: 288.0, w: 167.5, h: 76.0, footY: 355.0 },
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
  };

  function createRenderer() {
    const assets = {};
    let assetsVersion = 0;
    const surfaceMarks = [];
    const lastMarkPos = new Map();

    function drawPixelEllipseRing(ctx, cx, cy, rx, ry, color) {
      const steps = Math.max(12, Math.round((rx + ry) * 2.4));
      ctx.fillStyle = color;
      let prevX = null;
      let prevY = null;
      for (let i = 0; i < steps; i += 1) {
        const ang = (i / steps) * Math.PI * 2;
        const px0 = Math.round(cx + Math.cos(ang) * rx);
        const py0 = Math.round(cy + Math.sin(ang) * ry);
        if (px0 !== prevX || py0 !== prevY) {
          ctx.fillRect(px0, py0, 1, 1);
          prevX = px0;
          prevY = py0;
        }
      }
    }

    function recordActorSurfaceMark(sceneId, actorKey, actor, surface, nowMs, st) {
      if (!actor || !actor.moving) return;
      let markKind = '';
      let markIntensity = 'moderate';
      if (surface === 'sand' || surface === 'shallow_water' || surface === 'deep_water') {
        markKind = surface;
      } else if (surface === 'land' && OUTDOOR_WEATHER_SCENES.has(sceneId) && st?.weather) {
        const w = st.weather;
        const cond = String(w.condition || '').toLowerCase();
        const isSnow = Boolean(w.is_snow || cond === 'snow');
        const isRain = Boolean(w.is_rain || cond === 'rain' || cond === 'storm');
        const intensity = resolveWeatherIntensity(w);
        if (isSnow && (intensity === 'moderate' || intensity === 'heavy')) {
          markKind = 'snow_step';
          markIntensity = intensity;
        } else if (isRain && (intensity === 'moderate' || intensity === 'heavy') && isPointInActivePuddle(sceneId, actor.x, actor.y, intensity, st)) {
          markKind = 'puddle_splash';
          markIntensity = intensity;
        }
      }
      if (!markKind) return;

      const key = `${sceneId}:${actorKey}`;
      const prev = lastMarkPos.get(key);
      const minDist = markKind === 'deep_water'
        ? 8.0
        : (markKind === 'shallow_water' ? 6.8 : (markKind === 'puddle_splash' ? 7.5 : (markKind === 'snow_step' ? 6.6 : 6.2)));
      if (prev && Math.hypot(actor.x - prev.x, actor.y - prev.y) < minDist) return;
      const side = prev ? -prev.side : 1;
      lastMarkPos.set(key, { x: actor.x, y: actor.y, side });
      const facing = actor.facing || 'down';
      let ox = 0;
      let oy = 0;
      if (markKind === 'sand' || markKind === 'snow_step') {
        if (facing === 'left' || facing === 'right') oy = side * 1.8;
        else ox = side * 2.1;
      }
      surfaceMarks.push({
        sceneId,
        kind: markKind,
        intensity: markIntensity,
        x: actor.x + ox,
        y: actor.y + oy,
        bornAt: nowMs,
      });
      if (surfaceMarks.length > 84) surfaceMarks.splice(0, surfaceMarks.length - 84);
    }

    function drawSurfaceMarks(ctx, sceneId, nowMs) {
      for (let i = surfaceMarks.length - 1; i >= 0; i -= 1) {
        const m = surfaceMarks[i];
        const ttl = m.kind === 'deep_water'
          ? 1050
          : (m.kind === 'shallow_water' ? 800 : (m.kind === 'puddle_splash' ? 540 : (m.kind === 'snow_step' ? 3200 : 2400)));
        const age = nowMs - m.bornAt;
        if (age > ttl) {
          surfaceMarks.splice(i, 1);
          continue;
        }
        if (m.sceneId !== sceneId) continue;
        const t = Math.max(0, Math.min(1, age / ttl));
        const fade = 1 - t;
        if (m.kind === 'sand') {
          const a = (0.36 * fade * fade).toFixed(2);
          px(ctx, Math.round(m.x - 1), Math.round(m.y - 1), 2, 1.5, `rgba(128, 84, 42, ${a})`);
          px(ctx, Math.round(m.x), Math.round(m.y), 1.5, 1, `rgba(98, 62, 28, ${(0.28 * fade * fade).toFixed(2)})`);
        } else if (m.kind === 'snow_step') {
          const mul = m.intensity === 'heavy' ? 1.0 : 0.62;
          const a = (0.56 * fade * fade * mul).toFixed(2);
          const hi = (0.40 * fade * fade * mul).toFixed(2);
          px(ctx, Math.round(m.x - 1), Math.round(m.y - 1), 2, 1.5, `rgba(124, 156, 194, ${a})`);
          px(ctx, Math.round(m.x - 1), Math.round(m.y + 0.5), 2, 0.8, `rgba(246, 252, 255, ${hi})`);
        } else if (m.kind === 'puddle_splash') {
          const isHeavy = m.intensity === 'heavy';
          const rx = 2.4 + t * (isHeavy ? 6.8 : 4.8);
          const ry = rx * 0.44;
          drawPixelEllipseRing(ctx, m.x, m.y - 0.5, rx, ry, `rgba(228, 248, 255, ${(0.72 * fade).toFixed(2)})`);
          const nDrops = isHeavy ? 5 : 3;
          for (let k = 0; k < nDrops; k += 1) {
            const ang = -Math.PI * (0.14 + 0.72 * (k / Math.max(1, nDrops - 1)));
            const dist = 2 + t * (isHeavy ? 7.5 : 5.2);
            const dx = Math.round(m.x + Math.cos(ang) * dist);
            const dy = Math.round(m.y - 1 + Math.sin(ang) * dist * 0.72 - Math.sin(t * Math.PI) * 3.0);
            px(ctx, dx, dy, 1, 1, `rgba(224, 246, 255, ${(0.88 * fade).toFixed(2)})`);
          }
        } else if (m.kind === 'shallow_water') {
          const rx = 3.2 + t * 5.2;
          const ry = rx * 0.42;
          const a = (0.50 * fade).toFixed(2);
          drawPixelEllipseRing(ctx, m.x, m.y - 1, rx, ry, `rgba(232, 250, 255, ${a})`);
        } else {
          const rx = 4.5 + t * 8.5;
          const ry = rx * 0.45;
          const a = (0.60 * fade).toFixed(2);
          drawPixelEllipseRing(ctx, m.x, m.y - 4, rx, ry, `rgba(224, 248, 255, ${a})`);
        }
      }
    }

    const pendingAssets = new Set();
    let assetLoadedListener = null;

    function loadAsset(key, relPath) {
      if (typeof Image === 'undefined' || !key || !relPath) return;
      if (assets[key] || pendingAssets.has(key)) return;
      pendingAssets.add(key);
      const img = new Image();
      img.onload = () => {
        pendingAssets.delete(key);
        assets[key] = img;
        assetsVersion += 1;
        if (typeof assetLoadedListener === 'function') {
          try { assetLoadedListener(key); } catch { /* ignore */ }
        }
      };
      img.onerror = () => {
        pendingAssets.delete(key);
      };
      img.src = relPath;
    }

    function onAssetLoaded(cb) {
      assetLoadedListener = typeof cb === 'function' ? cb : null;
    }

    const skinImages = Object.create(null);
    const skinMeta = Object.create(null);

    function setSkinOverrides(overridesMap) {
      const next = overridesMap && typeof overridesMap === 'object' ? overridesMap : {};
      for (const oldKey of Object.keys(skinImages)) {
        if (!next[oldKey]) {
          try {
            skinImages[oldKey].onload = null;
            skinImages[oldKey].onerror = null;
            skinImages[oldKey].src = '';
          } catch { /* ignore */ }
          delete skinImages[oldKey];
          delete skinMeta[oldKey];
        }
      }
      for (const oldKey of Object.keys(skinMeta)) {
        if (!next[oldKey]) delete skinMeta[oldKey];
      }
      for (const [slotKey, entry] of Object.entries(next)) {
        if (!entry || typeof entry !== 'object' || typeof entry.dataUrl !== 'string' || !entry.dataUrl) continue;
        const prevMeta = skinMeta[slotKey];
        skinMeta[slotKey] = {
          scale: Math.max(0.5, Math.min(2.0, Number(entry.scale) || 1.0)),
          offsetY: Math.max(-32, Math.min(32, Math.round(Number(entry.offsetY) || 0))),
          mode: entry.mode === 'single' || entry.mode === 'sheet' ? entry.mode : 'auto',
          updatedAt: Number(entry.updatedAt) || 0,
          dataUrl: entry.dataUrl,
        };
        if (prevMeta && prevMeta.dataUrl === entry.dataUrl && skinImages[slotKey]?.complete) {
          continue;
        }
        if (typeof Image === 'undefined') continue;
        const img = new Image();
        img.onload = () => {
          if (skinMeta[slotKey]?.dataUrl !== entry.dataUrl) return;
          skinImages[slotKey] = img;
          assetsVersion += 1;
          if (typeof assetLoadedListener === 'function') {
            try { assetLoadedListener(`skin:${slotKey}`); } catch { /* ignore */ }
          }
        };
        img.src = entry.dataUrl;
      }
      assetsVersion += 1;
      if (typeof assetLoadedListener === 'function') {
        try { assetLoadedListener('skins'); } catch { /* ignore */ }
      }
    }

    function getSkinOverride(slotKey) {
      const img = skinImages[slotKey];
      const meta = skinMeta[slotKey];
      if (!img || !meta || !img.complete || img.naturalWidth <= 0 || img.naturalHeight <= 0) return null;
      return { img, meta };
    }

    function isActorSheetSkin(img, meta) {
      if (!img || !meta) return false;
      if (meta.mode === 'sheet') return true;
      if (meta.mode === 'single') return false;
      return (img.naturalWidth === 128 && img.naturalHeight === 64)
        || (img.naturalWidth === 256 && img.naturalHeight === 128);
    }

    function evictAssetKey(key) {
      pendingAssets.delete(key);
      const img = assets[key];
      if (img && typeof img === 'object') {
        try {
          img.onload = null;
          img.onerror = null;
          img.src = '';
        } catch { /* ignore */ }
      }
      delete assets[key];
    }

    const base = 'assets/town/limezu/';
    let coreSpritesLoaded = false;
    function ensureCoreSprites() {
      if (coreSpritesLoaded) return;
      coreSpritesLoaded = true;
      loadAsset('roomBuilder', `${base}room_builder_16x16.png`);
      loadAsset('interiors', `${base}interiors_16x16.png`);
      loadAsset('serene', `${base}serene_village_16x16.png`);
      loadAsset('campfire', `${base}campfire_16x16.png`);
      loadAsset('waterWaves', `${base}water_waves_16x16.png`);
      loadAsset('whaleCustom', `${base}whale_custom_sheet.png`);
      loadAsset('lanternVisitor', `${base}lantern_visitor_sheet.png`);
      loadAsset('claudeCustom', `${base}claude_custom_sheet.png`);
      loadAsset('qwenCustom', `${base}qwen_custom_sheet.png`);
      loadAsset('grokCustom', `${base}grok_custom_sheet.png`);
      loadAsset('propLantern', `${base}prop_lantern.png`);
      loadAsset('propClaudeBook', `${base}prop_claude_book.png`);
      loadAsset('propQwenFan', `${base}prop_qwen_fan.png`);
      loadAsset('propGrokAxe', `${base}prop_grok_axe.png`);
    }

    // Legacy whole-scene *_hd.png fallbacks are NO LONGER eagerly preloaded (saves ~45 MB RAM on startup!)
    const LEGACY_HD_PATHS = {
      home: ['hdHome', 'assets/town/hd/home_hd.png'],
      town: ['hdTown', 'assets/town/hd/town_hd.png'],
      sandbox: ['hdSandbox', 'assets/town/hd/sandbox_hd.png'],
      west_peninsula: ['hdWest', 'assets/town/hd/west_hd.png'],
      teashop: ['hdTeashop', 'assets/town/hd/teashop_hd.png'],
      library: ['hdLibrary', 'assets/town/hd/library_hd.png'],
    };

    function getHdSceneImage(sceneId) {
      const entry = LEGACY_HD_PATHS[sceneId];
      if (!entry) return null;
      const [key, relPath] = entry;
      if (!assets[key]) loadAsset(key, relPath);
      const img = assets[key];
      return img && img.complete && img.naturalWidth > 0 ? img : null;
    }

    const SANDBOX_TILE_ASSETS = [
      ['sbTile:dirt', 'assets/town/hd/layers/sandbox/tiles/dirt.png'],
      ['sbTile:cobble', 'assets/town/hd/layers/sandbox/tiles/cobble.png'],
      ['sbTile:wood', 'assets/town/hd/layers/sandbox/tiles/wood.png'],
      ['sbTile:wood_v', 'assets/town/hd/layers/sandbox/tiles/wood_v.png'],
      ['sbTile:pond', 'assets/town/hd/layers/sandbox/tiles/pond.png'],
      ['sbTile:flower', 'assets/town/hd/layers/props/wildflower_tuft.png'],
      ['sbFence:wood', 'assets/town/hd/layers/props/low_fence.png'],
      ['sbFence:hedge', 'assets/town/hd/layers/props/blossom_shrub.png'],
    ];

    function ensurePropSnowOverlay(fileRel) {
      if (!fileRel || snowStemSkipped(fileRel)) return;
      const key = snowOverlayKey(fileRel);
      if (!key) return;
      loadAsset(`propSnowLight:${key}`, `assets/town/hd/layers/weather_snow/light/${key}`);
      loadAsset(`propSnowHeavy:${key}`, `assets/town/hd/layers/weather_snow/heavy/${key}`);
    }

    // On-demand per-scene loader: only decodes textures for the active scene(s) & active weather!
    function ensureSceneAssets(sceneId, opts = {}) {
      ensureCoreSprites();
      const cfg = SCENE_LAYER_CONFIGS[sceneId];
      const snowActive = Boolean(opts.snowActive);
      const activeWinVar = String(opts.windowVariant || 'day_clear');
      if (cfg) {
        if (cfg.ground) loadAsset(`layerGround:${sceneId}`, cfg.ground);
        if (snowActive && OUTDOOR_WEATHER_SCENES.has(sceneId)) {
          loadAsset(`layerSnowGround:${sceneId}`, `assets/town/hd/layers/${sceneId}/weather_snow_ground.png`);
        }
        if (cfg.windowBackdrop?.variants) {
          const variants = cfg.windowBackdrop.variants;
          if (variants.day_clear) loadAsset(`layerWin:${sceneId}:day_clear`, variants.day_clear);
          if (activeWinVar && variants[activeWinVar]) {
            loadAsset(`layerWin:${sceneId}:${activeWinVar}`, variants[activeWinVar]);
          }
        }
        for (const prop of cfg.props || []) {
          if (prop.file) {
            loadAsset(`layerProp:${prop.file}`, prop.file);
            if (snowActive && OUTDOOR_WEATHER_SCENES.has(sceneId)) {
              ensurePropSnowOverlay(prop.file);
            }
          }
        }
      }
      if (sceneId === 'sandbox') {
        for (const [k, p] of SANDBOX_TILE_ASSETS) loadAsset(k, p);
        for (const [bpKey, bpCfg] of Object.entries(SANDBOX_BLUEPRINTS)) {
          if (bpCfg.file) {
            loadAsset(`sbBp:${bpKey}`, bpCfg.file);
            if (snowActive) ensurePropSnowOverlay(bpCfg.file);
          }
          if (bpCfg.sideFile) {
            loadAsset(`sbBpSide:${bpKey}`, bpCfg.sideFile);
            if (snowActive) ensurePropSnowOverlay(bpCfg.sideFile);
          }
          if (bpCfg.backFile) {
            loadAsset(`sbBpBack:${bpKey}`, bpCfg.backFile);
            if (snowActive) ensurePropSnowOverlay(bpCfg.backFile);
          }
        }
      }
    }

    // Release textures & offscreen caches for scenes no longer displayed (cuts ~80-120 MB RAM!)
    function releaseUnusedAssets(keepSceneIds = [], opts = {}) {
      const keepScenes = new Set(Array.isArray(keepSceneIds) ? keepSceneIds.filter(Boolean) : []);
      const keepSnow = Boolean(opts.keepSnow);
      const keepPropFiles = new Set();
      const keepSnowKeys = new Set();

      for (const sid of keepScenes) {
        const cfg = SCENE_LAYER_CONFIGS[sid];
        if (!cfg) continue;
        for (const prop of cfg.props || []) {
          if (!prop.file) continue;
          keepPropFiles.add(prop.file);
          if (keepSnow && OUTDOOR_WEATHER_SCENES.has(sid) && !snowStemSkipped(prop.file)) {
            keepSnowKeys.add(snowOverlayKey(prop.file));
          }
        }
        if (sid === 'sandbox' && keepSnow) {
          for (const bpCfg of Object.values(SANDBOX_BLUEPRINTS)) {
            for (const f of [bpCfg.file, bpCfg.sideFile, bpCfg.backFile]) {
              if (f && !snowStemSkipped(f)) keepSnowKeys.add(snowOverlayKey(f));
            }
          }
        }
      }

      for (const key of Object.keys(assets)) {
        if (key.startsWith('layerGround:')) {
          const sid = key.slice('layerGround:'.length);
          if (!keepScenes.has(sid)) evictAssetKey(key);
        } else if (key.startsWith('layerSnowGround:')) {
          const sid = key.slice('layerSnowGround:'.length);
          if (!keepSnow || !keepScenes.has(sid)) evictAssetKey(key);
        } else if (key.startsWith('layerWin:')) {
          const sid = key.split(':')[1] || '';
          if (!keepScenes.has(sid)) evictAssetKey(key);
        } else if (key.startsWith('layerProp:')) {
          const fileRel = key.slice('layerProp:'.length);
          if (!keepPropFiles.has(fileRel)) evictAssetKey(key);
        } else if (key.startsWith('propSnowLight:') || key.startsWith('propSnowHeavy:')) {
          const skey = key.slice(key.indexOf(':') + 1);
          if (!keepSnow || !keepSnowKeys.has(skey)) evictAssetKey(key);
        } else if (key.startsWith('sbBp') || key.startsWith('sbTile:') || key.startsWith('sbFence:')) {
          if (!keepScenes.has('sandbox')) evictAssetKey(key);
        } else if (key.startsWith('hd') && key.length > 2) {
          evictAssetKey(key);
        }
      }

      for (const sid of Object.keys(bgCache)) {
        if (!keepScenes.has(sid) && bgCache[sid]?.canvas) {
          bgCache[sid].canvas.width = 1;
          bgCache[sid].canvas.height = 1;
          bgCache[sid].canvas = null;
          bgCache[sid].key = '';
        }
      }
      if (!keepScenes.has('town') && waterfallStripCache.canvas) {
        waterfallStripCache.canvas.width = 1;
        waterfallStripCache.canvas.height = 1;
        waterfallStripCache = { src: null, canvas: null };
      }
      if (keepScenes.size === 0) {
        for (const sheetKey of ['roomBuilder', 'interiors', 'serene', 'campfire', 'waterWaves']) {
          evictAssetKey(sheetKey);
        }
        coreSpritesLoaded = false;
      }
    }

    function drawSnowOverlayOnSprite(targetCtx, fileRel, dx, dy, dw, dh, snowIntensity) {
      if (!snowIntensity || !fileRel || snowStemSkipped(fileRel)) return;
      ensurePropSnowOverlay(fileRel);
      const key = snowOverlayKey(fileRel);
      const lightImg = assets[`propSnowLight:${key}`];
      const heavyImg = assets[`propSnowHeavy:${key}`];
      const lightOk = Boolean(lightImg && lightImg.complete && lightImg.naturalWidth > 0);
      const heavyOk = Boolean(heavyImg && heavyImg.complete && heavyImg.naturalWidth > 0);
      if (!lightOk && !heavyOk) return;
      targetCtx.save();
      targetCtx.imageSmoothingEnabled = false;
      if (snowIntensity === 'light') {
        if (lightOk) {
          targetCtx.globalAlpha = 0.88;
          targetCtx.drawImage(lightImg, dx, dy, dw, dh);
        }
      } else if (snowIntensity === 'moderate') {
        if (lightOk) {
          targetCtx.globalAlpha = 1.0;
          targetCtx.drawImage(lightImg, dx, dy, dw, dh);
        }
        if (heavyOk) {
          targetCtx.globalAlpha = 0.52;
          targetCtx.drawImage(heavyImg, dx, dy, dw, dh);
        }
      } else if (heavyOk) {
        targetCtx.globalAlpha = 1.0;
        targetCtx.drawImage(heavyImg, dx, dy, dw, dh);
      } else if (lightOk) {
        targetCtx.globalAlpha = 1.0;
        targetCtx.drawImage(lightImg, dx, dy, dw, dh);
      }
      targetCtx.restore();
    }

    function getLayeredSceneData(sceneId, opts = {}) {
      const cfg = SCENE_LAYER_CONFIGS[sceneId];
      if (!cfg) return null;
      ensureSceneAssets(sceneId, opts);
      const groundImg = assets[`layerGround:${sceneId}`];
      if (!groundImg || !groundImg.complete || groundImg.naturalWidth <= 0) return null;
      let windowBackdrop = null;
      if (cfg.windowBackdrop?.variants) {
        const resolvedVariants = {};
        for (const vKey of Object.keys(cfg.windowBackdrop.variants)) {
          const wImg = assets[`layerWin:${sceneId}:${vKey}`];
          if (wImg && wImg.complete && wImg.naturalWidth > 0) {
            resolvedVariants[vKey] = wImg;
          }
        }
        if (resolvedVariants.day_clear || Object.keys(resolvedVariants).length > 0) {
          windowBackdrop = {
            x: cfg.windowBackdrop.x,
            y: cfg.windowBackdrop.y,
            w: cfg.windowBackdrop.w,
            h: cfg.windowBackdrop.h,
            variants: resolvedVariants,
          };
        }
      }
      const resolvedProps = [];
      for (const prop of cfg.props || []) {
        const img = assets[`layerProp:${prop.file}`];
        if (!img || !img.complete || img.naturalWidth <= 0) return null;
        resolvedProps.push({
          ...prop,
          img,
        });
      }
      return { groundImg, windowBackdrop, props: resolvedProps };
    }

    function drawLayeredGround(targetCtx, layered, worldW, worldH, sky, st, animTick, sceneId = '') {
      if (!layered) return;
      const wb = layered.windowBackdrop;
      if (wb) {
        const weather = st?.weather || {};
        const variant = resolveWindowBackdropVariant(weather, sky);
        if (sceneId && SCENE_LAYER_CONFIGS[sceneId]?.windowBackdrop?.variants?.[variant]) {
          loadAsset(`layerWin:${sceneId}:${variant}`, SCENE_LAYER_CONFIGS[sceneId].windowBackdrop.variants[variant]);
        }
        const winImg = wb.variants[variant] || wb.variants.day_clear || Object.values(wb.variants)[0];
        const isRain = Boolean(weather.is_rain || weather.condition === 'rain' || weather.condition === 'storm');
        const isSnow = Boolean(weather.is_snow || weather.condition === 'snow');
        targetCtx.save();
        targetCtx.imageSmoothingEnabled = false;
        targetCtx.beginPath();
        targetCtx.rect(wb.x, wb.y, wb.w, wb.h);
        targetCtx.clip();
        if (winImg) {
          targetCtx.drawImage(winImg, wb.x, wb.y, wb.w, wb.h);
        }
        // Live animated sky/sea weather particles drawn BEHIND the transparent glass cutout (masked cleanly by wood mullions & curtains!)
        const isWideBay = wb.w >= 120;
        if (variant === 'night_clear') {
          const twinkle = animTick % 18 < 9;
          if (isWideBay) {
            px(targetCtx, wb.x + 34, wb.y + 17, 1, 1, twinkle ? '#fef9c3' : '#93c5fd');
            px(targetCtx, wb.x + 66, wb.y + 9, 1.5, 1.5, twinkle ? '#bfdbfe' : '#fef08a');
            px(targetCtx, wb.x + 105, wb.y + 9, 1.5, 1.5, twinkle ? '#fef08a' : '#cbd5e1');
            px(targetCtx, wb.x + 143, wb.y + 18, 1, 1, twinkle ? '#cbd5e1' : '#fef9c3');
            // Shimmering moonlight glints on the sea below the crescent moon
            for (let m = 0; m < 4; m += 1) {
              const phase = (animTick + m * 7) % 20;
              if (phase < 10) {
                const mx = wb.x + 84 + ((m * 5 + (phase > 5 ? 2 : 0)) % 14);
                const my = wb.y + 46 + m * 7;
                px(targetCtx, mx, my, 4, 1, 'rgba(254, 249, 195, 0.72)');
              }
            }
          } else {
            px(targetCtx, wb.x + Math.round(wb.w * 0.16), wb.y + Math.round(wb.h * 0.22), 1, 1, twinkle ? '#fef9c3' : '#93c5fd');
            px(targetCtx, wb.x + Math.round(wb.w * 0.36), wb.y + Math.round(wb.h * 0.16), 1.5, 1.5, twinkle ? '#bfdbfe' : '#fef08a');
            px(targetCtx, wb.x + Math.round(wb.w * 0.84), wb.y + Math.round(wb.h * 0.26), 1, 1, twinkle ? '#fef08a' : '#cbd5e1');
          }
        } else if (isWideBay && (variant === 'day_clear' || variant === 'dawn' || variant === 'dusk')) {
          const glintCol = variant === 'dusk'
            ? 'rgba(253, 186, 116, 0.65)'
            : (variant === 'dawn' ? 'rgba(254, 215, 170, 0.65)' : 'rgba(255, 255, 255, 0.62)');
          for (let g = 0; g < 5; g += 1) {
            const phase = (animTick + g * 9) % 24;
            if (phase < 10) {
              const gx = wb.x + 28 + ((g * 33 + Math.floor(animTick / 16) * 7) % 130);
              const gy = wb.y + 48 + (g % 4) * 7;
              px(targetCtx, gx, gy, 3, 1, glintCol);
            }
          }
        }
        if (isSnow || isRain) {
          drawWindowWeatherParticles(targetCtx, wb.x, wb.y, wb.w, wb.h, animTick, {
            isSnow,
            isRain,
            isNight: variant === 'night_rain' || sky?.bucket === 'night',
            intensity: resolveWeatherIntensity(weather),
          });
        }
        targetCtx.restore();
      }
      targetCtx.save();
      targetCtx.imageSmoothingEnabled = false;
      targetCtx.drawImage(layered.groundImg, 0, 0, worldW, worldH);
      if (sceneId && OUTDOOR_WEATHER_SCENES.has(sceneId) && st?.weather) {
        const w = st.weather;
        const cond = String(w.condition || '').toLowerCase();
        const isSnow = Boolean(w.is_snow || cond === 'snow');
        const isRain = Boolean(w.is_rain || cond === 'rain' || cond === 'storm');
        const intensity = resolveWeatherIntensity(w);
        if (isSnow && intensity) {
          loadAsset(`layerSnowGround:${sceneId}`, `assets/town/hd/layers/${sceneId}/weather_snow_ground.png`);
          const snowGround = assets[`layerSnowGround:${sceneId}`];
          if (snowGround && snowGround.complete && snowGround.naturalWidth > 0) {
            targetCtx.imageSmoothingEnabled = true;
            targetCtx.globalAlpha = intensity === 'heavy' ? 1.0 : (intensity === 'moderate' ? 0.68 : 0.30);
            targetCtx.drawImage(snowGround, 0, 0, worldW, worldH);
            targetCtx.globalAlpha = 1.0;
            targetCtx.imageSmoothingEnabled = false;
          }
        } else if (isRain && intensity) {
          const dampAlpha = intensity === 'heavy' ? 0.16 : (intensity === 'moderate' ? 0.10 : 0.04);
          targetCtx.fillStyle = `rgba(16, 28, 46, ${dampAlpha})`;
          targetCtx.fillRect(0, 0, worldW, worldH);
        }
      }
      targetCtx.restore();
    }

    function drawOutdoorRainPuddles(ctx, sceneId, sky, st, animTick) {
      if (!OUTDOOR_WEATHER_SCENES.has(sceneId) || !st?.weather) return;
      const w = st.weather;
      const cond = String(w.condition || '').toLowerCase();
      const isRain = Boolean(w.is_rain || cond === 'rain' || cond === 'storm');
      if (!isRain) return;
      const intensity = resolveWeatherIntensity(w);
      if (!intensity) return;
      const puddles = OUTDOOR_RAIN_PUDDLES[sceneId];
      if (!Array.isArray(puddles) || !puddles.length) return;

      const tierNum = intensity === 'heavy' ? 3 : (intensity === 'moderate' ? 2 : 1);
      const scale = tierNum === 1 ? 0.45 : (tierNum === 2 ? 0.78 : 1.0);
      const sizeMul = tierNum === 1 ? 0.58 : (tierNum === 2 ? 0.82 : 1.0);
      const isNight = sky?.bucket === 'night' || sky?.bucket === 'dusk';
      const nightStrength = sky?.bucket === 'night' ? 1.0 : (sky?.bucket === 'dusk' ? 0.55 : 0);

      const wetRim = isNight
        ? `rgba(18, 28, 44, ${(0.31 * scale).toFixed(2)})`
        : `rgba(42, 54, 68, ${(0.25 * scale).toFixed(2)})`;
      const waterBody = isNight
        ? `rgba(30, 52, 88, ${(0.52 * scale).toFixed(2)})`
        : `rgba(110, 148, 178, ${(0.40 * scale).toFixed(2)})`;
      const waterSheen = isNight
        ? `rgba(54, 88, 134, ${(0.42 * scale).toFixed(2)})`
        : `rgba(164, 200, 228, ${(0.33 * scale).toFixed(2)})`;
      const rippleRgb = isNight ? [192, 228, 255] : [238, 250, 255];

      const lights = OUTDOOR_NIGHT_LIGHTS[sceneId] || [];
      const extraLights = [];
      if (sceneId === 'sandbox' && st?.sandbox?.structures && isNight) {
        for (const s of st.sandbox.structures) {
          extraLights.push([(s.tx + (s.w || 4) / 2) * TILE, (s.ty + (s.h || 4) * 0.7) * TILE, [255, 210, 128], 80]);
        }
      }
      const allLights = extraLights.length ? lights.concat(extraLights) : lights;

      ctx.save();
      for (let idx = 0; idx < puddles.length; idx += 1) {
        const [cx, cy, rx, ry, seed, minTier] = puddles[idx];
        if (minTier > tierNum) continue;
        if (isPuddleBlockedBySandbox(sceneId, cx, cy, st)) continue;
        const erx = Math.max(5, rx * sizeMul);
        const ery = Math.max(2, ry * sizeMul);
        const spans = buildOrganicPuddleSpans(cx, cy, erx, ery, seed);
        if (!spans.length) continue;

        ctx.fillStyle = wetRim;
        for (const [yy, x0, x1] of spans) {
          ctx.fillRect(x0 - 2, yy, x1 - x0 + 4, 1);
        }
        const firstSpan = spans[0];
        const lastSpan = spans[spans.length - 1];
        ctx.fillRect(firstSpan[1], firstSpan[0] - 1, firstSpan[2] - firstSpan[1], 1);
        ctx.fillRect(lastSpan[1], lastSpan[0] + 1, lastSpan[2] - lastSpan[1], 1);

        ctx.fillStyle = waterBody;
        for (const [yy, x0, x1] of spans) {
          ctx.fillRect(x0, yy, x1 - x0, 1);
        }
        ctx.fillStyle = waterSheen;
        for (let si = 1; si < spans.length - 1; si += 1) {
          const [yy, x0, x1] = spans[si];
          if (x1 - x0 > 6) ctx.fillRect(x0 + 2, yy, x1 - x0 - 5, 1);
        }

        if (isNight && nightStrength > 0) {
          for (const [lx, ly, lcol, lrange] of allLights) {
            const dist = Math.hypot(cx - lx, (cy - ly) * 1.25);
            if (dist >= lrange) continue;
            const stf = Math.pow(1 - dist / lrange, 1.3) * scale * nightStrength;
            const refX = Math.round(cx + Math.max(-erx * 0.45, Math.min(erx * 0.45, (lx - cx) * 0.28)));
            for (let si = 1; si < spans.length - 1; si += 1) {
              const [yy, x0, x1] = spans[si];
              const shimmer = Math.round(Math.sin(animTick * 0.22 + yy * 0.8 + idx) * 1.1);
              const outerW = Math.max(2, Math.round((x1 - x0) * 0.26 * stf));
              const innerW = Math.max(1, Math.round(outerW * 0.45));
              const ox0 = Math.max(x0 + 1, refX - outerW + shimmer);
              const ox1 = Math.min(x1 - 1, refX + outerW + shimmer);
              if (ox1 > ox0) {
                ctx.fillStyle = `rgba(${lcol[0]}, ${lcol[1]}, ${lcol[2]}, ${(0.32 * stf).toFixed(2)})`;
                ctx.fillRect(ox0, yy, ox1 - ox0, 1);
              }
              const ix0 = Math.max(x0 + 1, refX - innerW + shimmer);
              const ix1 = Math.min(x1 - 1, refX + innerW + shimmer);
              if (ix1 > ix0 && ((yy + Math.floor(animTick / 4)) % 3 !== 0)) {
                ctx.fillStyle = `rgba(255, 232, 168, ${(0.56 * stf).toFixed(2)})`;
                ctx.fillRect(ix0, yy, ix1 - ix0, 1);
              }
            }
          }
        } else {
          const mid = spans[Math.floor(spans.length / 2)];
          const sh = Math.round(Math.sin(animTick * 0.16 + idx));
          const hx0 = mid[1] + 3 + sh;
          const hx1 = Math.min(mid[2] - 3, hx0 + Math.max(4, Math.floor((mid[2] - mid[1]) / 3)));
          if (hx1 > hx0) {
            ctx.fillStyle = `rgba(236, 248, 255, ${(0.36 * scale).toFixed(2)})`;
            ctx.fillRect(hx0, mid[0], hx1 - hx0, 1);
          }
        }

        const rippleCount = tierNum;
        for (let rI = 0; rI < rippleCount; rI += 1) {
          const speed = tierNum === 1 ? 0.036 : (tierNum === 2 ? 0.052 : 0.068);
          const phase = (animTick * speed + weatherHash(idx * 7 + rI, 9)) % 1;
          const pick = spans[Math.floor(weatherHash(idx * 13 + rI, 4) * spans.length)];
          const rcy = pick[0];
          const rcx = pick[1] + 2 + weatherHash(idx * 13 + rI, 3) * Math.max(2, pick[2] - pick[1] - 4);
          const radX = 1.2 + phase * (tierNum === 1 ? 3.2 : 4.6);
          const radY = Math.max(0.7, radX * 0.42);
          const al = 0.72 * scale * (1 - phase);
          if (al > 0.08) {
            drawPixelEllipseRing(ctx, rcx, rcy, radX, radY, `rgba(${rippleRgb[0]}, ${rippleRgb[1]}, ${rippleRgb[2]}, ${al.toFixed(2)})`);
          }
        }
      }
      ctx.restore();
    }

    // ── V6 Cozy Pixel Live Water Engine (Pure Canvas 2D, Zero getImageData) ──
    let waterfallStripCache = { src: null, canvas: null };

    function getSeamlessWaterfallStrip(groundImg) {
      if (!groundImg || !groundImg.complete || groundImg.naturalWidth <= 0) return null;
      if (waterfallStripCache.src === groundImg && waterfallStripCache.canvas) {
        return waterfallStripCache.canvas;
      }
      if (typeof document === 'undefined' || typeof document.createElement !== 'function') return null;
      const sw = 76;
      const sh = 64;
      const blend = 16;
      const off = document.createElement('canvas');
      off.width = sw;
      off.height = sh;
      const octx = off.getContext('2d');
      if (!octx) return null;
      octx.imageSmoothingEnabled = false;
      // Source waterfall strip in art px: x=106..182, y=100..164; cross-fade top 16px with bottom 16px for seamless loop
      octx.drawImage(groundImg, 106, 100, sw, sh, 0, 0, sw, sh);
      for (let i = 0; i < blend; i += 1) {
        octx.globalAlpha = 1 - i / blend;
        octx.drawImage(groundImg, 106, 100 + sh - blend + i, sw, 1, 0, i, sw, 1);
      }
      octx.globalAlpha = 1;
      waterfallStripCache = { src: groundImg, canvas: off };
      return off;
    }

    function drawPixelBlob(ctx, cx, cy, rx, ry, fillStyle) {
      const x0 = Math.floor(cx - rx);
      const x1 = Math.ceil(cx + rx);
      const y0 = Math.floor(cy - ry);
      const y1 = Math.ceil(cy + ry);
      const irx = 1 / Math.max(0.8, rx);
      const iry = 1 / Math.max(0.8, ry);
      ctx.fillStyle = fillStyle;
      for (let py = y0; py <= y1; py += 1) {
        const ny = (py + 0.5 - cy) * iry;
        const ny2 = ny * ny;
        if (ny2 > 1) continue;
        let runStart = -1;
        for (let pxV = x0; pxV <= x1; pxV += 1) {
          const nx = (pxV + 0.5 - cx) * irx;
          if (nx * nx + ny2 <= 1) {
            if (runStart < 0) runStart = pxV;
          } else if (runStart >= 0) {
            ctx.fillRect(runStart, py, pxV - runStart, 1);
            runStart = -1;
          }
        }
        if (runStart >= 0) ctx.fillRect(runStart, py, x1 + 1 - runStart, 1);
      }
    }

    function drawPixelStarSparkle(ctx, cx, cy, scale, intensity, pal) {
      const eff = intensity * (pal.starAlpha || 0);
      if (eff <= 0.08 || scale <= 0.16) return;
      const sx = Math.round(cx);
      const sy = Math.round(cy);
      const upSteps = Math.max(1, Math.round(5.0 * scale));
      const dnSteps = Math.max(1, Math.round(2.6 * scale));
      const lrSteps = Math.max(1, Math.round(4.6 * scale));

      for (let k = 1; k <= upSteps; k += 1) {
        const col = k <= Math.max(1, upSteps - 2) ? pal.starMid : pal.starTip;
        const ak = Math.max(0.11, eff * (1 - (k - 1) / (upSteps + 0.65)));
        ctx.fillStyle = rgbaStr(col, ak);
        ctx.fillRect(sx, sy - k, 1, 1);
      }
      for (let k = 1; k <= dnSteps; k += 1) {
        const col = k === 1 ? pal.starMid : pal.starTip;
        const ak = Math.max(0.11, eff * (1 - (k - 1) / (dnSteps + 0.65)));
        ctx.fillStyle = rgbaStr(col, ak);
        ctx.fillRect(sx, sy + k, 1, 1);
      }
      for (let k = 1; k <= lrSteps; k += 1) {
        const col = k <= Math.max(1, lrSteps - 2) ? pal.starMid : pal.starTip;
        const ak = Math.max(0.11, eff * (1 - (k - 1) / (lrSteps + 0.65)));
        ctx.fillStyle = rgbaStr(col, ak);
        ctx.fillRect(sx - k, sy, 1, 1);
        ctx.fillRect(sx + k, sy, 1, 1);
      }
      if (scale >= 0.70 && eff >= 0.45) {
        ctx.fillStyle = rgbaStr(pal.starMid, 0.58 * eff);
        ctx.fillRect(sx - 1, sy - 1, 1, 1);
        ctx.fillRect(sx + 1, sy - 1, 1, 1);
        ctx.fillRect(sx - 1, sy + 1, 1, 1);
        ctx.fillRect(sx + 1, sy + 1, 1, 1);
      }
      ctx.fillStyle = rgbaStr(pal.starCore, Math.min(1, eff));
      if (scale >= 0.80 && eff >= 0.55) {
        ctx.fillRect(sx - 1, sy, 3, 1);
        ctx.fillRect(sx, sy - 1, 1, 2);
      } else {
        ctx.fillRect(sx, sy, 1, 1);
      }
    }

    function drawBeachSwashV6(ctx, beach, cycleT, pal) {
      if (!beach || !Array.isArray(beach.crestY) || beach.crestY.length < 2) return;
      const { x0, step, swashW, crestY, seaRgb } = beach;
      const nCols = crestY.length;
      const spanW = (nCols - 1) * step;
      const sr = seaRgb?.[0] ?? 68;
      const sg = seaRgb?.[1] ?? 170;
      const sb = seaRgb?.[2] ?? 192;
      const shallowHi = [Math.min(255, sr + 40), Math.min(255, sg + 32), Math.min(255, sb + 24)];
      const shallowMid = [Math.min(255, sr + 18), Math.min(255, sg + 15), Math.min(255, sb + 12)];
      const shallowBase = [sr, sg, sb];

      for (let ox = 0; ox <= spanW; ox += 1) {
        const wx = x0 + ox;
        const fi = ox / step;
        const i0 = Math.min(nCols - 1, Math.floor(fi));
        const i1 = Math.min(nCols - 1, i0 + 1);
        const frac = fi - i0;
        const cy = crestY[i0] * (1 - frac) + crestY[i1] * frac;

        let wl = Math.min(1, ox / 11);
        let wr = Math.min(1, (spanW - ox) / 11);
        wl = wl * wl * (3 - 2 * wl);
        wr = wr * wr * (3 - 2 * wr);
        const bw = Math.min(wl, wr);
        if (bw <= 0.02) continue;

        const swashEff = swashW * (0.25 + 0.75 * bw);
        const lowY = cy + swashEff;
        const ax = wx * 2;
        const shoreLag = Math.sin(ax * 0.011) * 0.07 + Math.sin(ax * 0.027 + 1.1) * 0.025;
        const scallop = Math.sin(ax * 0.064 + 0.6) * 1.2 + Math.sin(ax * 0.135 + 2.2) * 0.5;
        const wp = (((cycleT + shoreLag) % 1) + 1) % 1;
        const peakY = cy + Math.max(0, scallop * 0.35 + 0.25);

        let waveY;
        let foamScale;
        let crestAlpha;
        let retreating = false;
        if (wp < 0.12) {
          const u = wp / 0.12;
          waveY = lowY - u * 0.7;
          foamScale = 0.56 + 0.30 * u;
          crestAlpha = 0.80 + 0.16 * u;
        } else if (wp < 0.48) {
          const u = (wp - 0.12) / 0.36;
          const uEase = 1 - Math.pow(1 - u, 2.1);
          waveY = (lowY - 0.7) + (peakY - (lowY - 0.7)) * uEase;
          foamScale = 0.88 + 0.14 * Math.sin(u * Math.PI);
          crestAlpha = 0.97;
        } else if (wp < 0.62) {
          const u = (wp - 0.48) / 0.14;
          waveY = peakY + u * 0.5;
          foamScale = 0.94 - 0.16 * u;
          crestAlpha = 0.97 - 0.09 * u;
        } else {
          const u = Math.min(1, (wp - 0.62) / 0.38);
          const uBack = u * u * (3 - 2 * u);
          waveY = (peakY + 0.5) + (lowY - (peakY + 0.5)) * uBack;
          foamScale = 0.78 - 0.24 * u;
          crestAlpha = 0.88 - 0.10 * u;
          retreating = true;
        }

        const foamThick = (2.5 + 0.7 * Math.sin(ax * 0.052 + wp * 2.5) + 0.35 * Math.sin(ax * 0.13)) * foamScale * (pal.foamScaleMul || 1.0) * (0.50 + 0.50 * bw);
        const frontY = waveY + scallop * (retreating ? 0.28 : 0.42);
        const bwAlpha = 0.45 + 0.55 * bw;

        // 1. Drying wet sand strip exposed behind retreating surf
        if (frontY > peakY + 0.4 && (retreating || wp < 0.24)) {
          const sincePeak = (((wp - 0.55) % 1) + 1) % 1;
          if (sincePeak < 0.62) {
            const dryU = sincePeak / 0.62;
            const dark = Math.pow(1 - dryU, 1.25) * pal.wetSandDark * bw;
            if (dark > 0.025) {
              const wy0 = Math.floor(peakY);
              const wy1 = Math.floor(frontY);
              const wh = wy1 - wy0;
              if (wh >= 1) {
                const midH = Math.ceil(wh * 0.45);
                ctx.fillStyle = `rgba(104,68,28,${(dark * 0.72).toFixed(3)})`;
                ctx.fillRect(wx, wy0, 1, midH);
                if (wh > midH) {
                  ctx.fillStyle = `rgba(92,58,22,${(dark * 1.05).toFixed(3)})`;
                  ctx.fillRect(wx, wy0 + midH, 1, wh - midH);
                }
              }
            }
          }
        }

        // 2. Opaque shallow turquoise sea sheet behind foam (100% prevents dry sand bleed!)
        const sheetTop = Math.floor(frontY + Math.max(0.8, foamThick * 0.44));
        const sheetBot = Math.ceil(lowY + 1.5);
        if (sheetBot > sheetTop) {
          const shTot = sheetBot - sheetTop;
          const band1 = Math.max(1, Math.ceil(shTot * 0.38));
          const band2 = Math.max(0, Math.ceil(shTot * 0.35));
          const band3 = Math.max(0, shTot - band1 - band2);
          ctx.fillStyle = rgbaStr(shallowHi, 0.97 * bwAlpha);
          ctx.fillRect(wx, sheetTop, 1, band1);
          if (band2 > 0) {
            ctx.fillStyle = rgbaStr(shallowMid, 0.97 * bwAlpha);
            ctx.fillRect(wx, sheetTop + band1, 1, band2);
          }
          if (band3 > 0) {
            ctx.fillStyle = rgbaStr(shallowBase, 0.96 * bwAlpha);
            ctx.fillRect(wx, sheetTop + band1 + band2, 1, band3);
          }
          // Soft 2px blend across low-tide seam into clean baked sea
          ctx.fillStyle = rgbaStr(shallowBase, 0.56 * bwAlpha);
          ctx.fillRect(wx, sheetBot, 1, 1);
          ctx.fillStyle = rgbaStr(shallowBase, 0.24 * bwAlpha);
          ctx.fillRect(wx, sheetBot + 1, 1, 1);
        }

        // 3. Lush pure-white scalloped shoreline surf leading lip + lacy trailing foam
        const lipY = Math.floor(frontY);
        const lipH = Math.max(1, Math.round(foamThick * 0.48));
        ctx.fillStyle = rgbaStr(pal.foamCore, Math.min(0.99, crestAlpha * bwAlpha));
        ctx.fillRect(wx, lipY, 1, lipH);

        const laceEnd = Math.ceil(frontY + foamThick);
        for (let ly = lipY + lipH; ly <= laceEnd; ly += 1) {
          const laceVal = Math.sin(ax * 0.18 + ly * 0.68 + wp * 3.5) + 0.45 * Math.cos(ax * 0.29 - ly * 0.44);
          if (laceVal > 0.05) {
            const fn = Math.min(1, (ly - frontY) / Math.max(1, foamThick));
            const al = (0.90 - fn * 0.26) * bwAlpha;
            ctx.fillStyle = rgbaStr(pal.foamLace, al);
            ctx.fillRect(wx, ly, 1, 1);
          }
        }

        // 4. Connected 2nd shallow incoming wave feeding next swash (V6 signature!)
        if (wp >= 0.54) {
          const su = (wp - 0.54) / 0.46;
          const swellY = (lowY + 15.0) * (1 - su) + (lowY + 0.5) * su + scallop * 0.28;
          const sEnv = Math.sin(Math.min(1, su * 1.15) * Math.PI * 0.5) * (0.45 + 0.55 * su);
          const sLace = 0.65 + 0.35 * Math.sin(ax * 0.11 + su * 3.0);
          const sAl = sEnv * sLace * 0.78 * bw;
          if (sAl > 0.08) {
            const sy = Math.round(swellY);
            ctx.fillStyle = rgbaStr(pal.foamCore, sAl);
            ctx.fillRect(wx, sy, 1, 1);
            ctx.fillStyle = rgbaStr(pal.ribbonWash, sAl * 0.65);
            ctx.fillRect(wx, sy + 1, 1, 1);
          }
        }
      }
    }

    function drawRockCoastSurfV6(ctx, rockCoast, cycleT, pal) {
      if (!Array.isArray(rockCoast) || !rockCoast.length) return;
      for (let i = 0; i < rockCoast.length; i += 1) {
        const [wx, wy, nx, ny] = rockCoast[i];
        const cLag = Math.sin(wx * 0.024 + wy * 0.020) * 0.14 + Math.cos(wx * 0.050 - wy * 0.036) * 0.04;
        const cp = (((cycleT + cLag) % 1) + 1) % 1;
        let ringD;
        let bright;
        if (cp < 0.55) {
          const u = cp / 0.55;
          ringD = 2.3 * Math.pow(1 - u, 1.8) + 0.5;
          bright = 0.68 + 0.32 * u;
        } else {
          const u = (cp - 0.55) / 0.45;
          ringD = 0.5 + 1.8 * (u * u * (3 - 2 * u));
          bright = 1 - 0.38 * u;
        }
        // Thin cliff/sea-stack hugging whitewater collar
        const baseA = (0.46 + 0.30 * bright);
        ctx.fillStyle = rgbaStr(pal.foamCore, baseA);
        ctx.fillRect(Math.round(wx), Math.round(wy), 2, 1);
        // Soft breathing outer ripple ring
        const softMod = 0.70 + 0.30 * Math.sin(wx * 0.18 + wy * 0.16 + cp * 3.0);
        const outerA = 0.54 * bright * softMod;
        if (outerA > 0.08) {
          const rx = Math.round(wx + nx * ringD);
          const ry = Math.round(wy + ny * ringD);
          ctx.fillStyle = rgbaStr(pal.foamLace, outerA);
          ctx.fillRect(rx, ry, 2, 1);
        }
      }
    }

    function drawCurvedWaveRibbonsV6(ctx, ribbons, cycleT, pal, alphaMul = 1) {
      if (!Array.isArray(ribbons) || !ribbons.length) return;
      for (let i = 0; i < ribbons.length; i += 1) {
        const [rx, ry, wSpan, curve, phase, travelY, driftX, bright] = ribbons[i];
        const u = (((cycleT + phase) % 1) + 1) % 1;
        if (u > 0.82) continue;
        const lu = u / 0.82;
        const env = Math.pow(Math.sin(lu * Math.PI), 1.15);
        const alMain = env * 0.88 * bright * alphaMul;
        if (alMain < 0.06) continue;
        const cx = rx + Math.sin(lu * Math.PI) * driftX;
        const cy = ry + lu * travelY;
        const halfW = Math.max(2, Math.floor(wSpan * (0.84 + 0.16 * env) * 0.5));
        for (let dx = -halfW; dx <= halfW; dx += 1) {
          const nf = dx / Math.max(1, halfW);
          const tipFade = Math.max(0, 1 - nf * nf * 0.82);
          const aCore = alMain * tipFade;
          if (aCore < 0.07) continue;
          const pxX = Math.round(cx + dx);
          const pyY = Math.round(cy + nf * nf * curve);
          ctx.fillStyle = rgbaStr(pal.ribbonCore, Math.min(0.95, aCore));
          ctx.fillRect(pxX, pyY, 1, 1);
          if (Math.abs(nf) < 0.78) {
            ctx.fillStyle = rgbaStr(pal.ribbonWash, aCore * 0.68);
            ctx.fillRect(pxX, pyY + 1, 1, 1);
          }
        }
      }
    }

    function drawOpenWaterWaveletsV6(ctx, wavelets, cycleT, pal, alphaMul = 1) {
      if (!Array.isArray(wavelets) || !wavelets.length) return;
      for (let i = 0; i < wavelets.length; i += 1) {
        const [wx, wy, len, phase, drift, bright, hasSub] = wavelets[i];
        const u = (((cycleT + phase) % 1) + 1) % 1;
        if (u > 0.70) continue;
        const lu = u / 0.70;
        const env = Math.pow(Math.sin(lu * Math.PI), 1.5);
        const al = env * 0.60 * bright * alphaMul;
        if (al < 0.05) continue;
        const x = Math.round(wx + (lu - 0.5) * drift);
        const y = Math.round(wy);
        const wLen = Math.max(3, Math.round(len * (0.76 + 0.24 * env)));
        const x0 = x - Math.floor(wLen / 2);
        ctx.fillStyle = rgbaStr(pal.wavelet, al);
        ctx.fillRect(x0, y, wLen, 1);
        if (env > 0.45 && wLen >= 5) {
          ctx.fillStyle = rgbaStr(pal.foamCore, ((env - 0.45) / 0.55) * 0.76 * alphaMul);
          ctx.fillRect(x - 1, y, 3, 1);
        }
        if (hasSub && al > 0.11) {
          ctx.fillStyle = rgbaStr(pal.ribbonWash, al * 0.60);
          ctx.fillRect(x - Math.floor(wLen / 3) + 1, y + 2, Math.max(2, Math.floor((wLen * 2) / 3)), 1);
        }
      }
    }

    function drawOpenWaterStarsV6(ctx, stars, cycleT, pal, scaleMul = 1) {
      if (!pal.starAlpha || !Array.isArray(stars) || !stars.length) return;
      const scales = [0.60, 0.90, 1.20];
      for (let i = 0; i < stars.length; i += 1) {
        const [sx, sy, phase, sizeIdx] = stars[i];
        const u = (((cycleT + phase) % 1) + 1) % 1;
        if (u > 0.62) continue;
        const lu = u / 0.62;
        const env = Math.pow(Math.sin(lu * Math.PI), 1.18);
        if (env < 0.14) continue;
        const baseSc = (scales[sizeIdx] || 0.90) * scaleMul;
        drawPixelStarSparkle(ctx, sx, sy, baseSc * (0.35 + 0.65 * env), env, pal);
      }
    }

    function drawWaterPixelRing(ctx, cx, cy, rx, ry, fillStyle, broken = false, stepDeg = 28) {
      ctx.fillStyle = fillStyle;
      let prevX = -9999;
      let prevY = -9999;
      for (let deg = 0; deg < 360; deg += stepDeg) {
        if (broken && (deg < 32 || Math.abs(deg - 180) < 32 || deg > 328)) continue;
        const rad = (deg * Math.PI) / 180;
        const pxX = Math.round(cx + Math.cos(rad) * rx);
        const pyY = Math.round(cy + Math.sin(rad) * ry);
        if (pxX !== prevX || pyY !== prevY) {
          ctx.fillRect(pxX, pyY, 1, 1);
          prevX = pxX;
          prevY = pyY;
        }
      }
    }

    function drawWaterRainImpact(ctx, sx, sy, step, style, pal, compact = false) {
      const sc = compact ? 0.72 : 1.0;
      const colBright = pal.mode === 'night_rain' ? [208, 232, 250] : [246, 253, 255];
      const colMid = pal.mode === 'night_rain' ? [168, 206, 234] : [214, 242, 255];
      const colSoft = pal.mode === 'night_rain' ? [126, 174, 210] : [166, 218, 246];

      if (style === 'light') {
        if (step === 0) {
          ctx.fillStyle = rgbaStr(colBright, 0.68);
          ctx.fillRect(sx, sy, 1, 1);
        } else if (step === 1) {
          drawWaterPixelRing(ctx, sx, sy, 1.5 * sc, 0.8 * sc, rgbaStr(colMid, 0.54), false, 45);
        } else if (step === 2) {
          drawWaterPixelRing(ctx, sx, sy, 2.6 * sc, 1.3 * sc, rgbaStr(colSoft, 0.40), true, 30);
        } else if (step === 3) {
          drawWaterPixelRing(ctx, sx, sy, 3.6 * sc, 1.7 * sc, rgbaStr(colSoft, 0.22), true, 30);
        }
        return;
      }
      if (style === 'moderate') {
        if (step === 0) {
          ctx.fillStyle = rgbaStr(colBright, 0.88);
          ctx.fillRect(sx, sy - 1, 1, 2);
        } else if (step === 1) {
          ctx.fillStyle = rgbaStr(colBright, 0.78);
          ctx.fillRect(sx - 1, sy - 1, 1, 1);
          ctx.fillRect(sx + 1, sy - 1, 1, 1);
          drawWaterPixelRing(ctx, sx, sy, 1.9 * sc, 1.0 * sc, rgbaStr(colMid, 0.66), false, 40);
        } else if (step === 2) {
          ctx.fillStyle = rgbaStr(colMid, 0.42);
          ctx.fillRect(sx - 2, sy - 1, 1, 1);
          ctx.fillRect(sx + 2, sy - 1, 1, 1);
          drawWaterPixelRing(ctx, sx, sy, 3.0 * sc, 1.45 * sc, rgbaStr(colMid, 0.56), false, 30);
        } else if (step === 3) {
          drawWaterPixelRing(ctx, sx, sy, 4.1 * sc, 1.95 * sc, rgbaStr(colSoft, 0.38), true, 24);
        } else if (step === 4) {
          drawWaterPixelRing(ctx, sx, sy, 5.0 * sc, 2.35 * sc, rgbaStr(colSoft, 0.20), true, 24);
        }
        return;
      }
      // Heavy rain: lively 6-stage splash jet -> V-crown bouncing droplets -> double concentric rings
      if (step === 0) {
        ctx.fillStyle = rgbaStr(colBright, 0.95);
        ctx.fillRect(sx, sy - 2, 1, 3);
        ctx.fillStyle = rgbaStr(colMid, 0.65);
        ctx.fillRect(sx - 1, sy, 3, 1);
      } else if (step === 1) {
        ctx.fillStyle = rgbaStr(colBright, 0.86);
        ctx.fillRect(sx, sy - 2, 1, 1);
        ctx.fillRect(sx - 2, sy - 2, 1, 1);
        ctx.fillRect(sx + 2, sy - 2, 1, 1);
        drawWaterPixelRing(ctx, sx, sy, 2.2 * sc, 1.1 * sc, rgbaStr(colBright, 0.76), false, 36);
      } else if (step === 2) {
        ctx.fillStyle = rgbaStr(colMid, 0.60);
        ctx.fillRect(sx - 3, sy - 1, 1, 1);
        ctx.fillRect(sx + 3, sy - 1, 1, 1);
        drawWaterPixelRing(ctx, sx, sy, 3.5 * sc, 1.65 * sc, rgbaStr(colMid, 0.68), false, 28);
        drawWaterPixelRing(ctx, sx, sy, 1.5 * sc, 0.75 * sc, rgbaStr(colBright, 0.54), false, 45);
      } else if (step === 3) {
        drawWaterPixelRing(ctx, sx, sy, 4.7 * sc, 2.2 * sc, rgbaStr(colSoft, 0.50), true, 22);
        drawWaterPixelRing(ctx, sx, sy, 2.5 * sc, 1.2 * sc, rgbaStr(colMid, 0.46), false, 36);
      } else if (step === 4) {
        drawWaterPixelRing(ctx, sx, sy, 5.7 * sc, 2.65 * sc, rgbaStr(colSoft, 0.32), true, 22);
        drawWaterPixelRing(ctx, sx, sy, 3.5 * sc, 1.65 * sc, rgbaStr(colSoft, 0.28), true, 30);
      } else if (step === 5) {
        drawWaterPixelRing(ctx, sx, sy, 6.4 * sc, 3.0 * sc, rgbaStr(colSoft, 0.16), true, 24);
      }
    }

    function drawWaterSnowMelt(ctx, sx, sy, step, pal, compact = false) {
      const sc = compact ? 0.76 : 1.0;
      const ma = pal.meltAlpha || 0.48;
      const colSnow = pal.mode === 'night_snow' ? [216, 236, 252] : [248, 253, 255];
      const colIce = pal.mode === 'night_snow' ? [158, 198, 232] : [198, 232, 252];
      if (step === 0) {
        ctx.fillStyle = rgbaStr(colSnow, Math.min(0.85, ma * 1.65));
        ctx.fillRect(sx, sy, 1, 1);
      } else if (step === 1) {
        ctx.fillStyle = rgbaStr(colSnow, Math.min(0.65, ma * 1.1));
        ctx.fillRect(sx, sy, 1, 1);
        drawWaterPixelRing(ctx, sx, sy, 1.4 * sc, 0.75 * sc, rgbaStr(colIce, ma * 0.92), false, 45);
      } else if (step === 2) {
        drawWaterPixelRing(ctx, sx, sy, 2.4 * sc, 1.15 * sc, rgbaStr(colIce, ma * 0.72), true, 30);
      } else if (step === 3) {
        drawWaterPixelRing(ctx, sx, sy, 3.3 * sc, 1.55 * sc, rgbaStr(colIce, ma * 0.44), true, 30);
      } else if (step === 4) {
        drawWaterPixelRing(ctx, sx, sy, 4.0 * sc, 1.85 * sc, rgbaStr(colIce, ma * 0.22), true, 30);
      }
    }

    function drawWaterSurfacePrecip(ctx, points, animTick, pal, opts = {}) {
      if ((!pal.rainRipples && !pal.snowMelts) || !Array.isArray(points) || !points.length) return;
      const style = pal.intensity || 'moderate';
      const compact = Boolean(opts.compact);
      const jitter = Number.isFinite(opts.jitter) ? opts.jitter : (compact ? 1.5 : 3.5);
      const seedBase = Number(opts.seedBase || 500);
      const scaleMul = Number(opts.densityMul || 1.0);
      const baseRatio = pal.rainRipples
        ? (style === 'heavy' ? 1.05 : (style === 'light' ? 0.30 : 0.62))
        : (style === 'heavy' ? 0.75 : (style === 'light' ? 0.22 : 0.44));
      const slots = Math.max(2, Math.min(96, Math.round(points.length * baseRatio * scaleMul)));
      const maxStep = pal.rainRipples
        ? (style === 'heavy' ? 6 : (style === 'light' ? 4 : 5))
        : 5;
      const basePeriod = pal.rainRipples
        ? (style === 'heavy' ? 12 : (style === 'light' ? 20 : 15))
        : (style === 'heavy' ? 15 : (style === 'light' ? 23 : 18));

      for (let k = 0; k < slots; k += 1) {
        const period = basePeriod + Math.floor(weatherHash(k, seedBase + 1) * 8);
        const tVal = animTick + Math.floor(weatherHash(k, seedBase + 2) * period);
        const step = tVal % period;
        if (step >= maxStep) continue;
        const cycleIdx = Math.floor(tVal / period);
        const pickSeed = k * 733 + cycleIdx * 197 + seedBase;
        const idx = Math.floor(weatherHash(pickSeed, seedBase + 3) * points.length);
        const pt = points[idx];
        const jx = jitter > 0 ? (weatherHash(pickSeed, seedBase + 4) - 0.5) * 2 * jitter : 0;
        const jy = jitter > 0 ? (weatherHash(pickSeed, seedBase + 5) - 0.5) * 2 * (jitter * 0.6) : 0;
        const sx = Math.round(pt[0] + jx);
        const sy = Math.round(pt[1] + jy);
        if (pal.rainRipples) {
          drawWaterRainImpact(ctx, sx, sy, step, style, pal, compact);
        } else {
          drawWaterSnowMelt(ctx, sx, sy, step, pal, compact);
        }
      }
    }

    function drawTownWaterfallAndCreekV6(ctx, groundImg, meta, cycleT, pal) {
      const phase = cycleT * Math.PI * 2;
      // 1. Brisk 2.5x vertical scrolling waterfall column clipped to exact pixel mask!
      const strip = getSeamlessWaterfallStrip(groundImg);
      const wfRows = meta.wfRows || [];
      if (strip && wfRows.length) {
        ctx.save();
        ctx.beginPath();
        for (let i = 0; i < wfRows.length; i += 1) {
          const [wy, x0, x1] = wfRows[i];
          ctx.rect(x0, wy, x1 - x0, 1);
        }
        ctx.clip();
        ctx.imageSmoothingEnabled = false;
        ctx.globalAlpha = 0.84;
        const scrollY = Math.round(((cycleT * 5) % 1) * 32);
        for (let tileY = 44 - 32 + scrollY; tileY < 104; tileY += 32) {
          ctx.drawImage(strip, 0, 0, 76, 64, 53, tileY, 38, 32);
        }
        ctx.restore();
      }

      // 2. Gravity-accelerated falling whitewater ribbons (u ** 1.55)
      const wfRibbons = [
        [57, 1, 7, 0.05, 5, 0.72], [60.5, 1, 9, 0.42, 6, 0.56], [64.5, 1, 8, 0.78, 5, 0.82],
        [68.5, 1, 10, 0.21, 6, 0.78], [72.5, 1, 7, 0.63, 5, 0.60], [76.5, 1, 9, 0.14, 5, 0.80],
        [80.5, 1, 8, 0.52, 6, 0.60], [84.5, 1, 6.5, 0.87, 5, 0.68],
      ];
      for (let i = 0; i < wfRibbons.length; i += 1) {
        const [rx0, rw, rlen, rph, rspd, ral] = wfRibbons[i];
        const u = (cycleT * rspd + rph) % 1;
        const sy = 41 + Math.pow(u, 1.55) * 59;
        const curLen = rlen * (0.65 + 0.75 * u);
        const fade = Math.pow(Math.sin(u * Math.PI), 0.45);
        if (sy < 102) {
          const ey = Math.min(102.5, sy + curLen);
          const sx = rx0 + Math.sin(phase * 4 + rph * 9) * 0.35;
          ctx.fillStyle = rgbaStr(pal.foamCore, ral * fade);
          ctx.fillRect(Math.round(sx), Math.round(sy), rw, Math.max(1, Math.round(ey - sy)));
        }
      }

      // 3. Crest top lip flickers
      const crestLips = [[57.5, 38, 3, 0.1], [63.5, 37, 4, 0.45], [71.5, 37.5, 4, 0.82], [79.5, 38.5, 3, 0.28]];
      for (let i = 0; i < crestLips.length; i += 1) {
        const [cx, cy, cw, cph] = crestLips[i];
        const pulse = 0.5 + 0.5 * Math.sin(phase * 5 + cph * Math.PI * 2);
        ctx.fillStyle = rgbaStr(pal.foamCore, 0.45 + 0.48 * pulse);
        ctx.fillRect(Math.round(cx), Math.round(cy), cw, 1);
      }

      // 4. Plunge pool broken-arc ripples
      const poolRipples = [[0.0, 14], [0.35, 17], [0.68, 12.5]];
      for (let ri = 0; ri < poolRipples.length; ri += 1) {
        const [rph, rSpan] = poolRipples[ri];
        const rp = (cycleT * 4 + rph) % 1;
        const rx = 9 + rp * rSpan;
        const ry = 3 + rp * (rSpan * 0.34);
        const al = Math.pow(1 - rp, 1.35) * 0.62;
        if (al > 0.06) {
          ctx.fillStyle = rgbaStr(pal.foamLace, al);
          for (let deg = 16; deg < 170; deg += 16) {
            if ((deg + ri * 23) % 42 < 12) continue;
            const ang = (deg * Math.PI) / 180;
            ctx.fillRect(Math.round(71 + Math.cos(ang) * rx), Math.round(112 + Math.sin(ang) * ry), 2, 1);
          }
        }
      }

      // 5. Pixel-snapped churning foam base puffs
      const puffs = [
        [56, 105.5, 4, 2.5, 0.2, 4], [62, 107.5, 5.5, 3, 1.4, 5], [69, 108.5, 6.5, 3.5, 2.7, 4],
        [75.5, 108, 5.5, 3, 4.1, 5], [82, 106, 4.5, 2.5, 5.3, 4], [65.5, 104, 4, 2, 0.8, 5], [73.5, 103.5, 4.5, 2.5, 3.2, 5],
      ];
      for (let i = 0; i < puffs.length; i += 1) {
        const [px0, py0, rx0, ry0, ph0, spd] = puffs[i];
        const pulse = Math.sin(phase * spd + ph0);
        const rx = rx0 + pulse * 1.05;
        const ry = ry0 + pulse * 0.8;
        const ly = py0 - pulse * 0.8;
        drawPixelBlob(ctx, px0, ly + 1, rx, ry, rgbaStr(pal.ribbonWash, 0.68));
        drawPixelBlob(ctx, px0, ly, rx * 0.85, ry * 0.78, rgbaStr(pal.foamCore, 0.88));
        drawPixelBlob(ctx, px0 - 0.5, ly - 0.5, rx * 0.46, ry * 0.38, rgbaStr(pal.starCore, 0.94));
      }

      // 6. Airborne spray droplets bouncing above plunge foam
      const sprays = [
        [57.5, -4.5, 7.5, 0.08], [63.5, -2, 9.5, 0.34], [70, 1, 10.5, 0.61],
        [76.5, 3.5, 8.5, 0.22], [83, 5, 7, 0.79], [67, -3, 8, 0.91], [74, 2, 9, 0.48],
      ];
      for (let i = 0; i < sprays.length; i += 1) {
        const [sx0, sdx, shH, sph] = sprays[i];
        const dp = (cycleT * 5 + sph) % 1;
        const bx = sx0 + dp * sdx;
        const by = 103 - Math.sin(dp * Math.PI) * shH;
        const dal = Math.sin(dp * Math.PI) * 0.92;
        if (dal > 0.08) {
          ctx.fillStyle = rgbaStr(pal.foamCore, dal);
          ctx.fillRect(Math.round(bx), Math.round(by), 1, 1);
        }
      }

      // 7. 3-Tier decelerating organic creek streaks
      const streams = meta.creekStreams || [];
      for (let i = 0; i < streams.length; i += 1) {
        const [sx, sy, slen, sph, sbright] = streams[i];
        const tierSpd = sy < 172 ? 4 : (sy < 216 ? 3 : 2);
        const u = (cycleT * tierSpd + sph) % 1;
        const al = Math.pow(Math.sin(u * Math.PI), 1.25) * 0.50 * sbright;
        if (al < 0.05) continue;
        const travel = tierSpd >= 4 ? 14 : (tierSpd === 3 ? 11.5 : 9);
        const dy = (u - 0.5) * travel;
        const dx = dy * 0.14 + Math.sin(u * Math.PI * 2 + sph * 6) * 0.6;
        const ix = Math.round(sx + dx);
        const iy = Math.round(sy + dy);
        // Never paint over west wooden bridge (y=222..256) or river mouth bridge (y=446..466)
        if ((iy >= 220 && iy <= 258) || (iy >= 444 && iy <= 468)) continue;
        const segLen = Math.round(slen * (tierSpd >= 4 ? 1.15 : 0.95));
        ctx.fillStyle = rgbaStr(pal.foamLace, al);
        for (let k = 0; k < segLen; k += 1) {
          const ky = iy + k;
          if ((ky >= 222 && ky <= 256) || (ky >= 446 && ky <= 466)) continue;
          ctx.fillRect(ix + Math.floor(k / 4), ky, 1, 1);
        }
      }

      // 8. Subtle creek bank flecks + south bridge exit shimmer
      const flecks = meta.creekFlecks || [];
      for (let i = 0; i < flecks.length; i += 1) {
        const [fx, fy, fph, fbright] = flecks[i];
        const spd = fy < 180 ? 3 : 2;
        const pulse = Math.sin(phase * spd + fph * Math.PI * 2);
        if (pulse > 0.25) {
          const al = ((pulse - 0.25) / 0.75) * 0.40 * fbright;
          ctx.fillStyle = rgbaStr(pal.foamCore, al);
          ctx.fillRect(Math.round(fx), Math.round(fy), 2, 1);
        }
      }
      const bridgeExits = [[56, 255, 5, 0.12], [71, 257, 6, 0.49], [84, 254, 4, 0.83]];
      for (let i = 0; i < bridgeExits.length; i += 1) {
        const [ex, ey, elen, eph] = bridgeExits[i];
        const ep = (cycleT * 3 + eph) % 1;
        const al = Math.sin(ep * Math.PI) * 0.44;
        if (al > 0.05) {
          ctx.fillStyle = rgbaStr(pal.foamCore, al);
          ctx.fillRect(ex - Math.floor(elen / 2), Math.round(ey + ep * 5), elen, 1);
        }
      }
    }

    function drawSandboxPondWaterV6(ctx, sb, cycleT, animTick, pal) {
      const tiles = sb?.tiles;
      if (!tiles || typeof tiles !== 'object') return;
      const at = (x, y) => tiles[`${x},${y}`] === 'pond';
      const precipPts = [];
      for (const [key, kind] of Object.entries(tiles)) {
        if (kind !== 'pond') continue;
        const [tx, ty] = key.split(',').map(Number);
        if (!Number.isFinite(tx) || !Number.isFinite(ty)) continue;
        const cx = tx * TILE + 8;
        const cy = ty * TILE + 8;
        const h = ((tx * 37 + ty * 73) & 255);
        if (pal.rainRipples || pal.snowMelts) {
          precipPts.push([cx - 3 + (h % 3), cy - 2 + ((h >> 2) % 3)]);
          precipPts.push([cx + 2 + ((h >> 4) % 3), cy + 1 + ((h >> 6) % 3)]);
        }

        // Delicate sunny twinkle on ~1/3 pond tiles
        if (pal.starAlpha > 0 && (h % 3 === 0)) {
          const u = (((cycleT + (h / 255)) % 1) + 1) % 1;
          if (u < 0.48) {
            const env = Math.pow(Math.sin((u / 0.48) * Math.PI), 1.3);
            drawPixelStarSparkle(ctx, cx + ((h % 7) - 3), cy + (((h >> 2) % 7) - 3), 0.48 * env, env * 0.88, pal);
          }
        }

        // 5-stage expanding broken-arc pixel ripples on selected interior/center pond tiles
        const hasNbr = at(tx - 1, ty) || at(tx + 1, ty) || at(tx, ty - 1) || at(tx, ty + 1);
        if (h % 4 === 1 && (hasNbr || h % 8 === 1)) {
          const rp = (((cycleT + ((h * 17) % 255) / 255) % 1) + 1) % 1;
          if (rp < 0.48) {
            const stage = Math.min(4, Math.floor((rp / 0.48) * 5));
            const rx = 1.6 + stage * 1.25;
            const ry = 1.0 + stage * 0.72;
            const al = [0.60, 0.51, 0.40, 0.30, 0.18][stage];
            ctx.fillStyle = rgbaStr(pal.foamCore, al);
            for (let deg = 0; deg < 360; deg += 24) {
              if (stage >= 3 && (deg < 36 || Math.abs(deg - 180) < 36 || deg > 324)) continue;
              const rad = (deg * Math.PI) / 180;
              ctx.fillRect(Math.round(cx + Math.cos(rad) * rx), Math.round(cy + Math.sin(rad) * ry), 1, 1);
            }
          }
        }
      }
      if (precipPts.length) {
        drawWaterSurfacePrecip(ctx, precipPts, animTick, pal, { compact: true, jitter: 1.5, seedBase: 610, densityMul: 1.25 });
      }
    }

    function drawLiveWaterEffects(ctx, sceneId, layered, sky, st, animTick) {
      if (!layered || !layered.groundImg) return;
      if (sceneId !== 'town' && sceneId !== 'west_peninsula' && sceneId !== 'sandbox') return;
      const pal = resolveWaterPalette(sky, st?.weather);
      const cycleT = (((animTick / pal.periodTicks) % 1) + 1) % 1;

      ctx.save();
      ctx.imageSmoothingEnabled = false;
      if (sceneId === 'town') {
        const tm = WATER_RUNTIME_META.town;
        drawTownWaterfallAndCreekV6(ctx, layered.groundImg, tm, cycleT, pal);
        drawBeachSwashV6(ctx, tm.crescent, cycleT, pal);
        drawRockCoastSurfV6(ctx, tm.rockCoast, cycleT, pal);
        drawCurvedWaveRibbonsV6(ctx, tm.ribbons, cycleT, pal, 1.0);
        drawOpenWaterWaveletsV6(ctx, tm.wavelets, cycleT, pal, 1.0);
        drawOpenWaterStarsV6(ctx, tm.stars, cycleT, pal, 1.0);
        drawWaterSurfacePrecip(ctx, tm.wavelets, animTick, pal, { compact: false, jitter: 4.5, seedBase: 510, densityMul: 1.0 });
        if (pal.rainRipples || (pal.snowMelts && pal.intensity === 'heavy')) {
          drawWaterSurfacePrecip(ctx, tm.creekStreams, animTick, pal, { compact: true, jitter: 1.0, seedBase: 540, densityMul: 0.45 });
        }
      } else if (sceneId === 'west_peninsula') {
        const wm = WATER_RUNTIME_META.west_peninsula;
        drawRockCoastSurfV6(ctx, wm.rockCoast, cycleT, pal);
        drawBeachSwashV6(ctx, wm.cove, cycleT, pal);
        drawCurvedWaveRibbonsV6(ctx, wm.ribbons, cycleT, pal, 1.0);
        drawOpenWaterWaveletsV6(ctx, wm.wavelets, cycleT, pal, 1.0);
        drawOpenWaterStarsV6(ctx, wm.stars, cycleT, pal, 1.0);
        drawWaterSurfacePrecip(ctx, wm.wavelets, animTick, pal, { compact: false, jitter: 4.5, seedBase: 560, densityMul: 1.0 });
      } else if (sceneId === 'sandbox') {
        const sm = WATER_RUNTIME_META.sandbox;
        // Intact South Lake: gentle shore/rock edge breath + soft breeze ribbons + calm wavelets + sunny stars
        const edges = sm.lakeEdge || [];
        for (let i = 0; i < edges.length; i += 1) {
          const [ex, ey] = edges[i];
          const breath = Math.sin(cycleT * Math.PI * 2 + ex * 0.11 + ey * 0.17);
          if (breath > 0.18) {
            const al = ((breath - 0.18) / 0.82) * 0.38;
            ctx.fillStyle = rgbaStr(pal.foamCore, al);
            ctx.fillRect(Math.round(ex), Math.round(ey), 2, 1);
          }
        }
        drawCurvedWaveRibbonsV6(ctx, sm.ribbons, cycleT, pal, 0.52);
        drawOpenWaterWaveletsV6(ctx, sm.wavelets, cycleT, pal, 0.78);
        drawOpenWaterStarsV6(ctx, sm.stars, cycleT, pal, 0.78);
        drawWaterSurfacePrecip(ctx, sm.wavelets, animTick, pal, { compact: false, jitter: 4.0, seedBase: 580, densityMul: 1.0 });
        if (st?.sandbox) {
          drawSandboxPondWaterV6(ctx, st.sandbox, cycleT, animTick, pal);
        }
      }
      ctx.restore();
    }

    function drawPelicanFountainWaterV6(ctx, prop, sky, st, animTick) {
      if (!prop) return;
      const pal = resolveWaterPalette(sky, st?.weather);
      const cycleT = (((animTick / pal.periodTicks) % 1) + 1) % 1;
      const phase = cycleT * Math.PI * 2;
      const ox = prop.x;
      const oy = prop.y;
      const sx = prop.w / 242;
      const sy = prop.h / 238;
      const fc = pal.foamCore;
      const fl = pal.foamLace;
      const rw = pal.ribbonWash;
      const sc = pal.starCore;
      const spans = WATER_RUNTIME_META.town?.fountainBasinSpans || [];

      const toX = (ax) => ox + ax * sx;
      const toY = (ay) => oy + ay * sy;
      const quadPt = (p0, p1, p2, t) => {
        const it = 1 - t;
        return [
          it * it * p0[0] + 2 * it * t * p1[0] + t * t * p2[0],
          it * it * p0[1] + 2 * it * t * p1[1] + t * t * p2[1],
        ];
      };

      ctx.save();
      ctx.imageSmoothingEnabled = false;

      // ── 1. Basin-Clipped Effects (Expanding Impact Ripples, Subtle Wavelets, Sunny Stars, Tiered Rain/Snow) ──
      ctx.save();
      if (spans.length) {
        ctx.beginPath();
        for (let i = 0; i < spans.length; i += 1) {
          const [wy, x0, x1] = spans[i];
          ctx.rect(ox + x0, oy + wy, x1 - x0 + 1, 1);
        }
        ctx.clip();
      }

      // Expanding broken-arc concentric ripples around left & right plunge pools
      const splashCenters = [[60.5, 140.0], [181.0, 140.0]];
      const ringSpecs = [[0.0, 11.0], [0.34, 13.0], [0.68, 9.5]];
      for (let side = 0; side < splashCenters.length; side += 1) {
        const scx = toX(splashCenters[side][0]);
        const scy = toY(splashCenters[side][1] + 1.5);
        const sOff = side * 0.47;
        for (let ri = 0; ri < ringSpecs.length; ri += 1) {
          const [rph, rMax] = ringSpecs[ri];
          const rp = (cycleT * 2 + sOff + rph) % 1;
          const rx = 3.0 + rp * rMax;
          const ry = 1.4 + rp * (rMax * 0.42);
          const al = Math.pow(1 - rp, 1.35) * 0.72;
          if (al > 0.06) {
            drawWaterPixelRing(ctx, scx, scy, rx, ry, rgbaStr(rp < 0.35 ? fc : fl, al), rp > 0.42, 22);
          }
        }
      }

      // Outer basin gentle wavelets
      const basinWavelets = [
        [82, 158, 6, 0.08, 1.5], [118, 165, 7, 0.42, -1.5], [156, 158, 6, 0.76, 1.5],
        [52, 120, 4.5, 0.24, 1.2], [190, 122, 4.5, 0.62, -1.2], [96, 162, 5, 0.88, 1.2],
        [144, 163, 5, 0.18, -1.2], [72, 110, 4, 0.52, 1.0], [168, 110, 4, 0.94, -1.0],
      ];
      for (let i = 0; i < basinWavelets.length; i += 1) {
        const [wxA, wyA, wlen, wph, drift] = basinWavelets[i];
        const u = (cycleT + wph) % 1;
        if (u > 0.72) continue;
        const lu = u / 0.72;
        const env = Math.pow(Math.sin(lu * Math.PI), 1.4);
        const al = env * 0.58;
        if (al > 0.05) {
          const x = toX(wxA) + (lu - 0.5) * drift;
          const y = Math.round(toY(wyA));
          const wl = Math.max(2, Math.round(wlen * (0.75 + 0.25 * env)));
          ctx.fillStyle = rgbaStr(pal.wavelet, al);
          ctx.fillRect(Math.round(x - wl / 2), y, wl, 1);
        }
      }

      // Sunny/clear basin star sparkles
      if (pal.starAlpha > 0.1) {
        const basinStars = [
          [84, 156, 0.12, 0.52], [152, 156, 0.56, 0.55], [116, 166, 0.82, 0.46],
          [52, 124, 0.34, 0.44], [192, 124, 0.70, 0.46],
        ];
        for (let i = 0; i < basinStars.length; i += 1) {
          const [sxA, syA, sph, ssc] = basinStars[i];
          const u = (cycleT + sph) % 1;
          if (u > 0.58) continue;
          const env = Math.pow(Math.sin((u / 0.58) * Math.PI), 1.2);
          if (env > 0.14) {
            drawPixelStarSparkle(ctx, toX(sxA), toY(syA), ssc * (0.4 + 0.6 * env), env, pal);
          }
        }
      }

      // Tiered rain splashes or snow melt rings inside the fountain basin!
      if (pal.rainRipples || pal.snowMelts) {
        const precipSpots = [
          [toX(78), toY(154)], [toX(104), toY(164)], [toX(138), toY(162)], [toX(164), toY(154)],
          [toX(50), toY(126)], [toX(190), toY(126)], [toX(86), toY(114)], [toX(156), toY(114)],
          [toX(122), toY(168)], [toX(68), toY(152)],
        ];
        drawWaterSurfacePrecip(ctx, precipSpots, animTick, pal, { compact: true, jitter: 3.5, seedBase: 710, densityMul: 1.15 });
      }
      ctx.restore();

      // ── 2. Pedestal Top Pool Shimmer, Jewel Star, Fluted Wall Curtains & Base Collar Foam ──
      const topPoolArcs = [
        [106, 115, 3.5, 0.10], [134, 115, 3.5, 0.52], [118, 118, 5.0, 0.28], [124, 121, 4.5, 0.74],
      ];
      for (let i = 0; i < topPoolArcs.length; i += 1) {
        const [cxA, cyA, wT, phT] = topPoolArcs[i];
        const pulse = 0.5 + 0.5 * Math.sin(phase * 3 + phT * Math.PI * 2);
        const wPx = Math.max(2, Math.round(wT));
        ctx.fillStyle = rgbaStr(fc, 0.30 + 0.48 * pulse);
        ctx.fillRect(Math.round(toX(cxA) - wPx / 2), Math.round(toY(cyA)), wPx, 1);
      }
      if (pal.starAlpha > 0.1) {
        const jewelP = 0.55 + 0.45 * Math.sin(phase * 2 + 0.4);
        drawPixelStarSparkle(ctx, toX(120.5), toY(121.0), 0.55 + 0.25 * jewelP, 0.92 * jewelP, pal);
      }

      const curtains = [
        [96.5, 118, 142, 0.12, 4, 0.84], [100.0, 120, 144, 0.56, 4, 0.76],
        [145.5, 118, 143, 0.34, 4, 0.86], [114.0, 123, 145, 0.78, 3, 0.46],
        [129.0, 123, 145, 0.20, 3, 0.44],
      ];
      for (let i = 0; i < curtains.length; i += 1) {
        const [cxA, y0A, y1A, phC, spdC, alC] = curtains[i];
        for (let k = 0; k < 2; k += 1) {
          const u = (cycleT * spdC + phC + k * 0.5) % 1;
          const syA = y0A + Math.pow(u, 1.35) * (y1A - y0A);
          const eyA = Math.min(y1A, syA + (6 + 4 * u));
          const segH = Math.max(1, Math.round((eyA - syA) * sy));
          const fade = Math.pow(Math.sin(u * Math.PI), 0.5);
          ctx.fillStyle = rgbaStr(fc, alC * fade);
          ctx.fillRect(Math.round(toX(cxA)), Math.round(toY(syA)), 1, segH);
        }
      }

      const collarPts = [
        [94, 143, 0.10], [99, 146, 0.35], [107, 149, 0.60], [116, 150, 0.85],
        [126, 150, 0.20], [135, 149, 0.48], [144, 146, 0.72], [149, 143, 0.92],
      ];
      for (let i = 0; i < collarPts.length; i += 1) {
        const [cpx, cpy, cph] = collarPts[i];
        const bp = 0.5 + 0.5 * Math.sin(phase * 3 + cph * Math.PI * 2);
        ctx.fillStyle = rgbaStr(fc, 0.34 + 0.46 * bp);
        ctx.fillRect(Math.round(toX(cpx) - 0.5), Math.round(toY(cpy)), 2, 1);
        if (bp > 0.55) {
          ctx.fillStyle = rgbaStr(fl, (bp - 0.55) * 1.15);
          ctx.fillRect(Math.round(toX(cpx) - 1), Math.round(toY(cpy)) + 1, 3, 1);
        }
      }

      // ── 3. Left & Right Splash Impact Churning Foam Puffs + Bouncing Spray Droplets ──
      const puffSpecs = [
        [-2.5, 0.25, 2.1, 1.1, 0.2, 4], [0.0, 0.75, 2.9, 1.4, 1.8, 5],
        [2.5, 0.25, 2.1, 1.1, 3.4, 4], [-1.0, -0.5, 1.9, 1.0, 4.9, 5],
        [1.25, -0.4, 1.9, 1.0, 2.6, 5],
      ];
      const dropSpecs = [
        [-2.75, -3.25, 4.5, 0.06], [-1.0, -1.5, 5.75, 0.32],
        [0.75, 1.25, 6.0, 0.58], [2.5, 3.0, 4.25, 0.82], [0.0, -0.5, 5.0, 0.45],
      ];
      for (let side = 0; side < splashCenters.length; side += 1) {
        const scx = toX(splashCenters[side][0]);
        const scy = toY(splashCenters[side][1]);
        const sOff = side * 0.47;
        for (let pi = 0; pi < puffSpecs.length; pi += 1) {
          const [dxP, dyP, rx0, ry0, ph0, spdP] = puffSpecs[pi];
          const pulse = Math.sin(phase * spdP + ph0 + side * 1.9);
          const rx = rx0 + pulse * 0.55;
          const ry = ry0 + pulse * 0.35;
          const ly = scy + dyP - pulse * 0.35;
          drawPixelBlob(ctx, scx + dxP, ly + 0.5, rx, ry, rgbaStr(rw, 0.62));
          drawPixelBlob(ctx, scx + dxP, ly, rx * 0.84, ry * 0.76, rgbaStr(fc, 0.88));
          drawPixelBlob(ctx, scx + dxP - 0.25, ly - 0.25, rx * 0.44, ry * 0.38, rgbaStr(sc, 0.92));
        }
        for (let di = 0; di < dropSpecs.length; di += 1) {
          const [dx0, dxTr, hJump, dph] = dropSpecs[di];
          const dp = (cycleT * 4 + sOff + dph) % 1;
          const bx = scx + dx0 + dp * dxTr;
          const by = (scy - 1.0) - Math.sin(dp * Math.PI) * hJump;
          const dal = Math.sin(dp * Math.PI) * 0.92;
          if (dal > 0.10) {
            ctx.fillStyle = rgbaStr(fc, dal);
            ctx.fillRect(Math.round(bx), Math.round(by), 1, 1);
          }
        }
      }

      // ── 4. Four Arched Spout Jets + Shedding Spray Beads + Gravity-Accelerated Plunge Columns ──
      const upperArches = [
        [[89.5, 68.0], [74.0, 35.0], [50.0, 80.0], 4, 0.0],
        [[153.0, 68.0], [170.0, 37.0], [186.5, 82.0], 4, 0.42],
      ];
      for (let ai = 0; ai < upperArches.length; ai += 1) {
        const [p0, p1, p2, nBeads, phOff] = upperArches[ai];
        for (let b = 0; b < nBeads; b += 1) {
          const u = (cycleT * 3 + phOff + b / nBeads) % 1;
          const tPos = u * 0.45 + Math.pow(u, 1.35) * 0.55;
          const env = Math.pow(Math.sin(u * Math.PI), 0.55);
          for (let s = 0; s < 3; s += 1) {
            const ts = Math.max(0, tPos - s * 0.045);
            const [bxA, byA] = quadPt(p0, p1, p2, ts);
            const al = env * (s === 0 ? 0.90 : (s === 1 ? 0.64 : 0.36));
            ctx.fillStyle = rgbaStr(s === 0 ? fc : fl, al);
            ctx.fillRect(Math.round(toX(bxA)), Math.round(toY(byA)), 1, 1);
          }
        }
      }

      const archSprays = [
        [51.0, 77.0, -7.0, 12.0, 0.10], [49.5, 80.0, -5.0, 10.0, 0.58],
        [186.0, 79.0, 8.0, 12.0, 0.28], [187.5, 81.0, 6.0, 10.0, 0.76],
      ];
      for (let i = 0; i < archSprays.length; i += 1) {
        const [sx0, sy0, dxS, dyS, sph] = archSprays[i];
        const dp = (cycleT * 4 + sph) % 1;
        const bxA = sx0 + dp * dxS;
        const byA = sy0 + dp * dp * dyS - Math.sin(dp * Math.PI) * 2.5;
        const al = Math.sin(dp * Math.PI) * 0.86;
        if (al > 0.08) {
          ctx.fillStyle = rgbaStr(fc, al);
          ctx.fillRect(Math.round(toX(bxA)), Math.round(toY(byA)), 1, 1);
        }
      }

      const mainStreams = [
        [[83.0, 76.0], [65.0, 80.0], [62.0, 96.0], 61.5, 139.0, 0.08],
        [[166.0, 81.0], [180.0, 85.0], [181.0, 96.0], 181.0, 139.0, 0.54],
      ];
      const colRibbons = [
        [-1.0, 8, 0.05, 5, 0.88], [0.5, 11, 0.40, 6, 0.82],
        [-0.5, 9, 0.74, 5, 0.76], [1.0, 7, 0.22, 6, 0.68],
      ];
      for (let mi = 0; mi < mainStreams.length; mi += 1) {
        const [p0, p1, p2, xColA, yBotA, phOff] = mainStreams[mi];
        for (let b = 0; b < 3; b += 1) {
          const u = (cycleT * 4 + phOff + b / 3) % 1;
          const [bxA, byA] = quadPt(p0, p1, p2, u);
          const al = Math.pow(Math.sin(u * Math.PI), 0.5) * 0.88;
          ctx.fillStyle = rgbaStr(fc, al);
          ctx.fillRect(Math.round(toX(bxA)), Math.round(toY(byA)), 1, 1);
        }
        for (let ri = 0; ri < colRibbons.length; ri += 1) {
          const [xOffA, rLenA, rPh, rSpd, rAl] = colRibbons[ri];
          const u = (cycleT * rSpd + phOff + rPh) % 1;
          const syA = 95 + Math.pow(u, 1.45) * (yBotA - 95);
          const eyA = Math.min(yBotA, syA + rLenA * (0.65 + 0.65 * u));
          if (eyA > syA + 1) {
            const fade = Math.pow(Math.sin(u * Math.PI), 0.45);
            const swayA = Math.sin(phase * 4 + rPh * 8 + ri) * 0.45;
            ctx.fillStyle = rgbaStr(fc, rAl * fade);
            ctx.fillRect(Math.round(toX(xColA + xOffA + swayA)), Math.round(toY(syA)), 1, Math.max(1, Math.round((eyA - syA) * sy)));
          }
        }
      }

      ctx.restore();
    }

    function pushSceneLayerProps(targetCtx, layered, renderList, sceneId, sky, st, animTick) {
      if (!layered || !Array.isArray(layered.props)) return;
      const w = st?.weather || {};
      const cond = String(w.condition || '').toLowerCase();
      const snowIntensity = OUTDOOR_WEATHER_SCENES.has(sceneId) && (w.is_snow || cond === 'snow')
        ? resolveWeatherIntensity(w)
        : '';
      for (const prop of layered.props) {
        const skin = prop.sprite ? getSkinOverride(`prop:${sceneId}/${prop.sprite}`) : null;
        renderList.push({
          footY: prop.footY,
          draw: () => {
            targetCtx.save();
            if (skin) {
              const sc = skin.meta.scale || 1.0;
              const offY = skin.meta.offsetY || 0;
              const natW = skin.img.naturalWidth;
              const natH = skin.img.naturalHeight;
              const boxW = prop.w * sc;
              const boxH = prop.h * sc;
              const fit = Math.min(boxW / natW, boxH / natH);
              const dw = natW * fit;
              const dh = natH * fit;
              const dx = prop.x + (prop.w - dw) / 2;
              const dy = prop.y + prop.h - dh + offY;
              targetCtx.imageSmoothingEnabled = natW > 128;
              targetCtx.imageSmoothingQuality = 'high';
              targetCtx.drawImage(skin.img, dx, dy, dw, dh);
            } else {
              targetCtx.imageSmoothingEnabled = false;
              targetCtx.drawImage(prop.img, prop.x, prop.y, prop.w, prop.h);
              if (snowIntensity && prop.file) {
                drawSnowOverlayOnSprite(targetCtx, prop.file, prop.x, prop.y, prop.w, prop.h, snowIntensity);
              }
            }
            targetCtx.restore();
            if (sceneId === 'town' && prop.id === 'fountain') {
              drawPelicanFountainWaterV6(targetCtx, prop, sky, st, animTick);
            }
          },
        });
      }
    }
    loadAsset('whaleIdle', `${base}whale_idle_16x16.png`);
    loadAsset('whaleRun', `${base}whale_run_16x16.png`);
    loadAsset('whalePhone', `${base}whale_phone_16x16.png`);
    loadAsset('whaleSit', `${base}whale_sit_16x16.png`);
    loadAsset('playerIdle', `${base}player_idle_16x16.png`);
    loadAsset('playerRun', `${base}player_run_16x16.png`);

    const bgCache = {
      home: { key: '', canvas: null },
      town: { key: '', canvas: null },
      sandbox: { key: '', canvas: null },
      west_peninsula: { key: '', canvas: null },
    };
    const customImages = { themeId: 'limezu_cozy', home: null, town: null, sandbox: null, west_peninsula: null };
    let transition = null;

    function setThemeImages(themeId, images) {
      customImages.themeId = String(themeId || 'limezu_cozy');
      customImages.home = images?.home || null;
      customImages.town = images?.town || null;
      bgCache.home.key = '';
      bgCache.town.key = '';
      bgCache.sandbox.key = '';
      bgCache.west_peninsula.key = '';
    }

    function startTransition(bannerTitle, bannerSub, onSwap) {
      transition = {
        bannerTitle: String(bannerTitle || ''),
        bannerSub: String(bannerSub || ''),
        onSwap,
        swapped: false,
        startedAt: Date.now(),
        durationMs: 650,
      };
    }

    function bakeHomeGround(ctx, sky, state) {
      const def = SCENES.home;
      const W = def.cols * TILE;
      const H = def.rows * TILE;
      const rb = assets.roomBuilder;
      const it = assets.interiors;

      // Architectural dark exterior void highlighting non-rectangular stepped loft shape!
      px(ctx, 0, 0, W, H, '#181a22');

      // Subtle architectural drop shadow around outer silhouette
      for (let ty = 0; ty < def.rows; ty += 1) {
        for (let tx = 0; tx < def.cols; tx += 1) {
          if ((HOME_FLOOR_MASK[ty]?.[tx] || 0) > 0) {
            px(ctx, tx * TILE - 3, ty * TILE - 3, TILE + 6, TILE + 6, '#2b2d3b');
          }
        }
      }

      // Draw each wing's distinct flooring
      for (let ty = 0; ty < def.rows; ty += 1) {
        for (let tx = 0; tx < def.cols; tx += 1) {
          const z = HOME_FLOOR_MASK[ty]?.[tx] || 0;
          if (!z) continue;
          if (rb?.complete) {
            if (z === 1) blit(ctx, rb, 14 + (tx % 2), 11 + (ty % 2), tx, ty);       // Bedroom warm carpet
            else if (z === 2) blit(ctx, rb, 11 + (tx % 2), 7 + (ty % 2), tx, ty);   // Sunroom cream sunlit tiles
            else if (z === 5) blit(ctx, rb, 11 + (tx % 2), 11 + (ty % 2), tx, ty);  // Entryway cool slate tiles
            else blit(ctx, rb, 11 + (tx % 3), 13 + (ty % 2), tx, ty);               // Herringbone warm wood
          } else {
            px(ctx, tx * TILE, ty * TILE, TILE, TILE, z === 1 ? '#bfb5a4' : z === 2 ? '#e6dec6' : '#c69262');
          }
        }
      }

      // Draw REAL north walls above each northern room face + interior partition walls!
      const drawWallStrip = (x0, x1, topY, wallStyleRow) => {
        for (let tx = x0; tx <= x1; tx += 1) {
          if (rb?.complete) {
            blit(ctx, rb, 1, wallStyleRow, tx, topY);
            blit(ctx, rb, 1, wallStyleRow + 1, tx, topY + 1);
          } else {
            px(ctx, tx * TILE, topY * TILE, TILE, 32, '#e3d5be');
          }
          // Floor AO shadow right beneath wall
          px(ctx, tx * TILE, (topY + 2) * TILE, TILE, 4, 'rgba(24, 18, 14, 0.22)');
        }
      };

      // North walls for Wing A (Bedroom), Wing B (Recessed Sunroom), Wing C (Study)
      drawWallStrip(2, 8, 1, 19);    // Bedroom warm neutral wainscoting
      drawWallStrip(10, 16, 2, 9);   // Sunroom soft mint-cream conservatory wall
      drawWallStrip(18, 25, 1, 11);  // Study warm wood paneling

      // Interior Partition Walls (real architectural dividers with crisp white/dark ceiling caps & doorway frames!)
      const drawPartitionColumn = (tx, y0, y1) => {
        for (let ty = y0; ty <= y1; ty += 1) {
          px(ctx, tx * TILE + 2, ty * TILE, TILE - 4, TILE, '#323544');
          px(ctx, tx * TILE + 4, ty * TILE, TILE - 8, TILE, '#e5dccb');
        }
        // Wall end-cap trim
        px(ctx, tx * TILE + 2, y1 * TILE + TILE - 4, TILE - 4, 4, '#6e523a');
      };
      const drawPartitionRow = (x0, x1, ty) => {
        for (let tx = x0; tx <= x1; tx += 1) {
          if (rb?.complete) {
            blit(ctx, rb, 1, 19, tx, ty);
          } else {
            px(ctx, tx * TILE, ty * TILE, TILE, TILE, '#d8cab4');
          }
          px(ctx, tx * TILE, ty * TILE, TILE, 4, '#323544');
          px(ctx, tx * TILE, (ty + 1) * TILE, TILE, 4, 'rgba(24, 18, 14, 0.2)');
        }
      };

      // Wing A <-> Wing B divider (open archway at ty 6..7)
      drawPartitionColumn(9, 1, 5);
      drawPartitionColumn(9, 8, 9);
      // Wing A <-> Wing D divider (open archway at tx 6..7)
      drawPartitionRow(2, 5, 9);
      drawPartitionRow(8, 8, 9);
      // Wing B <-> Wing C divider (open archway at ty 6..8)
      drawPartitionColumn(17, 1, 5);
      drawPartitionColumn(17, 9, 9);
      // Wing C <-> Wing E divider (open archway at tx 20..21)
      drawPartitionRow(18, 19, 10);
      drawPartitionRow(22, 24, 10);
      // Wing D <-> Wing E divider (open archway at ty 13..15)
      drawPartitionColumn(17, 11, 12);
      drawPartitionColumn(17, 16, 17);

      // Floor rugs
      if (it?.complete) {
        blit(ctx, it, 0, 42, 3, 6, 3, 2);     // Bedroom sage rug
        blit(ctx, it, 7, 15, 8, 13, 4, 3);    // Living room ornate Persian rug
        blit(ctx, it, 11, 18, 19, 15, 2, 1);  // Entryway green welcome mat
      }

      // Live sky behind BOTH sunroom bay windows (tx 10..12 & tx 14..16, ty 2..3)
      for (const wx of [10, 14]) {
        px(ctx, wx * TILE + 2, 2 * TILE + 2, 3 * TILE - 4, 2 * TILE - 4, sky.skyTop);
        px(ctx, wx * TILE + 2, 3 * TILE, 3 * TILE - 4, TILE - 2, sky.skyBot);
      }

      if (it?.complete) {
        // Wing A · Bedroom
        blit(ctx, it, 8, 22, 3, 1, 2, 2);     // Painting above bed
        blit(ctx, it, 10, 1, 2, 3, 3, 3);     // Cozy blue bed
        blit(ctx, it, 14, 54, 5, 3, 1, 1);    // Bedside lamp
        blit(ctx, it, 7, 48, 6, 2, 2, 3);     // Wooden wardrobe
        blit(ctx, it, 9, 66, 8, 3, 1, 2);     // Standing mirror

        // Wing B · Recessed Glass Sunroom Conservatory
        blit(ctx, it, 4, 24, 10, 2, 3, 2);    // Left bay window w/ curtains
        blit(ctx, it, 4, 24, 14, 2, 3, 2);    // Right bay window w/ curtains
        blit(ctx, it, 10, 47, 12, 2, 2, 1);   // Fairy string lights
        blit(ctx, it, 10, 44, 10, 4, 2, 2);   // Potted ficus
        blit(ctx, it, 12, 45, 16, 4, 1, 1);   // Potted plant
        blit(ctx, it, 7, 13, 12, 6, 3, 1);    // Sunroom tea table
        blit(ctx, it, 12, 13, 13, 6, 1, 1);   // Tea & pastry plate

        // Wing C · Study & Collectible Gallery
        blit(ctx, it, 0, 41, 18, 1, 2, 1);    // Corkboard (home:wall)
        blit(ctx, it, 10, 66, 21, 1, 2, 2);   // World map
        blit(ctx, it, 10, 47, 23, 1, 2, 1);   // Fairy lights
        blit(ctx, it, 10, 68, 18, 3, 2, 2);   // Display bookcase L
        blit(ctx, it, 12, 68, 20, 3, 2, 2);   // Display bookcase M
        blit(ctx, it, 14, 68, 22, 3, 2, 2);   // Display bookcase R
        blit(ctx, it, 12, 66, 25, 4, 1, 2);   // Vintage globe
        blit(ctx, it, 5, 10, 21, 6, 3, 2);    // Computer desk base
        blit(ctx, it, 13, 3, 21, 5, 2, 2);    // Modern PC monitor
        blit(ctx, it, 5, 36, 23, 6, 2, 2);    // Open study book desk

        // Wing D · Sunken Fireplace Living Room + User's Dual-Monitor Workstation!
        blit(ctx, it, 4, 68, 5, 11, 2, 2);    // Stone fireplace
        blit(ctx, it, 12, 54, 7, 11, 1, 2);   // Standing floor lamp beside sofa
        blit(ctx, it, 4, 72, 8, 12, 3, 2);    // Plush cream 3-seat sofa
        blit(ctx, it, 7, 13, 8, 15, 3, 1);    // Coffee table
        blit(ctx, it, 11, 14, 9, 15, 1, 1);   // Strawberry cake
        blit(ctx, it, 10, 44, 5, 15, 2, 2);   // Living corner ficus

        // User's Dedicated Dual-Monitor Creator/Gaming Workstation (tx 13..15, ty 11..12)
        const wx0 = 13 * TILE;
        const wy0 = 11 * TILE;
        // Desk shadow + dark walnut top & oak trim
        px(ctx, wx0 + 1, wy0 + 20, 46, 8, 'rgba(18, 16, 22, 0.28)');
        px(ctx, wx0 + 1, wy0 + 6, 46, 17, '#3f2e22');
        px(ctx, wx0 + 2, wy0 + 7, 44, 13, '#5c4230');
        px(ctx, wx0 + 2, wy0 + 7, 44, 2, '#7c5b43');
        // Desk legs
        px(ctx, wx0 + 3, wy0 + 23, 3, 6, '#2b2018');
        px(ctx, wx0 + 42, wy0 + 23, 3, 6, '#2b2018');
        // Left Ultra-Wide Code Monitor + Right Status Monitor
        px(ctx, wx0 + 4, wy0 - 1, 18, 12, '#1e293b');
        px(ctx, wx0 + 5, wy0, 16, 9, '#0f172a');
        px(ctx, wx0 + 11, wy0 + 11, 4, 2, '#475569');
        px(ctx, wx0 + 24, wy0, 14, 11, '#1e293b');
        px(ctx, wx0 + 25, wy0 + 1, 12, 8, '#0f172a');
        px(ctx, wx0 + 29, wy0 + 11, 4, 2, '#475569');
        // Deskmat + RGB Mechanical Keyboard + Mouse + Coaster Spot (for Whale Maid's hot tea!)
        px(ctx, wx0 + 6, wy0 + 13, 28, 6, '#1e2433');
        px(ctx, wx0 + 8, wy0 + 14, 16, 4, '#334155');
        px(ctx, wx0 + 9, wy0 + 15, 14, 1, '#38bdf8');
        px(ctx, wx0 + 9, wy0 + 17, 14, 1, '#a78bfa');
        px(ctx, wx0 + 27, wy0 + 15, 4, 3, '#64748b');
        // Warm cork coaster on right side of desk
        px(ctx, wx0 + 37, wy0 + 14, 7, 5, '#b07b4f');
        px(ctx, wx0 + 38, wy0 + 15, 5, 3, '#c99463');
        // Ergonomic swivel chair tucked slightly in front (tx 14, ty 12..13)
        px(ctx, wx0 + 17, wy0 + 22, 12, 8, '#1e293b');
        px(ctx, wx0 + 18, wy0 + 23, 10, 5, '#334155');
        px(ctx, wx0 + 19, wy0 + 21, 8, 2, '#38bdf8');

        // Wing E · Tiled Entryway Foyer & REAL Double-Panel Wooden Door!
        blitRect(ctx, it, 64, 880, 32, 32, 18 * TILE, 11 * TILE, 32, 32);  // Clean intact dresser
        blit(ctx, it, 13, 44, 22, 11, 2, 2);  // Potted palm
        blitRect(ctx, it, 80, 416, 32, 32, 20 * TILE, 16 * TILE, 32, 32);  // REAL wood double exit door!
      }

      // Draw real gifted shelf item pixel icons onto the Study Display Bookcase!
      const shelfItems = Array.isArray(state?.shelf_items) ? state.shelf_items : [];
      for (let i = 0; i < Math.min(6, shelfItems.length); i += 1) {
        const item = shelfItems[shelfItems.length - 1 - i];
        const sx = 18 * TILE + 5 + i * 15;
        const sy = 3 * TILE + 6;
        drawShelfGiftIcon(ctx, item.icon || 'whale', sx, sy, it);
      }
    }

    function drawFenceRect(ctx, sv, x0, y0, x1, y1, gateLeftY) {
      if (!sv?.complete) return;
      // Top fence rail
      blit(ctx, sv, 4, 15, x0, y0);
      for (let x = x0 + 1; x < x1; x += 1) blit(ctx, sv, 5, 15, x, y0);
      blit(ctx, sv, 6, 15, x1, y0);
      // Bottom fence rail
      blit(ctx, sv, 4, 17, x0, y1);
      for (let x = x0 + 1; x < x1; x += 1) blit(ctx, sv, 5, 17, x, y1);
      blit(ctx, sv, 6, 17, x1, y1);
      // Left & right rails (leave an inviting open gate on west side!)
      for (let y = y0 + 1; y < y1; y += 1) {
        if (y !== gateLeftY) blit(ctx, sv, 4, 16, x0, y);
        blit(ctx, sv, 6, 16, x1, y);
      }
    }

    function drawWaterbirdFountainBase(ctx, bx, by) {
      // 48x48px Carved Stone Octagonal Plaza Fountain topped by a White-Marble Waterbird Statue!
      const cx = bx + 24;
      const cy = by + 26;
      // Soft ambient ground shadow
      px(ctx, cx - 22, cy - 11, 44, 27, 'rgba(20, 28, 38, 0.24)');
      px(ctx, cx - 18, cy - 15, 36, 34, 'rgba(20, 28, 38, 0.20)');

      // Stepped carved octagonal stone curb
      px(ctx, cx - 20, cy - 12, 40, 24, '#475569');
      px(ctx, cx - 16, cy - 16, 32, 32, '#475569');
      px(ctx, cx - 19, cy - 11, 38, 22, '#94a3b8');
      px(ctx, cx - 15, cy - 15, 30, 30, '#94a3b8');
      px(ctx, cx - 18, cy - 10, 36, 18, '#cbd5e1');
      px(ctx, cx - 14, cy - 14, 28, 26, '#cbd5e1');
      // Subtle top stone rim highlight
      px(ctx, cx - 13, cy - 14, 26, 2, '#f1f5f9');

      // Sparkling turquoise circular fountain pool
      px(ctx, cx - 15, cy - 8, 30, 16, '#1f98ca');
      px(ctx, cx - 12, cy - 11, 24, 22, '#1f98ca');
      px(ctx, cx - 13, cy - 7, 26, 14, '#38bdf8');
      px(ctx, cx - 10, cy - 10, 20, 20, '#38bdf8');
      px(ctx, cx - 11, cy - 9, 22, 2, '#7dd3fc');

      // Central sculpted marble pedestal & upper scallop water bowl
      px(ctx, cx - 4, cy - 4, 8, 9, '#94a3b8');
      px(ctx, cx - 3, cy - 4, 6, 8, '#cbd5e1');
      px(ctx, cx - 9, cy - 9, 18, 6, '#64748b');
      px(ctx, cx - 8, cy - 10, 16, 5, '#e2e8f0');
      px(ctx, cx - 7, cy - 10, 14, 3, '#67e8f9');

      // Graceful White-Marble Pixel Waterbird (Heron / Swan) Statue perched atop the bowl!
      // Slender legs + plump feathered body + folded wing
      px(ctx, cx - 2, cy - 13, 1, 4, '#64748b');
      px(ctx, cx + 1, cy - 13, 1, 4, '#64748b');
      px(ctx, cx - 6, cy - 17, 11, 5, '#cbd5e1');
      px(ctx, cx - 5, cy - 18, 9, 4, '#f8fafc');
      px(ctx, cx - 4, cy - 16, 6, 2, '#e2e8f0'); // Folded wing contour
      px(ctx, cx - 7, cy - 18, 3, 2, '#e2e8f0'); // Tail feathers
      // Graceful S-curved neck + head + dark eye + skyward golden beak!
      px(ctx, cx + 2, cy - 23, 3, 6, '#f8fafc');
      px(ctx, cx + 1, cy - 24, 4, 3, '#ffffff');
      px(ctx, cx + 4, cy - 23, 1, 1, '#1e293b'); // Crisp stone eye
      px(ctx, cx + 5, cy - 25, 3, 2, '#f59e0b'); // Golden beak tilted skyward!
      px(ctx, cx + 7, cy - 26, 2, 1, '#fbbf24');
    }

    function drawArchedWoodenBridge(ctx, tx0 = 8, ty0 = 24, tw = 2, th = 5) {
      const x0 = tx0 * TILE;
      const y0 = ty0 * TILE;
      const w = tw * TILE;
      const h = th * TILE;

      px(ctx, x0 - 2, y0 + 16, w + 4, h - 32, 'rgba(12, 34, 58, 0.24)');
      for (const py of [y0 + 20, y0 + 42, y0 + 60]) {
        px(ctx, x0 + 2, py, 4, 10, '#422a1a');
        px(ctx, x0 + w - 6, py, 4, 10, '#422a1a');
      }

      px(ctx, x0 + 1, y0 + 2, w - 2, h - 4, '#5e3a20');
      for (let py = y0 + 4; py < y0 + h - 4; py += 5) {
        const rel = Math.abs((py - (y0 + h / 2)) / (h / 2));
        const plankCol = rel < 0.35 ? '#d09458' : (rel < 0.7 ? '#b87c44' : '#9c6635');
        px(ctx, x0 + 3, py, w - 6, 4, plankCol);
        px(ctx, x0 + 3, py + 4, w - 6, 1, '#6b4226');
      }

      px(ctx, x0 + 1, y0 + 3, 3, h - 6, '#7a4b29');
      px(ctx, x0 + 2, y0 + 3, 1, h - 6, '#d9a46c');
      px(ctx, x0 + w - 4, y0 + 3, 3, h - 6, '#7a4b29');
      px(ctx, x0 + w - 3, y0 + 3, 1, h - 6, '#d9a46c');
      for (const postY of [y0 + 2, y0 + 22, y0 + 42, y0 + 60, y0 + h - 7]) {
        px(ctx, x0, postY, 5, 5, '#4b2d18');
        px(ctx, x0 + 1, postY + 1, 3, 3, '#c88c52');
        px(ctx, x0 + w - 5, postY, 5, 5, '#4b2d18');
        px(ctx, x0 + w - 4, postY + 1, 3, 3, '#c88c52');
      }
    }

    function drawHorizontalBridge(ctx, tx0, ty0, tw, th) {
      // Hand-crafted wide horizontal arched cedar bridge spanning West River -> West Lighthouse Peninsula!
      const x0 = tx0 * TILE;
      const y0 = ty0 * TILE;
      const w = tw * TILE;
      const h = th * TILE;
      px(ctx, x0 + 6, y0 + h - 2, w - 12, 8, 'rgba(12, 34, 58, 0.26)');
      for (let px0 = x0 + 12; px0 < x0 + w - 10; px0 += 22) {
        px(ctx, px0, y0 + h - 2, 5, 10, '#422a1a');
      }
      px(ctx, x0 + 1, y0 + 2, w - 2, h - 4, '#5e3a20');
      for (let px0 = x0 + 3; px0 < x0 + w - 4; px0 += 5) {
        const rel = Math.abs((px0 - (x0 + w / 2)) / (w / 2));
        const col = rel < 0.35 ? '#d69c5e' : (rel < 0.7 ? '#bc8147' : '#a16b38');
        px(ctx, px0, y0 + 4, 4, h - 8, col);
        px(ctx, px0 + 4, y0 + 4, 1, h - 8, '#6b4226');
      }
      // Top & bottom curved wooden handrails + bollards + bridgehead lanterns!
      px(ctx, x0 + 2, y0 + 2, w - 4, 3, '#7a4b29');
      px(ctx, x0 + 2, y0 + 3, w - 4, 1, '#e0ac73');
      px(ctx, x0 + 2, y0 + h - 5, w - 4, 3, '#7a4b29');
      px(ctx, x0 + 2, y0 + h - 4, w - 4, 1, '#e0ac73');
      for (let bx = x0 + 2; bx <= x0 + w - 7; bx += 22) {
        px(ctx, bx, y0, 5, 6, '#4b2d18');
        px(ctx, bx + 1, y0 + 1, 3, 3, '#d49a60');
        px(ctx, bx, y0 + h - 6, 5, 6, '#4b2d18');
        px(ctx, bx + 1, y0 + h - 5, 3, 3, '#d49a60');
      }
    }

    function drawPostOffice(ctx, tx0, ty0) {
      // Cobalt-slate roof Time-Delayed Post Office (`tx 27..31, ty 4..7`, 80×64px)
      const x = tx0 * TILE;
      const y = ty0 * TILE;
      px(ctx, x - 2, y + 54, 84, 11, 'rgba(18, 24, 38, 0.24)');
      // Cream timber lower facade & stone foundation
      px(ctx, x + 3, y + 26, 74, 32, '#f3e5c8');
      px(ctx, x + 3, y + 53, 74, 6, '#94a3b8');
      px(ctx, x + 3, y + 26, 4, 32, '#d8c39b');
      px(ctx, x + 73, y + 26, 4, 32, '#d8c39b');
      // Pitched slate-blue shingle roof
      px(ctx, x - 2, y + 14, 84, 15, '#2b4c7e');
      px(ctx, x + 3, y + 6, 74, 10, '#365f9b');
      px(ctx, x + 10, y + 1, 60, 6, '#4876b5');
      for (let rx = x + 2; rx < x + 78; rx += 8) {
        px(ctx, rx, y + 20, 6, 2, '#1e3a5f');
        px(ctx, rx + 3, y + 12, 5, 2, '#284a77');
      }
      // Gable brass clock & envelope emblem
      px(ctx, x + 34, y + 9, 12, 12, '#fef3c7');
      px(ctx, x + 35, y + 10, 10, 10, '#ffffff');
      px(ctx, x + 39, y + 11, 2, 5, '#1e293b');
      px(ctx, x + 39, y + 14, 4, 1, '#1e293b');
      // Warm glazed windows & arched oak post door
      px(ctx, x + 10, y + 34, 16, 12, '#334155');
      px(ctx, x + 12, y + 36, 12, 8, '#fde68a');
      px(ctx, x + 54, y + 34, 16, 12, '#334155');
      px(ctx, x + 56, y + 36, 12, 8, '#fde68a');
      px(ctx, x + 32, y + 35, 16, 24, '#6b4226');
      px(ctx, x + 34, y + 37, 12, 10, '#bae6fd');
      px(ctx, x + 44, y + 48, 2, 3, '#fbbf24');
      // Crisp Crimson Vintage Pillar Postbox on porch!
      px(ctx, x + 6, y + 48, 8, 13, '#dc2626');
      px(ctx, x + 5, y + 46, 10, 3, '#991b1b');
      px(ctx, x + 8, y + 51, 4, 2, '#1e293b');
    }

    function drawVinylKiosk(ctx, tx0, ty0) {
      // Warm Cedar Street Vinyl Music Pavilion (`tx 35..38, ty 5..8`, 64×64px)
      const x = tx0 * TILE;
      const y = ty0 * TILE;
      px(ctx, x - 1, y + 53, 66, 10, 'rgba(18, 24, 38, 0.24)');
      // Warm walnut booth walls + counter + vinyl record shelf
      px(ctx, x + 4, y + 24, 56, 32, '#8b5a34');
      px(ctx, x + 7, y + 27, 50, 17, '#1e2436');
      // Colorful album sleeves displayed inside window
      for (let i = 0; i < 5; i += 1) {
        const cols = ['#f472b6', '#38bdf8', '#fbbf24', '#34d399', '#a78bfa'];
        px(ctx, x + 10 + i * 9, y + 31, 7, 9, cols[i]);
        px(ctx, x + 12 + i * 9, y + 33, 3, 3, '#fffbeb');
      }
      // Counter ledge
      px(ctx, x + 3, y + 44, 58, 4, '#d69f66');
      px(ctx, x + 6, y + 48, 52, 8, '#6e4323');
      // Striped retro awning & rooftop vinyl emblem!
      for (let i = 0; i < 8; i += 1) {
        px(ctx, x + i * 8, y + 14, 8, 11, i % 2 === 0 ? '#e11d48' : '#fef3c7');
      }
      px(ctx, x + 2, y + 7, 60, 8, '#4c2c1a');
      // Iconic vinyl record sign perched atop the kiosk
      px(ctx, x + 23, y + 1, 18, 13, '#0f172a');
      px(ctx, x + 25, y + 2, 14, 11, '#1e293b');
      px(ctx, x + 29, y + 5, 6, 5, '#f43f5e');
      px(ctx, x + 31, y + 7, 2, 1, '#fef08a');
    }

    function drawNeighborCottage(ctx, tx0, ty0, roofMain, roofHi, nameTag) {
      // Cozy East Street Resident Cottage (64×64px, 4×4 tiles)
      const x = tx0 * TILE;
      const y = ty0 * TILE;
      px(ctx, x - 2, y + 52, 68, 11, 'rgba(18, 24, 38, 0.24)');
      px(ctx, x + 4, y + 26, 56, 30, '#f5ebd6');
      px(ctx, x + 4, y + 51, 56, 5, '#9ca3af');
      // Pitched cozy roof + chimney
      px(ctx, x + 48, y + 4, 8, 14, '#7c5339');
      px(ctx, x - 1, y + 15, 66, 13, roofMain);
      px(ctx, x + 4, y + 8, 56, 8, roofHi);
      px(ctx, x + 12, y + 3, 40, 6, roofHi);
      // Warm windows with flowerboxes + oak front door
      px(ctx, x + 9, y + 33, 13, 11, '#475569');
      px(ctx, x + 11, y + 35, 9, 7, '#fde68a');
      px(ctx, x + 8, y + 44, 15, 4, '#6b4226');
      px(ctx, x + 10, y + 42, 3, 2, '#fb7185');
      px(ctx, x + 15, y + 42, 3, 2, '#facc15');
      px(ctx, x + 42, y + 33, 13, 11, '#475569');
      px(ctx, x + 44, y + 35, 9, 7, '#fde68a');
      px(ctx, x + 26, y + 36, 12, 20, '#7c4a26');
      px(ctx, x + 35, y + 46, 2, 2, '#fbbf24');
      // Cute garden mailbox & wooden nameplate
      px(ctx, x + 56, y + 46, 6, 9, '#475569');
      px(ctx, x + 55, y + 45, 8, 4, roofMain);
      if (nameTag) {
        px(ctx, x + 16, y + 24, 32, 8, '#5c3a21');
        px(ctx, x + 17, y + 25, 30, 6, '#f6e7c8');
      }
    }

    function drawBulletinBoard(ctx, tx0, ty0) {
      const x = tx0 * TILE + 2;
      const y = ty0 * TILE + 4;
      px(ctx, x + 1, y + 22, 26, 4, 'rgba(18, 24, 38, 0.24)');
      px(ctx, x + 4, y + 10, 3, 14, '#5e3a20');
      px(ctx, x + 21, y + 10, 3, 14, '#5e3a20');
      px(ctx, x, y + 2, 28, 16, '#6b4226');
      px(ctx, x + 2, y + 4, 24, 12, '#c89b62');
      // Pinned pastel town notices!
      px(ctx, x + 4, y + 6, 6, 7, '#fef9c3');
      px(ctx, x + 12, y + 5, 7, 8, '#e0f2fe');
      px(ctx, x + 20, y + 7, 5, 6, '#fce7f3');
      px(ctx, x + 6, y + 5, 2, 2, '#ef4444');
      px(ctx, x + 15, y + 4, 2, 2, '#3b82f6');
      // Small shingle canopy top
      px(ctx, x - 2, y, 32, 3, '#4b2d18');
    }

    function drawValleyArchway(ctx, x, y, vertical = true) {
      // Hand-crafted Wooden Archway Portal Gate between Town <-> Sandbox!
      if (vertical) {
        px(ctx, x + 2, y + 2, 8, 12, '#5e3a20');
        px(ctx, x + 2, y + 54, 8, 12, '#5e3a20');
        px(ctx, x, y + 8, 12, 4, '#8a5730');
        px(ctx, x, y + 58, 12, 4, '#8a5730');
        // Hanging warm archway lantern on top pillar
        px(ctx, x + 3, y + 14, 5, 6, '#fde047');
        px(ctx, x + 3, y + 48, 5, 6, '#fde047');
        // Wooden directional arrow signpost
        px(ctx, x + 1, y - 4, 16, 8, '#7c4a26');
        px(ctx, x + 2, y - 3, 14, 6, '#efe0be');
      } else {
        px(ctx, x + 2, y, 8, 60, '#5e3a20');
      }
    }

    function drawFerryDock(ctx, tx0, ty0) {
      // South Bay Expansion Ferry Pier + Moored Rowboat + Expansion Route Sign (`tx 31..35, ty 32..36`)
      const x = tx0 * TILE;
      const y = ty0 * TILE;
      // Timber pier planks jutting into bay (`tx 32..34, ty 32..35`)
      px(ctx, x + 16, y, 48, 62, '#6b4226');
      for (let py = y + 2; py < y + 60; py += 5) {
        px(ctx, x + 18, py, 44, 4, py % 10 === 2 ? '#c2884f' : '#b27842');
      }
      // Corner bollards & warm dock lantern
      for (const [bx, by] of [[x + 16, y + 2], [x + 59, y + 2], [x + 16, y + 56], [x + 59, y + 56]]) {
        px(ctx, bx, by, 5, 6, '#4b2d18');
        px(ctx, bx + 1, by + 1, 3, 3, '#d49a60');
      }
      px(ctx, x + 59, y + 46, 5, 10, '#1e293b');
      px(ctx, x + 60, y + 48, 3, 4, '#fde047');
      // Moored white-and-blue wooden rowboat bobbing beside the pier
      px(ctx, x + 2, y + 36, 14, 24, '#f8fafc');
      px(ctx, x + 4, y + 38, 10, 20, '#38bdf8');
      px(ctx, x + 5, y + 44, 8, 4, '#b87c44');
      px(ctx, x + 5, y + 52, 8, 3, '#b87c44');
    }

    function drawScenicEmptyPlotPad(ctx, sv, tx, ty, w, h, style) {
      const x0 = tx * TILE;
      const y0 = ty * TILE;
      const pw = w * TILE;
      const ph = h * TILE;
      if (style === 'market_rug') {
        px(ctx, x0 + 2, y0 + 3, pw - 4, ph - 5, 'rgba(138, 102, 62, 0.28)');
        px(ctx, x0 + 4, y0 + 4, pw - 8, ph - 8, '#dec293');
        px(ctx, x0 + 6, y0 + 6, pw - 12, ph - 12, '#efe0be');
        px(ctx, x0 + 6, y0 + 8, pw - 12, 2, '#d49a6a');
        px(ctx, x0 + 6, y0 + ph - 10, pw - 12, 2, '#d49a6a');
        for (const [cx0, cy0] of [[x0 + 3, y0 + 3], [x0 + pw - 6, y0 + 3], [x0 + 3, y0 + ph - 6], [x0 + pw - 6, y0 + ph - 6]]) {
          px(ctx, cx0, cy0, 3, 3, '#7c4a26');
        }
        return;
      }
      px(ctx, x0 + 6, y0 + 5, pw - 12, ph - 10, 'rgba(176, 228, 126, 0.24)');
      px(ctx, x0 + 10, y0 + 9, pw - 20, ph - 18, 'rgba(218, 198, 152, 0.34)');
      px(ctx, x0 + 8, y0 + 8, 4, 3, '#cbd5e1');
      px(ctx, x0 + pw - 12, y0 + 8, 4, 3, '#cbd5e1');
      px(ctx, x0 + 8, y0 + ph - 11, 4, 3, '#cbd5e1');
      px(ctx, x0 + pw - 12, y0 + ph - 11, 4, 3, '#cbd5e1');
      if (sv?.complete) {
        blit(ctx, sv, 2, 13, tx, ty + h - 1);
      }
      px(ctx, x0 + pw - 11, y0 + ph - 13, 2, 8, '#6b4226');
      px(ctx, x0 + pw - 15, y0 + ph - 16, 10, 5, '#b67d47');
      px(ctx, x0 + pw - 14, y0 + ph - 15, 8, 3, '#ebd4a7');
    }

    function bakeTownGround(ctx, weather) {
      const def = SCENES.town;
      const sv = assets.serene;
      const isSnow = Boolean(weather?.is_snow || weather?.condition === 'snow');
      const streetLamps = [
        [17, 14], [25, 14], [17, 20], [25, 20],
        [20, 9], [27, 20], [34, 15], [13, 20], [42, 15], [31, 30],
      ];

      // 1. Multi-layered textured meadow grass base
      for (let ty = 0; ty < def.rows; ty += 1) {
        for (let tx = 0; tx < def.cols; tx += 1) {
          const hash = (tx * 73 + ty * 137 + (tx * ty) * 19) & 255;
          if (sv?.complete) {
            blit(ctx, sv, 3 + (hash % 3), 0, tx, ty);
          } else {
            px(ctx, tx * TILE, ty * TILE, TILE, TILE, '#74b861');
          }
          if (hash % 7 === 0) {
            px(ctx, tx * TILE + 2, ty * TILE + 2, 12, 12, 'rgba(176, 232, 114, 0.14)');
          } else if (hash % 11 === 0) {
            px(ctx, tx * TILE + 1, ty * TILE + 3, 13, 10, 'rgba(48, 106, 52, 0.10)');
          }
          if (
            ty > townCliffBottomY(tx)
            && ty < townSouthShoreY(tx)
            && tx > townWestRiverMaxX(ty)
            && tx < townEastHillMinX(ty)
            && !isTownRoad(tx, ty)
            && !isTownWater(tx, ty)
            && !isTownBeach(tx, ty)
          ) {
            if (hash % 5 === 1) {
              const gx = tx * TILE + 3 + (hash % 8);
              const gy = ty * TILE + 5 + ((hash >> 3) % 7);
              px(ctx, gx, gy, 1, 3, '#4c8c42');
              px(ctx, gx + 1, gy + 1, 1, 2, '#99dc6e');
              px(ctx, gx + 2, gy, 1, 3, '#589c4c');
            } else if (hash % 9 === 2) {
              const cx0 = tx * TILE + 4 + (hash % 7);
              const cy0 = ty * TILE + 4 + ((hash >> 2) % 7);
              px(ctx, cx0, cy0 + 1, 3, 1, '#589949');
              px(ctx, cx0 + 1, cy0, 1, 3, '#a4e378');
            }
          }
        }
      }

      // 2. Organic Winding Dirt Footpaths & Rounded Cobblestone Waterbird Plaza!
      for (let ty = 3; ty < def.rows - 3; ty += 1) {
        for (let tx = 3; tx < def.cols; tx += 1) {
          if (!isTownRoad(tx, ty)) continue;
          const x0 = tx * TILE;
          const y0 = ty * TILE;
          const hash = (tx * 37 + ty * 61) & 255;
          if (sv?.complete) {
            const dirtCol = hash % 4 === 0 ? 9 : 10;
            const dirtRow = dirtCol === 9 ? (1 + (hash % 3)) : 2;
            blit(ctx, sv, dirtCol, dirtRow, tx, ty);
          } else {
            px(ctx, x0, y0, TILE, TILE, '#cfa468');
          }

          const inAlley = ty >= 9 && ty <= 10 && tx >= 15 && tx <= 38;
          if (sv?.complete && (isTownSquare(tx, ty) || inAlley || hash % 7 === 0)) {
            blit(ctx, sv, (tx + ty) % 3, 3 + (ty % 2), tx, ty);
          }

          const rN = isTownRoad(tx, ty - 1);
          const rS = isTownRoad(tx, ty + 1);
          const rW = isTownRoad(tx - 1, ty);
          const rE = isTownRoad(tx + 1, ty);
          if (!rN) {
            for (let i = 0; i < 16; i += 2) {
              const d = ((tx * 5 + i) % 4 === 0) ? 3 : 2;
              px(ctx, x0 + i, y0, 2, d, '#6fb25d');
              px(ctx, x0 + i, y0 + d, 2, 1, '#9c7848');
            }
          }
          if (!rS) {
            for (let i = 0; i < 16; i += 2) {
              const d = ((tx * 7 + i) % 4 === 0) ? 3 : 2;
              px(ctx, x0 + i, y0 + TILE - d, 2, d, '#68aa56');
              px(ctx, x0 + i, y0 + TILE - d - 1, 2, 1, '#b68a52');
            }
          }
          if (!rW) {
            for (let i = 0; i < 16; i += 2) {
              const d = ((ty * 5 + i) % 4 === 0) ? 3 : 2;
              px(ctx, x0, y0 + i, d, 2, '#6fb25d');
              px(ctx, x0 + d, y0 + i, 1, 2, '#9c7848');
            }
          }
          if (!rE) {
            for (let i = 0; i < 16; i += 2) {
              const d = ((ty * 3 + i) % 4 === 0) ? 3 : 2;
              px(ctx, x0 + TILE - d, y0 + i, d, 2, '#68aa56');
              px(ctx, x0 + TILE - d - 1, y0 + i, 1, 2, '#b68a52');
            }
          }
          if (!rN && !rW) px(ctx, x0, y0, 5, 5, '#6fb25d');
          if (!rN && !rE) px(ctx, x0 + TILE - 5, y0, 5, 5, '#6fb25d');
          if (!rS && !rW) px(ctx, x0, y0 + TILE - 5, 5, 5, '#68aa56');
          if (!rS && !rE) px(ctx, x0 + TILE - 5, y0 + TILE - 5, 5, 5, '#68aa56');
        }
      }

      // 3. Organic Curved Natural Terrain Borders!
      for (let tx = 0; tx < def.cols; tx += 1) {
        const botY = townCliffBottomY(tx);
        for (let ty = 0; ty <= botY; ty += 1) {
          if (sv?.complete) {
            if (ty === 0) blit(ctx, sv, 1 + (tx % 4), 7, tx, ty);
            else if (ty === botY) blit(ctx, sv, (tx % 2 === 0) ? 1 : 4, 10, tx, ty);
            else blit(ctx, sv, 2 + ((tx + ty) % 2), 8, tx, ty);
          } else {
            px(ctx, tx * TILE, ty * TILE, TILE, TILE, ty === botY ? '#7a6c60' : '#5a8f4d');
          }
        }
        px(ctx, tx * TILE, (botY + 1) * TILE, TILE, 4, 'rgba(26, 36, 28, 0.22)');
      }

      // NW Mountain Waterfall cascading into West River
      px(ctx, 1 * TILE + 2, 1 * TILE + 6, 2 * TILE + 8, 3 * TILE + 10, '#38bdf8');
      px(ctx, 1 * TILE + 6, 1 * TILE + 6, 2 * TILE, 3 * TILE + 10, '#7dd3fc');
      px(ctx, 1 * TILE, 1 * TILE + 6, 3, 3 * TILE + 8, '#5c524a');
      px(ctx, 3 * TILE + 9, 1 * TILE + 6, 3, 3 * TILE + 8, '#5c524a');

      // Curved East Foothills (leaving ty 15..19 open for East Archway Portal -> Sandbox!)
      for (let ty = 3; ty < def.rows - 4; ty += 1) {
        const minX = townEastHillMinX(ty);
        for (let tx = minX; tx < def.cols; tx += 1) {
          if (sv?.complete) {
            if (tx === minX) blit(ctx, sv, 0, 8 + (ty % 2), tx, ty);
            else blit(ctx, sv, 2 + (tx % 2), 8, tx, ty);
          } else {
            px(ctx, tx * TILE, ty * TILE, TILE, TILE, '#6e655c');
          }
        }
        if (minX < def.cols) px(ctx, minX * TILE - 3, ty * TILE, 3, TILE, 'rgba(26, 36, 28, 0.16)');
      }

      // Sweeping Crescent Golden Sandy Beach Cove (town:bottle_cove)
      for (let ty = 30; ty <= 34; ty += 1) {
        for (let tx = 17; tx <= 28; tx += 1) {
          if (!isTownBeach(tx, ty)) continue;
          const x0 = tx * TILE;
          const y0 = ty * TILE;
          px(ctx, x0, y0, TILE, TILE, '#ebd396');
          const h = (tx * 29 + ty * 47) & 15;
          px(ctx, x0 + 3 + (h % 8), y0 + 4 + ((h >> 1) % 7), 2, 1, '#d6b66f');
          px(ctx, x0 + 8 - (h % 5), y0 + 10, 2, 1, '#f7e6b8');
          const bN = isTownBeach(tx, ty - 1);
          const bW = isTownBeach(tx - 1, ty);
          const bE = isTownBeach(tx + 1, ty);
          if (!bN) {
            for (let i = 0; i < 16; i += 2) {
              const d = ((tx * 3 + i) % 4 === 0) ? 4 : 2;
              px(ctx, x0 + i, y0, 2, d, '#6fb25d');
              px(ctx, x0 + i, y0 + d, 2, 1, '#c8aa68');
            }
          }
          if (!bW) {
            for (let i = 0; i < 16; i += 2) {
              const d = ((ty * 3 + i) % 4 === 0) ? 4 : 2;
              px(ctx, x0, y0 + i, d, 2, '#6fb25d');
            }
          }
          if (!bE) {
            for (let i = 0; i < 16; i += 2) {
              const d = ((ty * 5 + i) % 4 === 0) ? 4 : 2;
              px(ctx, x0 + TILE - d, y0 + i, d, 2, '#6fb25d');
            }
          }
          if (!bN && !bW) px(ctx, x0, y0, 6, 6, '#6fb25d');
          if (!bN && !bE) px(ctx, x0 + TILE - 6, y0, 6, 6, '#6fb25d');
        }
      }

      // Unified Organic Water Layer (West River + SW Creek + South Bay)
      for (let ty = 3; ty < def.rows; ty += 1) {
        for (let tx = 0; tx < def.cols; tx += 1) {
          if (!isTownWater(tx, ty)) continue;
          const x0 = tx * TILE;
          const y0 = ty * TILE;
          if (sv?.complete) blit(ctx, sv, 12, 1, tx, ty);
          else px(ctx, x0, y0, TILE, TILE, '#4ea6e0');

          const wN = ty > 0 && isTownWater(tx, ty - 1);
          const wS = ty < def.rows - 1 && isTownWater(tx, ty + 1);
          const wW = tx > 0 && isTownWater(tx - 1, ty);
          const wE = tx < def.cols - 1 && isTownWater(tx + 1, ty);
          const beachN = ty > 0 && isTownBeach(tx, ty - 1);

          if (!wN && ty > townCliffBottomY(tx) + 1) {
            if (beachN) {
              px(ctx, x0, y0, TILE, 3, '#d6b66f');
              px(ctx, x0, y0 + 3, TILE, 2, '#93d9ff');
              px(ctx, x0 + 2, y0 + 4, 10, 1, 'rgba(255,255,255,0.65)');
            } else {
              px(ctx, x0, y0, TILE, 3, '#5d9b4d');
              px(ctx, x0, y0 + 3, TILE, 3, '#9a774b');
              px(ctx, x0, y0 + 6, TILE, 1, '#7dd3fc');
            }
          }
          if (!wS) {
            px(ctx, x0, y0 + TILE - 3, TILE, 3, '#5d9b4d');
            px(ctx, x0, y0 + TILE - 5, TILE, 2, '#9a774b');
            px(ctx, x0, y0 + TILE - 6, TILE, 1, '#7dd3fc');
          }
          if (!wW) {
            px(ctx, x0, y0, 3, TILE, '#5d9b4d');
            px(ctx, x0 + 3, y0, 2, TILE, '#9a774b');
          }
          if (!wE) {
            px(ctx, x0 + TILE - 3, y0, 3, TILE, '#5d9b4d');
            px(ctx, x0 + TILE - 5, y0, 2, TILE, '#9a774b');
          }
          if (!wN && !wW && !beachN) px(ctx, x0, y0, 5, 5, '#68aa56');
          if (!wN && !wE && !beachN) px(ctx, x0 + TILE - 5, y0, 5, 5, '#68aa56');
          if (!wS && !wW) px(ctx, x0, y0 + TILE - 5, 5, 5, '#68aa56');
          if (!wS && !wE) px(ctx, x0 + TILE - 5, y0 + TILE - 5, 5, 5, '#68aa56');
        }
      }

      // Creek lily pads & emerald cattails
      for (const [lx, ly, hasPink] of [[5, 25, true], [11, 27, false], [12, 30, true]]) {
        const px0 = lx * TILE + 4;
        const py0 = ly * TILE + 5;
        px(ctx, px0, py0, 7, 5, '#2f855a');
        px(ctx, px0 + 1, py0 + 1, 5, 3, '#48bb78');
        if (hasPink) {
          px(ctx, px0 + 2, py0, 3, 2, '#f472b6');
          px(ctx, px0 + 3, py0, 1, 1, '#fef08a');
        }
      }
      for (const [rx, ry] of [[4, 23], [11, 25], [14, 29], [15, 32], [5, 31]]) {
        const rx0 = rx * TILE + 5;
        const ry0 = ry * TILE + 6;
        px(ctx, rx0, ry0, 1, 7, '#2f7d44');
        px(ctx, rx0 + 3, ry0 + 1, 1, 6, '#3e9650');
        px(ctx, rx0 - 1, ry0 - 1, 3, 3, '#78350f');
      }

      // 4. Pure Cozy Town Civic Architecture, Bridges, Portals & Market Rugs!
      if (sv?.complete) {
        // 4a. NW Raised Stone Terrace + Blue-roof Home Cottage
        blitRect(ctx, sv, 0, 112, 96, 64, 5 * TILE, 5 * TILE, 96, 64);
        blit(ctx, sv, 10, 37, 6, 3, 5, 4);

        // 4b. North Cultural Street: Cafe, Bookstore, Time-Delayed Post Office & Street Vinyl Pavilion!
        blit(ctx, sv, 0, 25, 15, 4, 5, 4);
        blit(ctx, sv, 6, 29, 21, 4, 4, 4);
        drawPostOffice(ctx, 27, 4);
        drawVinylKiosk(ctx, 35, 5);

        // 4c. Central Gift Shop & Two Charming East-Street Neighbor Cottages!
        blit(ctx, sv, 10, 29, 28, 14, 5, 4);
        drawNeighborCottage(ctx, 34, 21, '#4b8662', '#64a37d', true);  // Neighbor #1: Sage Cottage
        drawNeighborCottage(ctx, 39, 21, '#c48332', '#df9f49', true);  // Neighbor #2: Honey Cottage

        // 4d. Bridges & Regional Portals!
        drawHorizontalBridge(ctx, 1, 18, 6, 3);                        // West River Bridge -> West Peninsula!
        drawArchedWoodenBridge(ctx, 8, 24, 2, 5);                      // SW Creek Park Footbridge
        drawValleyArchway(ctx, 45 * TILE + 2, 15 * TILE + 6, true);    // East Valley Archway -> Sandbox!
        drawFerryDock(ctx, 31, 32);                                    // South Bay Expansion Ferry Dock!

        // 4e. Town-Native Cozy Street Stalls (3 scenic rugs/clearings — ZERO farm/ranch clutter!)
        drawScenicEmptyPlotPad(ctx, sv, 24, 24, 4, 3, 'market_rug');   // plot:market_stall_1
        drawScenicEmptyPlotPad(ctx, sv, 29, 24, 4, 3, 'market_rug');   // plot:market_stall_2
        drawScenicEmptyPlotPad(ctx, sv, 12, 15, 4, 4, 'clearing');     // plot:plaza_west

        // 4f. Central Waterbird Stone Fountain Plaza + Wooden Town Bulletin Board + Streetlamps!
        drawWaterbirdFountainBase(ctx, 20 * TILE, 16 * TILE);
        drawBulletinBoard(ctx, 18, 14);
        blit(ctx, sv, 2, 12, 19, 16);
        blit(ctx, sv, 4, 12, 23, 16);
        blit(ctx, sv, 5, 12, 19, 18);
        blit(ctx, sv, 3, 12, 23, 18);

        for (const [lx, ly] of streetLamps) {
          px(ctx, lx * TILE + 7, ly * TILE + 2, 2, 13, '#334155');
          px(ctx, lx * TILE + 5, ly * TILE, 6, 5, '#1e293b');
          px(ctx, lx * TILE + 6, ly * TILE + 1, 4, 3, '#fde047');
        }

        // 5. Charming Town Street Details (mailboxes, flower boxes, benches, shrubs, blossoms)
        blit(ctx, sv, 7, 16, 11, 6, 1, 2);
        blit(ctx, sv, 8, 13, 14, 7, 1, 2);
        blit(ctx, sv, 4, 18, 20, 7, 1, 1);
        blit(ctx, sv, 5, 18, 25, 7, 1, 1);
        blit(ctx, sv, 6, 18, 33, 17, 1, 1);
        blit(ctx, sv, 7, 18, 12, 21, 1, 1);
        blit(ctx, sv, 7, 12, 14, 12);
        blit(ctx, sv, 7, 12, 26, 12);
        blit(ctx, sv, 7, 12, 39, 11);
        blit(ctx, sv, 7, 12, 33, 22);
        blit(ctx, sv, 7, 12, 43, 22);

        const blossoms = [
          [5, 11, 2], [11, 12, 4], [15, 20, 5], [26, 13, 3], [33, 9, 4], [40, 10, 2],
          [11, 28, 3], [17, 30, 5], [37, 29, 4], [41, 29, 2], [7, 17, 4], [43, 14, 2],
        ];
        for (const [fx, fy, fc] of blossoms) blit(ctx, sv, fc, 12, fx, fy);
        blit(ctx, sv, 15, 29, 13, 24, 2, 1);
        if (isSnow) px(ctx, 0, 0, def.cols * TILE, def.rows * TILE, 'rgba(235, 245, 255, 0.22)');
      }
    }

    function bakeSandboxGround(ctx, weather) {
      // Fixed Scenic Natural Frame for `sandbox` (44×32): North Cliff + Crystal Mine Mouth, West Archway, East Hill, South Brook!
      const def = SCENES.sandbox;
      const sv = assets.serene;
      const isSnow = Boolean(weather?.is_snow || weather?.condition === 'snow');

      // 1. Lush open valley meadow base
      for (let ty = 0; ty < def.rows; ty += 1) {
        for (let tx = 0; tx < def.cols; tx += 1) {
          const hash = (tx * 67 + ty * 131 + (tx * ty) * 17) & 255;
          if (sv?.complete) blit(ctx, sv, 3 + (hash % 3), 0, tx, ty);
          else px(ctx, tx * TILE, ty * TILE, TILE, TILE, '#74b861');
          if (hash % 9 === 0) px(ctx, tx * TILE + 2, ty * TILE + 2, 12, 12, 'rgba(176, 232, 114, 0.14)');
          else if (hash % 13 === 0) px(ctx, tx * TILE + 2, ty * TILE + 3, 12, 10, 'rgba(48, 106, 52, 0.08)');
          if (tx >= 4 && tx <= 39 && ty >= 5 && ty <= 27 && hash % 7 === 1) {
            px(ctx, tx * TILE + 4 + (hash % 7), ty * TILE + 6, 1, 3, '#4c8c42');
            px(ctx, tx * TILE + 5 + (hash % 7), ty * TILE + 7, 1, 2, '#99dc6e');
          }
        }
      }

      // 2. Curved North Cliff + Natural Crystal Mine Cave Mouth (`tx 20..26, ty 1..4`)
      for (let tx = 0; tx < def.cols; tx += 1) {
        const botY = sandboxCliffBottomY(tx);
        for (let ty = 0; ty <= botY; ty += 1) {
          if (sv?.complete) {
            if (ty === 0) blit(ctx, sv, 1 + (tx % 4), 7, tx, ty);
            else if (ty === botY) blit(ctx, sv, (tx % 2 === 0) ? 1 : 4, 10, tx, ty);
            else blit(ctx, sv, 2 + ((tx + ty) % 2), 8, tx, ty);
          } else {
            px(ctx, tx * TILE, ty * TILE, TILE, TILE, '#6e655c');
          }
        }
        px(ctx, tx * TILE, (botY + 1) * TILE, TILE, 4, 'rgba(26, 36, 28, 0.20)');
      }
      // Natural Crystal Mine Cave carved right into North Cliff!
      if (sv?.complete) {
        blit(ctx, sv, 0, 17, 20, 2, 2, 2);
        blit(ctx, sv, 2, 17, 25, 2, 2, 2);
      }
      px(ctx, 22 * TILE + 2, 1 * TILE + 4, 3 * TILE - 4, 2 * TILE + 12, '#171923');
      px(ctx, 22 * TILE, 1 * TILE + 4, 4, 2 * TILE + 12, '#6b4226');
      px(ctx, 25 * TILE - 4, 1 * TILE + 4, 4, 2 * TILE + 12, '#6b4226');
      px(ctx, 22 * TILE - 1, 1 * TILE + 2, 3 * TILE + 2, 5, '#8a5730');
      px(ctx, 22 * TILE + 4, 3 * TILE + 14, 3 * TILE - 8, 16, '#8b8378');
      for (let r = 0; r < 5; r += 1) px(ctx, 23 * TILE - 2, 3 * TILE + 8 + r * 5, 20, 2, '#5e3c24');
      px(ctx, 23 * TILE + 1, 3 * TILE + 6, 2, 24, '#cbd5e1');
      px(ctx, 23 * TILE + 13, 3 * TILE + 6, 2, 24, '#cbd5e1');
      px(ctx, 23 * TILE + 6, 1 * TILE + 10, 4, 5, '#fde047');

      // 3. East Rolling Hillside & West Woodland Rim (with wide open West Archway at ty 14..18!)
      for (let ty = 3; ty < def.rows - 2; ty += 1) {
        const minX = sandboxEastHillMinX(ty);
        for (let tx = minX; tx < def.cols; tx += 1) {
          if (sv?.complete) blit(ctx, sv, tx === minX ? 0 : (2 + (tx % 2)), 8 + (ty % 2), tx, ty);
          else px(ctx, tx * TILE, ty * TILE, TILE, TILE, '#6e655c');
        }
        if (ty < 14 || ty > 18) {
          for (let tx = 0; tx <= 2; tx += 1) {
            if (sv?.complete) blit(ctx, sv, 2 + (tx % 2), 8, tx, ty);
            else px(ctx, tx * TILE, ty * TILE, TILE, TILE, '#5b7a4b');
          }
        }
      }

      // 4. South Sparkling Valley Brook (`ty >= sandboxSouthRimY(tx)`)
      for (let tx = 0; tx < def.cols; tx += 1) {
        const rimY = sandboxSouthRimY(tx);
        for (let ty = rimY; ty < def.rows; ty += 1) {
          if (sv?.complete) blit(ctx, sv, 12, 1, tx, ty);
          else px(ctx, tx * TILE, ty * TILE, TILE, TILE, '#4ea6e0');
          if (ty === rimY) {
            px(ctx, tx * TILE, ty * TILE, TILE, 3, '#5d9b4d');
            px(ctx, tx * TILE, ty * TILE + 3, TILE, 3, '#9a774b');
            px(ctx, tx * TILE, ty * TILE + 6, TILE, 1, '#7dd3fc');
          }
        }
      }

      // 5. Protected West Entrance Plaza & Carved Wooden Archway back to Town (`tx 0..3, ty 14..18`)
      for (let ty = 15; ty <= 17; ty += 1) {
        for (let tx = 0; tx <= 4; tx += 1) {
          if (sv?.complete) blit(ctx, sv, 10, 2, tx, ty);
          else px(ctx, tx * TILE, ty * TILE, TILE, TILE, '#cfa468');
        }
      }
      drawValleyArchway(ctx, 2 * TILE, 14 * TILE + 6, true);
      if (isSnow) px(ctx, 0, 0, def.cols * TILE, def.rows * TILE, 'rgba(235, 245, 255, 0.22)');
    }

    function drawRoundedClipPath(ctx, x, y, w, h, rTL, rTR, rBR, rBL) {
      ctx.beginPath();
      ctx.moveTo(x + rTL, y);
      ctx.lineTo(x + w - rTR, y);
      if (rTR > 0) ctx.quadraticCurveTo(x + w, y, x + w, y + rTR);
      ctx.lineTo(x + w, y + h - rBR);
      if (rBR > 0) ctx.quadraticCurveTo(x + w, y + h, x + w - rBR, y + h);
      ctx.lineTo(x + rBL, y + h);
      if (rBL > 0) ctx.quadraticCurveTo(x, y + h, x, y + h - rBL);
      ctx.lineTo(x, y + rTL);
      if (rTL > 0) ctx.quadraticCurveTo(x, y, x + rTL, y);
      ctx.closePath();
    }

    function drawSandboxAutoTiles(ctx, sb) {
      // Auto-Tile Ground Painter: seamless HD pixel textures sampled from Town with organic rounded edges!
      const tiles = sb?.tiles;
      if (!tiles || typeof tiles !== 'object') return;
      const at = (x, y) => tiles[`${x},${y}`] || '';
      const isPath = (t) => t === 'dirt' || t === 'cobble' || t === 'wood';

      for (const [key, kind] of Object.entries(tiles)) {
        const [tx, ty] = key.split(',').map(Number);
        if (!Number.isFinite(tx) || !Number.isFinite(ty)) continue;
        const x0 = tx * TILE;
        const y0 = ty * TILE;
        const hash = (tx * 37 + ty * 59) & 255;
        const hash2 = ((tx * 91 + ty * 43 + (tx ^ ty) * 19) & 255);

        if (kind === 'dirt' || kind === 'cobble' || kind === 'wood') {
          const sameOrPath = (x, y) => (kind === 'wood' ? at(x, y) === 'wood' : isPath(at(x, y)));
          const rN = sameOrPath(tx, ty - 1);
          const rS = sameOrPath(tx, ty + 1);
          const rW = sameOrPath(tx - 1, ty);
          const rE = sameOrPath(tx + 1, ty);
          const inset = kind === 'wood' ? 0.5 : 1.5;
          const mN = rN ? 0 : inset;
          const mS = rS ? 0 : inset;
          const mW = rW ? 0 : inset;
          const mE = rE ? 0 : inset;
          const rx = x0 + mW;
          const ry = y0 + mN;
          const rw = TILE - mW - mE;
          const rh = TILE - mN - mS;
          const rad = kind === 'wood' ? 1.5 : 4.5;
          const rTL = (!rN && !rW) ? rad : 0;
          const rTR = (!rN && !rE) ? rad : 0;
          const rBR = (!rS && !rE) ? rad : 0;
          const rBL = (!rS && !rW) ? rad : 0;
          const isVerticalWood = kind === 'wood' && (rN || rS) && !rW && !rE;
          const tex = isVerticalWood && assets['sbTile:wood_v']?.complete
            ? assets['sbTile:wood_v']
            : assets[`sbTile:${kind}`];
          const tileSpan = tex && tex.naturalWidth >= 128 ? 4 : 2;
          const srcX = (((tx % tileSpan) + tileSpan) % tileSpan) * 32;
          const srcY = (((ty % tileSpan) + tileSpan) % tileSpan) * 32;
          ctx.save();
          drawRoundedClipPath(ctx, rx, ry, rw, rh, rTL, rTR, rBR, rBL);
          ctx.clip();
          if (tex?.complete && tex.naturalWidth >= 64) {
            ctx.imageSmoothingEnabled = kind === 'cobble';
            if (kind === 'cobble') ctx.imageSmoothingQuality = 'high';
            ctx.drawImage(tex, srcX, srcY, 32, 32, x0, y0, TILE, TILE);
          } else if (kind === 'dirt') {
            px(ctx, x0, y0, TILE, TILE, '#d5af76');
          } else if (kind === 'cobble') {
            px(ctx, x0, y0, TILE, TILE, '#c2b8a6');
          } else {
            px(ctx, x0, y0, TILE, TILE, '#b57b45');
          }
          // Soft grounding trim ONLY along outer edges exposed to grass (ZERO inner tile seams!)
          if (kind === 'wood') {
            if (!rN) px(ctx, rx, ry, rw, 1, 'rgba(68, 38, 18, 0.72)');
            if (!rS) px(ctx, rx, ry + rh - 1.2, rw, 1.2, 'rgba(50, 27, 12, 0.80)');
            if (!rW) px(ctx, rx, ry, 1, rh, 'rgba(68, 38, 18, 0.65)');
            if (!rE) px(ctx, rx + rw - 1, ry, 1, rh, 'rgba(50, 27, 12, 0.68)');
          } else if (kind === 'cobble') {
            if (!rN) px(ctx, rx, ry, rw, 1, 'rgba(92, 82, 68, 0.42)');
            if (!rS) px(ctx, rx, ry + rh - 1.2, rw, 1.2, 'rgba(72, 62, 50, 0.48)');
            if (!rW) px(ctx, rx, ry, 1, rh, 'rgba(92, 82, 68, 0.38)');
            if (!rE) px(ctx, rx + rw - 1, ry, 1, rh, 'rgba(72, 62, 50, 0.42)');
          } else {
            // Soft warm feathered earth-to-grass blend
            if (!rN) px(ctx, rx, ry, rw, 1.2, 'rgba(138, 114, 62, 0.30)');
            if (!rS) px(ctx, rx, ry + rh - 1.2, rw, 1.2, 'rgba(116, 94, 48, 0.32)');
            if (!rW) px(ctx, rx, ry, 1.2, rh, 'rgba(138, 114, 62, 0.26)');
            if (!rE) px(ctx, rx + rw - 1.2, ry, 1.2, rh, 'rgba(116, 94, 48, 0.28)');
          }
          ctx.restore();
          // Tiny organic grass blades softening outer path corners
          if (kind !== 'wood' && !rN && !rW) px(ctx, x0 + 1, y0 + 1, 2, 1.5, 'rgba(118, 156, 66, 0.72)');
          if (kind !== 'wood' && !rS && !rE) px(ctx, x0 + TILE - 3, y0 + TILE - 2.5, 2, 1.5, 'rgba(104, 142, 56, 0.72)');
        } else if (kind === 'flower') {
          const flImg = assets['sbTile:flower'];
          if (flImg?.complete && flImg.naturalWidth > 0) {
            const flip = ((tx * 13 + ty * 7) & 1) === 1;
            const ox = ((hash % 3) - 1) * 1.2;
            const oy = (((hash >> 2) % 3) - 1) * 0.9;
            ctx.save();
            ctx.imageSmoothingEnabled = true;
            ctx.imageSmoothingQuality = 'high';
            if (flip) {
              ctx.translate(x0 + TILE / 2 + ox, y0 + TILE / 2 + oy);
              ctx.scale(-1, 1);
              ctx.drawImage(flImg, -(TILE + 4) / 2, -(TILE + 3) / 2, TILE + 4, TILE + 3);
            } else {
              ctx.drawImage(flImg, x0 - 2 + ox, y0 - 2 + oy, TILE + 4, TILE + 3);
            }
            ctx.restore();
          } else {
            px(ctx, x0 + 1, y0 + 1, TILE - 2, TILE - 2, 'rgba(134, 210, 102, 0.30)');
            const palette = ['#fb7185', '#facc15', '#60a5fa', '#f472b6', '#ffffff'];
            for (let f = 0; f < 4; f += 1) {
              const fx = x0 + 2 + ((hash + f * 5) % 10);
              const fy = y0 + 2 + ((hash + f * 7) % 10);
              px(ctx, fx, fy + 2, 1, 2, '#2f7d44');
              px(ctx, fx - 1, fy, 3, 2, palette[(hash + f) % palette.length]);
            }
          }
        } else if (kind === 'pond') {
          const pN = at(tx, ty - 1) === 'pond';
          const pS = at(tx, ty + 1) === 'pond';
          const pW = at(tx - 1, ty) === 'pond';
          const pE = at(tx + 1, ty) === 'pond';
          const mN = pN ? 0 : 2.5;
          const mS = pS ? 0 : 2.0;
          const mW = pW ? 0 : 2.0;
          const mE = pE ? 0 : 2.0;
          const wx0 = x0 + mW;
          const wy0 = y0 + mN;
          const ww = TILE - mW - mE;
          const wh = TILE - mN - mS;
          const rTL = (!pN && !pW) ? 6.0 : 0;
          const rTR = (!pN && !pE) ? 6.0 : 0;
          const rBR = (!pS && !pE) ? 6.0 : 0;
          const rBL = (!pS && !pW) ? 6.0 : 0;
          // 1. Soft grassy-sand sunken shoreline rim (blends naturally into HD grass without grey box walls)
          ctx.save();
          drawRoundedClipPath(ctx, wx0 - (pW ? 0 : 1.6), wy0 - (pN ? 0 : 1.8), ww + (pW ? 0 : 1.6) + (pE ? 0 : 1.6), wh + (pN ? 0 : 1.8) + (pS ? 0 : 1.6), rTL + 1.2, rTR + 1.2, rBR + 1.2, rBL + 1.2);
          ctx.fillStyle = '#9ea16f';
          ctx.fill();
          ctx.restore();
          ctx.save();
          drawRoundedClipPath(ctx, wx0 - (pW ? 0 : 0.8), wy0 - (pN ? 0 : 1.0), ww + (pW ? 0 : 0.8) + (pE ? 0 : 0.8), wh + (pN ? 0 : 1.0) + (pS ? 0 : 0.8), rTL + 0.5, rTR + 0.5, rBR + 0.5, rBL + 0.5);
          ctx.fillStyle = '#b99f6b';
          ctx.fill();
          ctx.restore();
          // 2. Seamless 4x4 HD calm turquoise water clipped inside rounded pond contour
          const waterTex = assets['sbTile:pond'];
          const wSpan = waterTex && waterTex.naturalWidth >= 128 ? 4 : 2;
          const wSrcX = (((tx % wSpan) + wSpan) % wSpan) * 32;
          const wSrcY = (((ty % wSpan) + wSpan) % wSpan) * 32;
          ctx.save();
          drawRoundedClipPath(ctx, wx0, wy0, ww, wh, rTL, rTR, rBR, rBL);
          ctx.clip();
          if (waterTex?.complete && waterTex.naturalWidth >= 64) {
            ctx.imageSmoothingEnabled = false;
            ctx.drawImage(waterTex, wSrcX, wSrcY, 32, 32, x0, y0, TILE, TILE);
          } else {
            px(ctx, wx0, wy0, ww, wh, '#3696b8');
          }
          // Soft depth shading along bank edges + shallow shoreline foam line
          if (!pN) {
            px(ctx, wx0, wy0, ww, 2.2, 'rgba(18, 66, 86, 0.34)');
            px(ctx, wx0, wy0 + 2.2, ww, 0.8, 'rgba(204, 245, 255, 0.38)');
          }
          if (!pS) px(ctx, wx0, wy0 + wh - 1.4, ww, 1.4, 'rgba(218, 248, 255, 0.45)');
          if (!pW) px(ctx, wx0, wy0, 1.4, wh, 'rgba(22, 80, 102, 0.22)');
          if (!pE) px(ctx, wx0 + ww - 1.4, wy0, 1.4, wh, 'rgba(22, 80, 102, 0.22)');
          ctx.restore();
          // 3. Occasional irregular smooth shore pebbles (never repeating every tile like bricks!)
          if (!pN && hash2 % 3 === 0) {
            const pxOff = 2 + (hash % 7);
            px(ctx, x0 + pxOff, y0 + 0.8, 3.8, 2.2, '#7d7a67');
            px(ctx, x0 + pxOff + 0.5, y0 + 1.0, 2.8, 1.2, '#b6b19a');
          }
          if (!pS && hash2 % 4 === 1) {
            const pxOff = 3 + (hash % 6);
            px(ctx, x0 + pxOff, y0 + TILE - 2.4, 3.5, 2.0, '#85826d');
            px(ctx, x0 + pxOff + 0.5, y0 + TILE - 2.1, 2.5, 1.1, '#afa992');
          }
          if (!pW && hash2 % 3 === 2) {
            px(ctx, x0 + 0.7, y0 + 4 + (hash % 6), 2.2, 3.5, '#9d9882');
          }
          if (!pE && hash2 % 3 === 1) {
            px(ctx, x0 + TILE - 2.8, y0 + 3 + (hash % 6), 2.2, 3.5, '#9d9882');
          }
          // 4. Sparse, naturally scattered circular lily pads & occasional pink lotus flower!
          if (hash2 % 9 === 0) {
            const lx = x0 + 4 + (hash % 5);
            const ly = y0 + 4 + ((hash >> 3) % 5);
            ctx.save();
            ctx.fillStyle = '#266d3e';
            ctx.beginPath();
            ctx.ellipse(lx + 2.5, ly + 2.2, 3.2, 2.2, 0, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = '#4cb36c';
            ctx.beginPath();
            ctx.ellipse(lx + 2.3, ly + 1.9, 2.3, 1.5, 0, 0.25, Math.PI * 1.9);
            ctx.fill();
            if (hash % 2 === 0) {
              px(ctx, lx + 1.4, ly + 0.5, 2.4, 1.8, '#f9a8d4');
              px(ctx, lx + 2.1, ly + 0.9, 1.0, 1.0, '#fef08a');
            }
            ctx.restore();
          }
        }
      }
    }

    function pushSandboxFencesRenderables(ctx, sb, renderables) {
      const fences = sb?.fences;
      if (!fences || typeof fences !== 'object') return;
      const has = (x, y, style) => fences[`${x},${y}`] === style;
      const hdWood = assets['sbFence:wood'];
      const hdHedge = assets['sbFence:hedge'];
      for (const [key, style] of Object.entries(fences)) {
        const [tx, ty] = key.split(',').map(Number);
        if (!Number.isFinite(tx) || !Number.isFinite(ty)) continue;
        const x0 = tx * TILE;
        const y0 = ty * TILE;
        const cN = has(tx, ty - 1, style);
        const cS = has(tx, ty + 1, style);
        const cW = has(tx - 1, ty, style);
        const cE = has(tx + 1, ty, style);
        renderables.push({
          footY: y0 + 13,
          draw: () => {
            if (style === 'hedge') {
              if (hdHedge?.complete && hdHedge.naturalWidth > 0) {
                const flip = ((tx * 7 + ty * 11) & 1) === 1;
                const dw = 22;
                const dh = 19;
                const dx = x0 - 3;
                const dy = y0 - 4;
                ctx.save();
                ctx.imageSmoothingEnabled = true;
                ctx.imageSmoothingQuality = 'high';
                if (flip) {
                  ctx.translate(dx + dw / 2, dy + dh / 2);
                  ctx.scale(-1, 1);
                  ctx.drawImage(hdHedge, -dw / 2, -dh / 2, dw, dh);
                } else {
                  ctx.drawImage(hdHedge, dx, dy, dw, dh);
                }
                ctx.restore();
                return;
              }
              px(ctx, x0 + 1, y0 + 4, 14, 11, '#1e5631');
              px(ctx, x0 + 2, y0 + 2, 12, 10, '#2e7d32');
              px(ctx, x0 + 4, y0 + 3, 8, 5, '#4caf50');
              if (cW) px(ctx, x0, y0 + 3, 4, 10, '#2e7d32');
              if (cE) px(ctx, x0 + 12, y0 + 3, 4, 10, '#2e7d32');
              if (cN) px(ctx, x0 + 3, y0, 10, 5, '#2e7d32');
              if (cS) px(ctx, x0 + 3, y0 + 11, 10, 5, '#1e5631');
              if ((tx + ty) % 3 === 0) px(ctx, x0 + 6, y0 + 6, 2, 2, '#fb7185');
            } else {
              if (hdWood?.complete && hdWood.naturalWidth > 0) {
                ctx.save();
                ctx.imageSmoothingEnabled = true;
                ctx.imageSmoothingQuality = 'high';
                if (cN || cS) {
                  // Vertical connector rails shaded to match HD rustic wood fence
                  if (cN) {
                    px(ctx, x0 + 6, y0 - 1, 4, 9, '#5b361c');
                    px(ctx, x0 + 7, y0 - 1, 2, 9, '#a66b3c');
                  }
                  if (cS) {
                    px(ctx, x0 + 6, y0 + 7, 4, 10, '#5b361c');
                    px(ctx, x0 + 7, y0 + 7, 2, 10, '#a66b3c');
                  }
                }
                if (cW || cE || (!cN && !cS)) {
                  // Draw HD rustic fence segment (72x48 sprite -> clean 18x14 world px with soft overlap into neighbors)
                  const dw = (cW || cE) ? 18 : 16;
                  const dx = cW && !cE ? x0 - 2 : (cE && !cW ? x0 : x0 - 1);
                  ctx.drawImage(hdWood, 0, 0, hdWood.naturalWidth, hdWood.naturalHeight, dx, y0 - 1, dw, 16);
                } else {
                  // Pure vertical run: crop single center rustic fence post from HD low_fence.png!
                  const pw = Math.round(hdWood.naturalWidth * 0.34);
                  const px0 = Math.round((hdWood.naturalWidth - pw) / 2);
                  ctx.drawImage(hdWood, px0, 0, pw, hdWood.naturalHeight, x0 + 4, y0 - 1, 8, 16);
                }
                ctx.restore();
                return;
              }
              // Fallback vector cedar fence rails & corner post
              if (cW) {
                px(ctx, x0, y0 + 5, 8, 3, '#8a5730');
                px(ctx, x0, y0 + 10, 8, 2, '#6b4226');
              }
              if (cE) {
                px(ctx, x0 + 8, y0 + 5, 8, 3, '#8a5730');
                px(ctx, x0 + 8, y0 + 10, 8, 2, '#6b4226');
              }
              if (cN) px(ctx, x0 + 6, y0, 4, 8, '#7a4b29');
              if (cS) px(ctx, x0 + 6, y0 + 8, 4, 8, '#7a4b29');
              px(ctx, x0 + 5, y0 + 2, 6, 12, '#5e3a20');
              px(ctx, x0 + 6, y0 + 3, 4, 9, '#c68b52');
              px(ctx, x0 + 6, y0 + 2, 4, 2, '#e3b27e');
            }
          },
        });
      }
    }

    function drawSandboxBlueprintSprite(ctx, bp, x, y, w, h, flipX, rot, animTick, isGhost = false, snowIntensity = '') {
      const bpMeta = SANDBOX_BLUEPRINTS[bp] || {};
      const bpSkin = getSkinOverride(`blueprint:${bp}`);
      const normRot = ((Number(rot) || 0) % 360 + 360) % 360;
      const isSide = normRot === 90 || normRot === 270;
      const isBack = normRot === 180;
      const sideSprite = !bpSkin && isSide ? assets[`sbBpSide:${bp}`] : null;
      const backSprite = !bpSkin && isBack ? assets[`sbBpBack:${bp}`] : null;
      const useSideSprite = Boolean(sideSprite && sideSprite.complete && sideSprite.naturalWidth > 0);
      const useBackSprite = Boolean(backSprite && backSprite.complete && backSprite.naturalWidth > 0);
      const hdSprite = bpSkin ? bpSkin.img : (useSideSprite ? sideSprite : (useBackSprite ? backSprite : assets[`sbBp:${bp}`]));
      const activeFileRel = bpSkin ? '' : (useSideSprite ? bpMeta.sideFile : (useBackSprite ? bpMeta.backFile : bpMeta.file));
      if (!hdSprite || !hdSprite.complete || hdSprite.naturalWidth <= 0) return false;

      const natW = hdSprite.naturalWidth;
      const natH = hdSprite.naturalHeight;
      const padTop = Number(bpMeta.padTop || 8);
      // Symmetrical-base towers/pavilions (e.g. windmill, gazebo) always size from canonical (bpMeta.w, bpMeta.h) so 4-way scale stays 100% consistent!
      const refW = bpMeta.swapFootprint ? w : ((Number(bpMeta.w) || (w / TILE)) * TILE);
      const refH = bpMeta.swapFootprint ? h : ((Number(bpMeta.h) || (h / TILE)) * TILE);
      const targetMaxW = (useSideSprite && bpMeta.sideMaxW)
        ? Number(bpMeta.sideMaxW)
        : ((useBackSprite && bpMeta.backMaxW)
          ? Number(bpMeta.backMaxW)
          : ((bpMeta.maxW && !useSideSprite) ? Number(bpMeta.maxW) : (refW + 10)));
      const targetMaxH = refH + padTop;
      const skinScale = bpSkin ? (bpSkin.meta.scale || 1.0) : 1.0;
      const skinOffY = bpSkin ? (bpSkin.meta.offsetY || 0) : 0;
      const sc = Math.min(targetMaxW / natW, targetMaxH / natH) * skinScale;
      const dw = Math.round(natW * sc);
      const dh = Math.round(natH * sc);
      const dx = Math.round(x + (w - dw) / 2);
      const dy = Math.round(y + h - dh + 2 + skinOffY);
      const cx = dx + dw / 2;
      const cy = dy + dh / 2;
      // 4-way rules: East(90)=side, West(270)=mirrored side, North(180)=back (or mirrored front if no back), South(0)=front (+ optional flipX)
      const effectiveFlipX = useSideSprite
        ? (normRot === 270)
        : (useBackSprite ? false : (isBack || (isSide && !useSideSprite) ? true : Boolean(flipX)));

      if (!isGhost) {
        px(ctx, dx + Math.round(dw * 0.12), y + h - 4, Math.round(dw * 0.76), 5, 'rgba(20, 26, 18, 0.22)');
      }
      ctx.save();
      if (isGhost) ctx.globalAlpha = 0.72;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      if (effectiveFlipX) {
        ctx.translate(cx, cy);
        ctx.scale(-1, 1);
        ctx.drawImage(hdSprite, -dw / 2, -dh / 2, dw, dh);
        if (!isGhost && snowIntensity && activeFileRel) {
          drawSnowOverlayOnSprite(ctx, activeFileRel, -dw / 2, -dh / 2, dw, dh, snowIntensity);
        }
      } else {
        ctx.drawImage(hdSprite, dx, dy, dw, dh);
        if (!isGhost && snowIntensity && activeFileRel) {
          drawSnowOverlayOnSprite(ctx, activeFileRel, dx, dy, dw, dh, snowIntensity);
        }
      }
      ctx.restore();

      if (isGhost) return true;
      // Live animated environmental details synced with 4-way orientation!
      if (bp === 'onsen_pavilion') {
        const steamBaseY = isBack ? (y + h - 28) : (y + h - 18);
        for (let i = 0; i < 3; i += 1) {
          const age = (Math.floor(animTick / 3) + i * 5) % 16;
          const sy = steamBaseY - age;
          const sx = x + Math.round(w * 0.32) + i * 10 + Math.round(Math.sin((animTick + i * 4) * 0.15) * 2);
          px(ctx, sx, sy, 3, 2, `rgba(255, 255, 255, ${Math.max(0.08, 0.56 - age * 0.032).toFixed(2)})`);
        }
      } else if (bp === 'campfire_camp') {
        const emBaseX = normRot === 90
          ? x + Math.round(w * 0.74)
          : (normRot === 270 ? x + Math.round(w * 0.24) : (isBack ? x + Math.round(w * 0.72) : x + Math.round(w * 0.48)));
        const emBaseY = isBack ? (y + Math.round(h * 0.42)) : (y + h - 8);
        for (let em = 0; em < 3; em += 1) {
          const eAge = (animTick + em * 6) % 16;
          const ex = emBaseX + Math.round(Math.sin((eAge + em * 3) * 0.4) * 3);
          const ey = emBaseY - Math.floor(eAge * 0.7);
          px(ctx, ex, ey, 1.5, 1.5, em % 2 === 0 ? '#fde047' : '#fb923c');
        }
      } else if (bp === 'cottage') {
        const leftChimney = normRot === 90 || isBack || (normRot === 0 && effectiveFlipX);
        const chimneyX = leftChimney ? (dx + Math.round(dw * 0.20)) : (dx + Math.round(dw * 0.78));
        for (let sm = 0; sm < 2; sm += 1) {
          const sAge = (Math.floor(animTick / 4) + sm * 8) % 18;
          px(ctx, chimneyX + Math.floor(sAge * 0.35), dy + 2 - sAge, 3, 2, `rgba(255,255,255,${Math.max(0.06, 0.46 - sAge * 0.022).toFixed(2)})`);
        }
      }
      return true;
    }

    function pushSandboxStructureRenderable(ctx, s, animTick, renderables, snowIntensity = '') {
      const x = s.tx * TILE;
      const y = s.ty * TILE;
      const w = s.w * TILE;
      const h = s.h * TILE;
      const accent = PALETTE_PRESET_HEX[s.palette] || '#d4a24e';
      const bp = String(s.blueprint || 'cottage');
      renderables.push({
        footY: y + h - 2,
        draw: () => {
          if (drawSandboxBlueprintSprite(ctx, bp, x, y, w, h, Boolean(s.flipX), Number(s.rot || 0), animTick, false, snowIntensity)) {
            return;
          }
          px(ctx, x + 2, y + h - 7, w - 4, 8, 'rgba(18, 24, 38, 0.24)');
          if (bp === 'cottage') {
            px(ctx, x + 4, y + 24, w - 8, h - 28, '#f5ebd6');
            px(ctx, x + 4, y + h - 8, w - 8, 4, '#94a3b8');
            px(ctx, x + w - 16, y + 4, 7, 14, '#7c5339');
            px(ctx, x, y + 14, w, 13, accent);
            px(ctx, x + 5, y + 7, w - 10, 8, accent);
            px(ctx, x + 12, y + 3, w - 24, 5, '#fffbeb');
            px(ctx, x + 9, y + 32, 12, 10, '#334155');
            px(ctx, x + 11, y + 34, 8, 6, '#fde68a');
            px(ctx, x + w - 21, y + 32, 12, 10, '#334155');
            px(ctx, x + w - 19, y + 34, 8, 6, '#fde68a');
            px(ctx, x + Math.floor(w / 2) - 6, y + h - 22, 12, 18, '#7c4a26');
          } else if (bp === 'greenhouse_shed') {
            px(ctx, x + 4, y + 22, w - 8, h - 26, '#e0f2fe');
            px(ctx, x + 4, y + 22, w - 8, 3, '#475569');
            px(ctx, x + 4, y + h - 8, w - 8, 4, '#6b4226');
            px(ctx, x + 2, y + 10, w - 4, 13, '#bae6fd');
            px(ctx, x + 8, y + 5, w - 16, 6, '#e0f2fe');
            for (let gx = x + 10; gx < x + w - 8; gx += 12) px(ctx, gx, y + 12, 2, h - 20, '#64748b');
            // Blooming seedlings visible inside glass walls!
            px(ctx, x + 12, y + 38, 10, 8, '#22c55e');
            px(ctx, x + 26, y + 36, 12, 10, '#16a34a');
            px(ctx, x + 42, y + 38, 10, 8, '#4ade80');
            px(ctx, x + 30, y + 34, 4, 3, '#fb7185');
          } else if (bp === 'onsen_pavilion') {
            // Timber roof + steaming turquoise stone hot spring!
            px(ctx, x + 4, y + 24, w - 8, h - 28, '#64748b');
            px(ctx, x + 8, y + 28, w - 16, h - 36, '#38bdf8');
            px(ctx, x + 11, y + 31, w - 22, 4, '#7dd3fc');
            px(ctx, x + 6, y + 16, 4, h - 22, '#6b4226');
            px(ctx, x + w - 10, y + 16, 4, h - 22, '#6b4226');
            px(ctx, x, y + 8, w, 10, '#334155');
            px(ctx, x + 6, y + 3, w - 12, 6, '#475569');
            // Animated rising hot spring steam wisps!
            for (let i = 0; i < 3; i += 1) {
              const sy = y + 34 - ((Math.floor(animTick / 3) + i * 5) % 14);
              px(ctx, x + 16 + i * 14, sy, 3, 4, 'rgba(255, 255, 255, 0.72)');
            }
          } else if (bp === 'windmill') {
            px(ctx, x + 10, y + 18, w - 20, h - 22, '#e7dcc8');
            px(ctx, x + 12, y + 10, w - 24, 10, accent);
            px(ctx, x + Math.floor(w / 2) - 4, y + h - 16, 8, 12, '#6b4226');
            // Rotating wooden windmill blades!
            const cx = x + Math.floor(w / 2);
            const cy = y + 18;
            const ang = animTick * 0.06;
            for (let b = 0; b < 4; b += 1) {
              const a = ang + (b * Math.PI) / 2;
              for (let r = 3; r <= 18; r += 3) {
                px(ctx, Math.round(cx + Math.cos(a) * r) - 1, Math.round(cy + Math.sin(a) * r) - 1, 3, 3, r > 7 ? '#fef3c7' : '#7c4a26');
              }
            }
            px(ctx, cx - 2, cy - 2, 5, 5, '#4b2d18');
          } else if (bp === 'gazebo') {
            px(ctx, x + 4, y + h - 14, w - 8, 10, '#b87c44');
            px(ctx, x + 7, y + 16, 4, h - 26, '#7c4a26');
            px(ctx, x + w - 11, y + 16, 4, h - 26, '#7c4a26');
            px(ctx, x + 14, y + h - 20, w - 28, 6, '#925d32');
            px(ctx, x, y + 8, w, 10, accent);
            px(ctx, x + 8, y + 3, w - 16, 6, '#fef3c7');
            px(ctx, x + Math.floor(w / 2) - 2, y + 19, 4, 5, '#fde047');
          } else if (bp === 'campfire_camp') {
            // Cozy canvas tent + crackling campfire!
            px(ctx, x + 4, y + 12, 24, 18, '#fef3c7');
            px(ctx, x + 8, y + 6, 16, 8, accent);
            px(ctx, x + 12, y + 18, 8, 12, '#334155');
            px(ctx, x + 28, y + 30, 12, 8, '#7c4a26');
            px(ctx, x + 31, y + 27 - (animTick % 2), 6, 6, '#f97316');
            px(ctx, x + 32, y + 29 - (animTick % 2), 4, 3, '#fde047');
          } else {
            // Free artisan stall
            px(ctx, x + 5, y + 14, 3, h - 18, '#6b4226');
            px(ctx, x + w - 8, y + 14, 3, h - 18, '#6b4226');
            px(ctx, x + 6, y + h - 18, w - 12, 12, '#8a5730');
            for (let i = 0; i < 6; i += 1) {
              px(ctx, x + 2 + i * Math.floor((w - 4) / 6), y + 6, Math.floor((w - 4) / 6), 9, i % 2 === 0 ? accent : '#fffbeb');
            }
          }
        },
      });
    }

    function drawLighthouse(ctx, tx0, ty0) {
      // Cape Starlight Striped Coastal Lighthouse (`tx 6..10, ty 4..9`, 80×96px)
      const x = tx0 * TILE;
      const y = ty0 * TILE;
      px(ctx, x + 6, y + 78, 68, 14, 'rgba(18, 24, 38, 0.25)');
      // Stone cliff plinth + keeper door
      px(ctx, x + 10, y + 66, 60, 22, '#94a3b8');
      px(ctx, x + 14, y + 64, 52, 6, '#cbd5e1');
      px(ctx, x + 34, y + 72, 12, 16, '#6b4226');
      // Tapered red-and-white lighthouse shaft
      px(ctx, x + 22, y + 18, 36, 48, '#f8fafc');
      px(ctx, x + 22, y + 28, 36, 10, '#dc2626');
      px(ctx, x + 22, y + 48, 36, 10, '#dc2626');
      px(ctx, x + 37, y + 40, 6, 6, '#1e293b');
      // Gallery walkway + glass lantern dome + crimson cap
      px(ctx, x + 17, y + 16, 46, 4, '#334155');
      px(ctx, x + 25, y + 6, 30, 11, '#fef08a');
      px(ctx, x + 29, y + 8, 22, 7, '#ffffff');
      px(ctx, x + 22, y + 1, 36, 6, '#b91c1c');
      px(ctx, x + 38, y - 3, 4, 5, '#fbbf24');
    }

    function drawStargazeDeck(ctx, tx0, ty0) {
      // Elevated Cedar Stargazing Terrace + Brass Telescope (`tx 15..21, ty 5..9`, 112×80px)
      const x = tx0 * TILE;
      const y = ty0 * TILE;
      px(ctx, x + 2, y + 66, 108, 10, 'rgba(18, 24, 38, 0.24)');
      px(ctx, x + 4, y + 8, 104, 62, '#9e6838');
      for (let py = y + 10; py < y + 66; py += 6) {
        px(ctx, x + 6, py, 100, 5, py % 12 === 10 ? '#c88e55' : '#b77d47');
      }
      // Perimeter wooden railings + front entry steps
      px(ctx, x + 4, y + 6, 104, 4, '#5e3a20');
      px(ctx, x + 4, y + 6, 4, 62, '#5e3a20');
      px(ctx, x + 104, y + 6, 4, 62, '#5e3a20');
      px(ctx, x + 4, y + 66, 36, 4, '#5e3a20');
      px(ctx, x + 72, y + 66, 36, 4, '#5e3a20');
      // Brass stargazing telescope on tripod
      px(ctx, x + 48, y + 36, 2, 16, '#475569');
      px(ctx, x + 56, y + 36, 2, 16, '#475569');
      px(ctx, x + 42, y + 26, 22, 6, '#eab308');
      px(ctx, x + 40, y + 24, 6, 5, '#fef08a');
      // Cozy wooden deck bench & corner warm lanterns
      px(ctx, x + 74, y + 36, 22, 10, '#7c4a26');
      px(ctx, x + 75, y + 37, 20, 4, '#d69c5e');
      px(ctx, x + 8, y + 10, 5, 6, '#fde047');
      px(ctx, x + 99, y + 10, 5, 6, '#fde047');
    }

    function drawPicnicLawn(ctx, tx0, ty0) {
      // Red-and-white gingham picnic blanket + wicker basket (`tx 16..20, ty 14..17`)
      const x = tx0 * TILE + 8;
      const y = ty0 * TILE + 6;
      const w = 64;
      const h = 48;
      for (let py = 0; py < h; py += 8) {
        for (let px0 = 0; px0 < w; px0 += 8) {
          const even = ((px0 / 8) + (py / 8)) % 2 === 0;
          px(ctx, x + px0, y + py, 8, 8, even ? '#fffbeb' : '#fb7185');
        }
      }
      px(ctx, x - 1, y - 1, w + 2, 2, '#be123c');
      px(ctx, x - 1, y + h - 1, w + 2, 2, '#be123c');
      // Wicker picnic basket + tea cup + book
      px(ctx, x + 22, y + 16, 16, 12, '#b47441');
      px(ctx, x + 24, y + 18, 12, 8, '#d9a46c');
      px(ctx, x + 26, y + 12, 8, 4, '#7c4a26');
      px(ctx, x + 42, y + 22, 6, 5, '#fef9c3');
      px(ctx, x + 10, y + 26, 8, 7, '#38bdf8');
    }

    function bakePeninsulaGround(ctx, weather) {
      const def = SCENES.west_peninsula;
      const sv = assets.serene;
      const isSnow = Boolean(weather?.is_snow || weather?.condition === 'snow');

      // 1. Lush island grass + sparkling ocean coastline
      for (let ty = 0; ty < def.rows; ty += 1) {
        for (let tx = 0; tx < def.cols; tx += 1) {
          const hash = (tx * 71 + ty * 127) & 255;
          if (isPeninsulaWater(tx, ty)) {
            if (sv?.complete) blit(ctx, sv, 12, 1, tx, ty);
            else px(ctx, tx * TILE, ty * TILE, TILE, TILE, '#4ea6e0');
            const wN = ty > 0 && isPeninsulaWater(tx, ty - 1);
            const wS = ty < def.rows - 1 && isPeninsulaWater(tx, ty + 1);
            const wW = tx > 0 && isPeninsulaWater(tx - 1, ty);
            const wE = tx < def.cols - 1 && isPeninsulaWater(tx + 1, ty);
            if (!wN) {
              px(ctx, tx * TILE, ty * TILE, TILE, 3, '#5d9b4d');
              px(ctx, tx * TILE, ty * TILE + 3, TILE, 3, '#9a774b');
              px(ctx, tx * TILE, ty * TILE + 6, TILE, 1, '#7dd3fc');
            }
            if (!wS) px(ctx, tx * TILE, ty * TILE + TILE - 3, TILE, 3, '#5d9b4d');
            if (!wW) px(ctx, tx * TILE, ty * TILE, 3, TILE, '#5d9b4d');
            if (!wE) px(ctx, tx * TILE + TILE - 3, ty * TILE, 3, TILE, '#5d9b4d');
          } else {
            if (sv?.complete) blit(ctx, sv, 3 + (hash % 3), 0, tx, ty);
            else px(ctx, tx * TILE, ty * TILE, TILE, TILE, '#74b861');
            if (isPeninsulaRoad(tx, ty)) {
              if (sv?.complete) blit(ctx, sv, hash % 3 === 0 ? 9 : 10, 2, tx, ty);
              else px(ctx, tx * TILE, ty * TILE, TILE, TILE, '#cfa468');
            } else if (hash % 6 === 1) {
              px(ctx, tx * TILE + 4 + (hash % 7), ty * TILE + 6, 1, 3, '#4c8c42');
              px(ctx, tx * TILE + 5 + (hash % 7), ty * TILE + 7, 1, 2, '#99dc6e');
            }
          }
        }
      }

      // 2. Peninsula Landmarks, East Bridge back to Town, and Coastal Fishing Pier!
      drawHorizontalBridge(ctx, 28, 12, 6, 3);
      drawLighthouse(ctx, 6, 4);
      drawStargazeDeck(ctx, 15, 5);
      drawPicnicLawn(ctx, 16, 14);

      // Peninsula Fishing Pier (`tx 10..12, ty 19..23`)
      if (sv?.complete) {
        blit(ctx, sv, 10, 3, 10, 19, 2, 4);
        blit(ctx, sv, 10, 5, 12, 20, 1, 2);
      } else {
        px(ctx, 10 * TILE, 19 * TILE, 3 * TILE, 5 * TILE, '#b87c44');
      }
      px(ctx, 10 * TILE + 2, 23 * TILE - 1, 3, 5, '#4b3322');
      px(ctx, 12 * TILE - 5, 23 * TILE - 1, 3, 5, '#4b3322');
      px(ctx, 12 * TILE + 3, 20 * TILE + 2, 10, 8, '#7c4a26');
      px(ctx, 12 * TILE + 4, 20 * TILE + 3, 8, 3, '#b47441');

      // West Expansion Trailhead Signpost (`tx 5, ty 13`)
      if (sv?.complete) {
        blit(ctx, sv, 8, 13, 5, 13, 1, 2);
        for (const [fx, fy, fc] of [[11, 9, 4], [14, 15, 2], [21, 12, 5], [24, 15, 3], [8, 17, 4]]) {
          blit(ctx, sv, fc, 12, fx, fy);
        }
      }
      if (isSnow) px(ctx, 0, 0, def.cols * TILE, def.rows * TILE, 'rgba(235, 245, 255, 0.22)');
    }

    function drawVisualPresetMod(ctx, mod, slot, animTick, colorHex) {
      const preset = String(mod.visual_preset || '');
      const sx = slot.tx * TILE + Math.round((slot.w * TILE - 32) / 2);
      const sy = slot.ty * TILE + Math.round((slot.h * TILE - 28) / 2);
      if (preset === 'cottage') {
        px(ctx, sx - 2, sy + 24, 36, 5, 'rgba(15, 23, 42, 0.26)');
        px(ctx, sx, sy + 10, 32, 16, '#e7d2ad');
        px(ctx, sx + 12, sy + 16, 8, 10, '#7c4a26');
        px(ctx, sx + 3, sy + 14, 6, 5, '#fef08a');
        px(ctx, sx + 23, sy + 14, 6, 5, '#fef08a');
        px(ctx, sx - 3, sy + 4, 38, 8, colorHex);
        px(ctx, sx + 1, sy, 30, 5, colorHex);
        return true;
      }
      if (preset === 'pond') {
        px(ctx, sx - 2, sy + 6, 36, 18, '#64748b');
        px(ctx, sx, sy + 8, 32, 14, '#38bdf8');
        px(ctx, sx + 4 + (animTick % 8), sy + 12, 8, 1, 'rgba(255,255,255,0.75)');
        if (animTick % 12 < 6) px(ctx, sx + 14, sy + 5 - (animTick % 4), 2, 3, 'rgba(255,255,255,0.7)');
        return true;
      }
      if (preset === 'campfire') {
        px(ctx, sx + 4, sy + 14, 24, 10, '#8b7355');
        px(ctx, sx + 11, sy + 11, 10, 8, '#f97316');
        px(ctx, sx + 13, sy + 12 - (animTick % 2), 6, 5, '#fde047');
        return true;
      }
      if (preset === 'statue') {
        px(ctx, sx + 6, sy + 20, 20, 6, '#94a3b8');
        px(ctx, sx + 10, sy + 8, 12, 13, '#e2e8f0');
        px(ctx, sx + 12, sy + 3, 8, 6, colorHex);
        return true;
      }
      return false;
    }

    function drawLivePlotMod(ctx, mod, slot, st, animTick, renderables) {
      const plot = slot || PLOT_METADATA[mod.location];
      if (!plot) return false;
      const archetype = String(mod.archetype || '');
      const colorHex = PALETTE_PRESET_HEX[mod.palette_preset] || '#5bb5cf';
      const objVars = (st?.object_vars && st.object_vars[mod.id || mod.object_id]) || mod.vars || {};

      if (mod.visual_preset && !archetype) {
        renderables.push({
          footY: (plot.ty + plot.h) * TILE - 4,
          draw: () => drawVisualPresetMod(ctx, mod, plot, animTick, colorHex),
        });
        return true;
      }

      if (archetype === 'plot_grid') {
        const stages = String(objVars.stages || '111000').padEnd(6, '0');
        const baseX = (plot.tx + 1) * TILE;
        const baseY = (plot.ty + 1) * TILE;
        const cellW = plot.w >= 7 ? 32 : 16;
        const cellH = plot.h >= 6 ? 32 : 18;
        // Draw movable tilled soil bed & rustic wooden fence dynamically around the farm's live coordinates!
        px(ctx, plot.tx * TILE + 8, plot.ty * TILE + 8, plot.w * TILE - 16, plot.h * TILE - 16, '#8d623b');
        for (let row = 0; row < 2; row += 1) {
          for (let col = 0; col < 3; col += 1) {
            const bx = baseX + col * cellW + 2;
            const by = baseY + row * cellH + 3;
            px(ctx, bx, by, cellW - 4, cellH - 6, '#6e4726');
            px(ctx, bx + 2, by + 3, cellW - 8, 2, '#58371c');
            px(ctx, bx + 2, by + 9, cellW - 8, 2, '#58371c');
          }
        }
        drawFenceRect(ctx, assets.serene, plot.tx, plot.ty, plot.tx + plot.w - 1, plot.ty + plot.h - 1, plot.ty + Math.floor(plot.h / 2));
        for (let i = 0; i < 6; i += 1) {
          const col = i % 3;
          const row = Math.floor(i / 3);
          const stage = Math.max(0, Math.min(3, Number(stages[i]) || 0));
          const cx = baseX + col * cellW + Math.round(cellW / 2);
          const cy = baseY + row * cellH + Math.round(cellH * 0.65);
          renderables.push({
            footY: cy + 4,
            draw: () => {
              if (stage === 0) {
                px(ctx, cx - 5, cy - 3, 2, 2, '#d6b687');
                px(ctx, cx + 3, cy - 1, 2, 2, '#d6b687');
                return;
              }
              if (stage === 1) {
                px(ctx, cx - 1, cy - 5, 2, 5, '#4ade80');
                px(ctx, cx - 4, cy - 6, 3, 2, '#86efac');
                px(ctx, cx + 1, cy - 6, 3, 2, '#4ade80');
                return;
              }
              if (stage === 2) {
                px(ctx, cx - 7, cy - 8, 14, 9, '#2f7d44');
                px(ctx, cx - 6, cy - 10, 12, 7, '#4aa35a');
                px(ctx, cx - 3, cy - 9, 2, 2, '#fef9c3');
                px(ctx, cx + 2, cy - 7, 2, 2, '#ffffff');
                return;
              }
              px(ctx, cx - 8, cy - 10, 16, 11, '#266d3a');
              px(ctx, cx - 7, cy - 12, 14, 9, '#3e9650');
              px(ctx, cx - 5, cy - 9, 3, 3, '#ef4444');
              px(ctx, cx + 2, cy - 10, 3, 3, '#fb7185');
              px(ctx, cx - 1, cy - 5, 3, 3, '#ef4444');
              if ((animTick + i * 5) % 18 < 6) {
                px(ctx, cx + 4, cy - 14, 2, 2, '#fef08a');
              }
            },
          });
        }
        return true;
      }

      if (archetype === 'companion_pet') {
        const species = String(mod.gameplay?.species || mod.sprite_tag || 'sheep');
        const isChicken = species.includes('chicken');
        const isCat = species.includes('cat') || species.includes('dog');
        const affinity = Number(objVars.affinity || 0);
        // Draw movable fenced meadow pasture, water trough & hay bale dynamically!
        px(ctx, (plot.tx + 1) * TILE, (plot.ty + 1) * TILE, (plot.w - 2) * TILE, (plot.h - 2) * TILE, 'rgba(134, 210, 102, 0.28)');
        drawFenceRect(ctx, assets.serene, plot.tx, plot.ty, plot.tx + plot.w - 1, plot.ty + plot.h - 1, plot.ty + Math.floor(plot.h / 2));
        px(ctx, (plot.tx + 1) * TILE + 4, (plot.ty + 1) * TILE + 4, 20, 9, '#6e4526');
        px(ctx, (plot.tx + 1) * TILE + 6, (plot.ty + 1) * TILE + 6, 16, 5, '#38bdf8');
        px(ctx, (plot.tx + plot.w - 3) * TILE + 2, (plot.ty + 1) * TILE + 4, 16, 10, '#eab308');
        px(ctx, (plot.tx + plot.w - 3) * TILE + 4, (plot.ty + 1) * TILE + 6, 12, 3, '#fef08a');
        const minX = (plot.tx + 1.2) * TILE;
        const maxX = (plot.tx + plot.w - 1.2) * TILE;
        const minY = (plot.ty + 1.8) * TILE;
        const maxY = (plot.ty + plot.h - 1.0) * TILE;
        const spanX = Math.max(12, maxX - minX);
        const spanY = Math.max(12, maxY - minY);

        for (let i = 0; i < 2; i += 1) {
          const t = animTick * 0.025 + i * 3.1;
          const ax = Math.round(minX + ((Math.sin(t * (0.7 + i * 0.25)) + 1) * 0.5) * spanX);
          const ay = Math.round(minY + ((Math.cos(t * (0.55 + i * 0.2)) + 1) * 0.5) * spanY);
          const hop = (Math.floor(animTick / 4 + i * 2) % 2 === 0) ? -1 : 0;
          const facingRight = Math.cos(t * (0.7 + i * 0.25)) >= 0;
          renderables.push({
            footY: ay + 3,
            draw: () => {
              px(ctx, ax - 7, ay - 1, 14, 4, 'rgba(18, 28, 20, 0.26)');
              if (isChicken) {
                px(ctx, ax - 4, ay - 8 + hop, 8, 7, '#fffbeb');
                px(ctx, facingRight ? ax + 3 : ax - 5, ay - 7 + hop, 2, 2, '#f97316');
                px(ctx, ax - 1, ay - 10 + hop, 3, 2, '#ef4444');
              } else if (isCat) {
                drawPixelModProp(ctx, ax, ay + hop, 'pet_cat', colorHex);
              } else {
                px(ctx, ax - 5, ay - 3, 2, 4, '#334155');
                px(ctx, ax + 3, ay - 3, 2, 4, '#334155');
                px(ctx, ax - 8, ay - 11 + hop, 16, 9, '#f8fafc');
                px(ctx, ax - 6, ay - 13 + hop, 12, 3, '#ffffff');
                px(ctx, ax - 7, ay - 6 + hop, 14, 3, '#e2e8f0');
                const hx = facingRight ? ax + 4 : ax - 9;
                px(ctx, hx, ay - 10 + hop, 5, 5, '#475569');
                px(ctx, hx + (facingRight ? 3 : 1), ay - 8 + hop, 1, 1, '#ffffff');
              }
              if (affinity >= 25 && (animTick + i * 13) % 36 < 10) {
                px(ctx, ax - 1, ay - 17, 3, 2, '#fb7185');
                px(ctx, ax, ay - 15, 1, 1, '#fb7185');
              }
            },
          });
        }
        return true;
      }

      if (archetype === 'timed_gather') {
        const tag = String(mod.sprite_tag || '');
        if (plot.id === 'plot:fishing_pier' || tag === 'fishing_spot') {
          const rx = (plot.tx + 2) * TILE + 12;
          const ry = (plot.ty + 3) * TILE + 4;
          const bob = Math.floor(Math.sin(animTick * 0.2) * 1.5);
          renderables.push({
            footY: ry + 12,
            draw: () => {
              px(ctx, rx - 3, ry - 10, 2, 12, '#854d0e');
              px(ctx, rx - 1, ry - 12, 2, 4, '#a16207');
              px(ctx, rx + 1, ry - 10, 1, 18 + bob, 'rgba(241, 245, 249, 0.72)');
              px(ctx, rx, ry + 8 + bob, 3, 2, '#ef4444');
              px(ctx, rx, ry + 10 + bob, 3, 2, '#ffffff');
              const ring = (animTick % 12) < 6 ? 4 : 6;
              px(ctx, rx - ring + 1, ry + 11, ring * 2, 1, 'rgba(224, 242, 254, 0.65)');
            },
          });
          return true;
        }
        if (plot.id === 'plot:mine_cave' || tag === 'mine_cart') {
          const mx = (plot.tx + Math.floor(plot.w / 2)) * TILE + 8;
          const my = (plot.ty + plot.h - 1) * TILE + 8;
          renderables.push({
            footY: my + 4,
            draw: () => {
              // HD layered sandbox already includes detailed hand-painted crystal carts & cave rails — only add soft crystal glints!
              if (assets['layerGround:sandbox']?.complete && assets['layerGround:sandbox'].naturalWidth > 0) {
                if (animTick % 18 < 6) px(ctx, mx + 26, my - 10, 2, 2, '#e0f2fe');
                if ((animTick + 9) % 18 < 6) px(ctx, mx - 38, my + 2, 2, 2, '#ddd6fe');
                return;
              }
              px(ctx, mx - 9, my - 1, 18, 4, 'rgba(15, 23, 42, 0.3)');
              px(ctx, mx - 8, my - 10, 16, 9, '#475569');
              px(ctx, mx - 7, my - 9, 14, 7, '#64748b');
              px(ctx, mx - 5, my - 13, 4, 4, '#38bdf8');
              px(ctx, mx + 1, my - 14, 4, 5, '#fbbf24');
              px(ctx, mx - 1, my - 11, 3, 3, '#a78bfa');
              px(ctx, mx - 6, my - 2, 3, 3, '#1e293b');
              px(ctx, mx + 3, my - 2, 3, 3, '#1e293b');
              if (animTick % 16 < 5) px(ctx, mx + 2, my - 16, 2, 2, '#fef08a');
            },
          });
          return true;
        }
      }

      if (archetype === 'shop_stall' || plot.isDynamicReserve) {
        const sx = plot.tx * TILE + Math.round((plot.w * TILE - 28) / 2);
        const sy = plot.ty * TILE + Math.round((plot.h * TILE - 24) / 2);
        renderables.push({
          footY: sy + 24,
          draw: () => {
            if (mod.visual_preset && drawVisualPresetMod(ctx, mod, plot, animTick, colorHex)) return;
            px(ctx, sx - 2, sy + 20, 32, 5, 'rgba(20, 20, 28, 0.25)');
            px(ctx, sx, sy + 4, 2, 18, '#6b4226');
            px(ctx, sx + 26, sy + 4, 2, 18, '#6b4226');
            px(ctx, sx + 1, sy + 13, 26, 9, '#8a5730');
            px(ctx, sx + 2, sy + 14, 24, 3, '#c8925a');
            for (let i = 0; i < 6; i += 1) {
              px(ctx, sx - 1 + i * 5, sy, 5, 7, i % 2 === 0 ? colorHex : '#fffbeb');
            }
            px(ctx, sx - 1, sy + 7, 30, 2, '#3b2b22');
            if (mod.sprite_tag === 'gacha_machine') {
              px(ctx, sx + 10, sy + 8, 8, 6, '#e0f2fe');
              px(ctx, sx + 12, sy + 10, 2, 2, '#f472b6');
              px(ctx, sx + 15, sy + 11, 2, 2, '#fbbf24');
            } else if (mod.sprite_tag === 'flower_stall') {
              px(ctx, sx + 6, sy + 10, 5, 4, '#fb7185');
              px(ctx, sx + 13, sy + 10, 5, 4, '#facc15');
              px(ctx, sx + 20, sy + 10, 4, 4, '#60a5fa');
            } else {
              px(ctx, sx + 9, sy + 10, 6, 4, '#f8fafc');
              px(ctx, sx + 17, sy + 10, 5, 4, colorHex);
              if (animTick % 12 < 6) px(ctx, sx + 11, sy + 7, 1, 2, 'rgba(255,255,255,0.8)');
            }
          },
        });
        return true;
      }

      return false;
    }

    function getOrBakeGround(sceneId, sky, state) {
      const def = SCENES[sceneId] || SCENES.home;
      const W = def.cols * TILE;
      const H = def.rows * TILE;
      const shelfSig = Array.isArray(state?.shelf_items)
        ? state.shelf_items.map((x) => `${x.item_id}:${x.icon || ''}`).join(',')
        : '';
      const isSnow = Boolean(state?.weather?.is_snow || state?.weather?.condition === 'snow');
      const hasExt = Boolean(customImages[sceneId]);
      const cacheKey = `${assetsVersion}|${customImages.themeId}|${hasExt ? 1 : 0}|${sky.bucket}|${isSnow ? 1 : 0}|${shelfSig}`;

      if (bgCache[sceneId]?.key === cacheKey && bgCache[sceneId].canvas) {
        return bgCache[sceneId].canvas;
      }
      if (typeof document === 'undefined') return null;

      const off = document.createElement('canvas');
      off.width = W;
      off.height = H;
      const octx = off.getContext('2d');
      octx.imageSmoothingEnabled = false;

      const extImg = customImages[sceneId];
      if (extImg && extImg.complete && extImg.naturalWidth > 0) {
        octx.drawImage(extImg, 0, 0, W, H);
      } else if (sceneId === 'town') {
        bakeTownGround(octx, state?.weather);
      } else if (sceneId === 'sandbox') {
        bakeSandboxGround(octx, state?.weather);
      } else if (sceneId === 'west_peninsula') {
        bakePeninsulaGround(octx, state?.weather);
      } else {
        bakeHomeGround(octx, sky, state);
      }

      bgCache[sceneId] = { key: cacheKey, canvas: off };
      return off;
    }

    function drawLanternTrail(ctx, trail) {
      if (!Array.isArray(trail) || !trail.length) return;
      const now = Date.now();
      for (let i = 0; i < trail.length; i += 1) {
        const pt = trail[i];
        const age = now - (pt.bornAt || 0);
        if (age < 0 || age > 950) continue;
        const t = 1 - age / 950;
        const alpha = (t * 0.58).toFixed(3);
        const rx = Math.round(pt.x);
        const ry = Math.round(pt.y);
        px(ctx, rx - 2, ry - 1, 4, 1, `rgba(186, 230, 253, ${alpha})`);
        if (i % 2 === 0) {
          px(ctx, rx, ry - 2 - Math.floor((1 - t) * 3), 2, 2, `rgba(254, 240, 138, ${(t * 0.72).toFixed(3)})`);
        }
      }
    }

    function drawLanternVisitorFx(ctx, fx, animTick) {
      if (!fx || !Number.isFinite(fx.x) || !Number.isFinite(fx.y)) return;
      const now = Date.now();
      const dur = Math.max(200, Number(fx.durationMs) || 600);
      const t = Math.max(0, Math.min(1, (now - (fx.startedAt || 0)) / dur));
      if (t >= 1) return;
      const isSpawn = fx.phase === 'spawn';
      const cx = Math.round(fx.x);
      const cy = Math.round(fx.y);
      const rippleR = isSpawn ? Math.round(6 + t * 18) : Math.round(4 + t * 20);
      const rippleAlpha = ((1 - t) * 0.72).toFixed(3);
      ctx.save();
      ctx.strokeStyle = `rgba(125, 211, 252, ${rippleAlpha})`;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.ellipse(cx, cy, rippleR, Math.max(3, Math.round(rippleR * 0.45)), 0, 0, Math.PI * 2);
      ctx.stroke();
      for (let i = 0; i < 8; i += 1) {
        const ang = (i / 8) * Math.PI * 2 + (isSpawn ? -t * 2.4 : t * 2.2) + animTick * 0.04;
        const rad = isSpawn ? (1 - t) * 16 + 3 : t * 18 + 3;
        const mx = Math.round(cx + Math.cos(ang) * rad);
        const my = Math.round(cy - 6 - (isSpawn ? (1 - t) * 10 : t * 20) + Math.sin(ang) * 4);
        const moteA = ((isSpawn ? Math.sin(t * Math.PI) : (1 - t)) * 0.9).toFixed(3);
        px(ctx, mx, my, 2, 2, i % 2 === 0 ? `rgba(186, 230, 253, ${moteA})` : `rgba(254, 240, 138, ${moteA})`);
      }
      ctx.restore();
    }

    function drawLimeZuCharacter(ctx, actor, isWhale, animTick, extra = null) {
      const x = Math.round(actor.x);
      const y = Math.round(actor.y);
      const facing = actor.facing || 'down';
      const moving = Boolean(actor.moving);
      const onPhone = Boolean(isWhale && actor.onPhone);
      const walkDist = Number(actor.walkDist || 0);
      const fadeAlpha = extra && Number.isFinite(extra.fadeAlpha) ? Math.max(0, Math.min(1, extra.fadeAlpha)) : 1;
      const isLanternVisitor = !isWhale;
      const lanternOn = Boolean(isLanternVisitor && extra?.lanternOn);

      const stridePhase = Math.floor(walkDist / 4.8) % 4;
      const shadowExtra = moving && (stridePhase === 1 || stridePhase === 3) ? 2 : 0;
      const isShallow = extra?.surface === 'shallow_water';
      const isDeep = extra?.surface === 'deep_water';
      const inWater = isShallow || isDeep;
      // 32px chibi sprite sits at dy0 = y - 29 + wadeSink (bottom y + 3; head/hood rows 1..19, torso 20..27, boots 28..31)
      // shallow_water -> submerge ~5px (boots/ankles only); deep_water -> submerge ~10.5px (waist/chest, shoulders & head clearly above!)
      const wadeSink = isDeep ? 2.5 : (isShallow ? 1.0 : 0);
      const waterLineY = isDeep ? Math.round(y - 5) : Math.round(y - 1);
      const waterBob = isDeep
        ? (moving ? Math.sin(walkDist * 0.42) * 0.95 : Math.sin(animTick * 0.14 + x * 0.15) * 0.75)
        : (isShallow
          ? (moving ? Math.sin(walkDist * 0.45) * 0.45 : Math.sin(animTick * 0.14 + x * 0.15) * 0.35)
          : 0);
      ctx.save();
      if (inWater) {
        if (isLanternVisitor) {
          ctx.globalAlpha = 0.94 * fadeAlpha;
          const auraPulse = 0.16 + Math.sin(animTick * 0.18) * 0.04;
          drawWarmLightHalo(ctx, x, y - 12, 18, auraPulse * fadeAlpha, 'rgba(125, 211, 252, 0.36)');
        }
        // Submerged soft aqua shadow + depth-matched pulsing pixel water rings
        px(ctx, x - (isDeep ? 7 : 5), waterLineY - 1, isDeep ? 14 : 10, isDeep ? 3 : 2, isDeep ? 'rgba(12, 74, 110, 0.32)' : 'rgba(14, 116, 144, 0.22)');
        const ringCycle = moving
          ? ((animTick * (isDeep ? 0.12 : 0.1) + walkDist * 0.06) % 1)
          : ((animTick * 0.04 + (x % 7) * 0.13) % 1);
        const rx1 = (isDeep ? 7.0 : 5.0) + ringCycle * (moving ? (isDeep ? 6.0 : 4.2) : (isDeep ? 3.5 : 2.2));
        drawPixelEllipseRing(ctx, x, waterLineY, rx1, rx1 * 0.42, `rgba(232, 250, 255, ${((isDeep ? 0.74 : 0.64) * (1 - ringCycle * 0.72)).toFixed(2)})`);
        if (isDeep || moving) {
          const ring2 = (ringCycle + 0.5) % 1;
          const rx2 = (isDeep ? 5.8 : 4.2) + ring2 * (moving ? (isDeep ? 5.2 : 3.4) : 2.6);
          drawPixelEllipseRing(ctx, x, waterLineY + 0.5, rx2, rx2 * 0.42, `rgba(186, 236, 255, ${((isDeep ? 0.58 : 0.48) * (1 - ring2 * 0.75)).toFixed(2)})`);
        }
      } else if (isLanternVisitor) {
        ctx.globalAlpha = 0.94 * fadeAlpha;
        // Soft sea-glass firefly aura marking the poetic cross-screen projection
        const auraPulse = 0.16 + Math.sin(animTick * 0.18) * 0.04;
        drawWarmLightHalo(ctx, x, y - 12, 18, auraPulse * fadeAlpha, 'rgba(125, 211, 252, 0.36)');
        px(ctx, x - 8 - shadowExtra / 2, y - 2, 16 + shadowExtra, 4, 'rgba(56, 189, 248, 0.24)');
      } else {
        px(ctx, x - 7 - shadowExtra / 2, y - 2, 14 + shadowExtra, 4, 'rgba(16, 16, 22, 0.28)');
      }

      // Clip lower ~30% of legs beneath the waterline when wading in shallow water
      if (inWater) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(x - 24, y - 46, 48, waterLineY - (y - 46));
        ctx.clip();
      }

      // Distance-locked 4-phase split-body pixel-stride cadence (real alternating feet + skirt/cloak swish!)
      const customKey = isWhale
        ? (actor.spriteKey === 'claude' ? 'claudeCustom'
          : (actor.spriteKey === 'qwen' ? 'qwenCustom'
            : (actor.spriteKey === 'grok' ? 'grokCustom' : 'whaleCustom')))
        : 'lanternVisitor';
      const actorSlotMap = {
        whaleCustom: 'actor:whale',
        lanternVisitor: 'actor:lantern',
        claudeCustom: 'actor:claude',
        qwenCustom: 'actor:qwen',
        grokCustom: 'actor:grok',
      };
      const actorSkin = getSkinOverride(actorSlotMap[customKey] || '');
      const singleActorSkin = actorSkin && !isActorSheetSkin(actorSkin.img, actorSkin.meta) ? actorSkin : null;
      const customSheet = actorSkin && !singleActorSkin ? actorSkin.img : assets[customKey];
      const hasCustomSheet = Boolean(singleActorSkin || (customSheet?.complete && customSheet.naturalWidth > 0));
      if (singleActorSkin) {
        const sc = singleActorSkin.meta.scale || 1.0;
        const offY = singleActorSkin.meta.offsetY || 0;
        const natW = singleActorSkin.img.naturalWidth;
        const natH = singleActorSkin.img.naturalHeight;
        const targetH = Math.max(18, Math.round(32 * sc));
        const targetW = Math.min(Math.round(targetH * 1.45), Math.max(14, Math.round(targetH * (natW / Math.max(1, natH)))));
        const footAnchorY = Math.round(y + 3 + offY + wadeSink + waterBob);
        const walkWave = Math.sin(walkDist * 0.42);
        const stepDir = stridePhase === 1 ? -1 : (stridePhase === 3 ? 1 : 0);
        const hopY = moving ? (stepDir === 0 ? -1.2 : -0.2) : (onPhone ? (animTick % 16 < 8 ? 0 : -0.8) : 0);
        const tiltRad = moving ? walkWave * 0.042 : 0;
        const breath = moving ? 0 : Math.sin(animTick * 0.1) * 0.018;
        if (moving && !inWater && (stridePhase === 1 || stridePhase === 3)) {
          const dustX = facing === 'left' ? x + 5 : (facing === 'right' ? x - 7 : x + (stridePhase === 1 ? -4 : 4));
          px(ctx, dustX, y - 1, 2, 1.5, isLanternVisitor ? 'rgba(186, 230, 253, 0.65)' : 'rgba(255, 248, 225, 0.58)');
        }
        ctx.save();
        ctx.translate(Math.round(x), Math.round(footAnchorY));
        const flipSign = facing === 'left' ? -1 : 1;
        ctx.scale(flipSign * (1 - breath * 0.65), 1 + breath);
        ctx.imageSmoothingEnabled = natW > 96;
        ctx.imageSmoothingQuality = 'high';
        if (moving && natH >= 16) {
          // Subtle 2-layer stride for single-PNG skins: alternating left/right foot micro-lift + upper body sway
          const sFootY = Math.round(natH * 0.82);
          const sFootH = Math.max(1, natH - sFootY);
          const dFootH = Math.max(2, Math.round(targetH * 0.18));
          const dFootY = -dFootH;
          const halfSw = Math.max(1, Math.floor(natW / 2));
          const halfDw = targetW / 2;
          const leftLift = stridePhase === 1 ? -1.5 : 0;
          const rightLift = stridePhase === 3 ? -1.5 : 0;
          const scissor = stepDir * 1.1;
          ctx.drawImage(singleActorSkin.img, 0, sFootY, halfSw, sFootH, -halfDw - scissor, dFootY + leftLift, halfDw, dFootH);
          ctx.drawImage(singleActorSkin.img, halfSw, sFootY, natW - halfSw, sFootH, scissor, dFootY + rightLift, halfDw, dFootH);
          ctx.save();
          ctx.translate(stepDir * 0.45, hopY);
          if (tiltRad) ctx.rotate(tiltRad);
          const sUpperH = Math.min(natH, Math.round(natH * 0.85));
          const dUpperH = Math.round(targetH * 0.85);
          ctx.drawImage(singleActorSkin.img, 0, 0, natW, sUpperH, -halfDw, -targetH, targetW, dUpperH);
          ctx.restore();
        } else {
          ctx.translate(0, hopY);
          if (tiltRad) ctx.rotate(tiltRad);
          ctx.drawImage(singleActorSkin.img, -targetW / 2, -targetH, targetW, targetH);
        }
        ctx.restore();
      } else if (hasCustomSheet) {
        const colMap = { down: 0, left: 1, right: 2, up: 3 };
        const col = onPhone ? 0 : (colMap[facing] ?? 0);
        const row = isWhale
          ? ((onPhone || actor.holdingProp) ? 1 : 0)
          : (lanternOn ? 1 : 0);
        const cellW = Math.max(16, Math.round(customSheet.naturalWidth / 4));
        const cellH = Math.max(16, Math.round(customSheet.naturalHeight / 2));
        const sx0 = col * cellW;
        const sy0 = row * cellH;
        const skinSc = actorSkin ? (actorSkin.meta.scale || 1.0) : 1.0;
        const skinOffY = actorSkin ? (actorSkin.meta.offsetY || 0) : 0;
        const drawSize = 32;
        const scaledSize = Math.round(drawSize * skinSc);
        const dx0 = Math.round(x - scaledSize / 2);
        const dy0 = Math.round(y - scaledSize + 3 + skinOffY + wadeSink + waterBob);

        ctx.save();
        ctx.imageSmoothingEnabled = cellW > 48;
        if (ctx.imageSmoothingEnabled) ctx.imageSmoothingQuality = 'high';
        if (moving && cellW >= 24 && cellH >= 24) {
          // 4-phase RPG stride (works proportionally for 128x64, 256x128, and custom scales)
          const stepDir = stridePhase === 1 ? -1 : (stridePhase === 3 ? 1 : 0);
          const dUnit = scaledSize / 32;
          const sUnitX = cellW / 32;
          const sUnitY = cellH / 32;
          const bodyLift = stepDir === 0 ? -1 * dUnit : 0;
          const headSway = stepDir * 0.5 * dUnit;
          const hemSway = -stepDir * 0.85 * dUnit;

          // Subtle ground stepping dust fleck behind trailing foot on dry land
          if (stepDir !== 0 && !inWater) {
            const dustX = facing === 'left' ? x + 5 : (facing === 'right' ? x - 7 : x + stepDir * 4);
            px(ctx, dustX, y - 1, 2, 1.5, isLanternVisitor ? 'rgba(186, 230, 253, 0.65)' : 'rgba(255, 248, 225, 0.58)');
          }

          const sBootY = Math.round(27 * sUnitY);
          const sBootH = Math.max(1, cellH - sBootY);
          const dBootY = Math.round(27 * dUnit);
          const dBootH = Math.max(1, scaledSize - dBootY);

          // 1. Boots / Feet layer — real alternating step instead of glued hopping!
          if (facing === 'left' || facing === 'right') {
            const dirSign = facing === 'right' ? 1 : -1;
            const frontShift = stepDir === 0 ? 0 : (stepDir * 2.1 * dUnit * dirSign);
            const backShift = -frontShift;
            const frontLift = stepDir === 0 ? 0 : -1.1 * dUnit;
            const sFootX = Math.round(8 * sUnitX);
            const sFootW = Math.round(16 * sUnitX);
            const dFootX = Math.round(8 * dUnit);
            const dFootW = Math.round(16 * dUnit);
            // Rear boot first, then front boot (true profile scissor stride!)
            ctx.drawImage(customSheet, sx0 + sFootX, sy0 + sBootY, sFootW, sBootH, dx0 + dFootX + backShift, dy0 + dBootY, dFootW, dBootH);
            ctx.drawImage(customSheet, sx0 + sFootX, sy0 + sBootY, sFootW, sBootH, dx0 + dFootX + frontShift, dy0 + dBootY + frontLift, dFootW, dBootH);
          } else {
            const leftLift = stridePhase === 1 ? -1.6 * dUnit : 0;
            const rightLift = stridePhase === 3 ? -1.6 * dUnit : 0;
            const sHalfW = Math.round(16 * sUnitX);
            const dHalfW = Math.round(16 * dUnit);
            ctx.drawImage(customSheet, sx0, sy0 + sBootY, sHalfW, sBootH, dx0, dy0 + dBootY + leftLift, dHalfW, dBootH);
            ctx.drawImage(customSheet, sx0 + sHalfW, sy0 + sBootY, cellW - sHalfW, sBootH, dx0 + dHalfW, dy0 + dBootY + rightLift, scaledSize - dHalfW, dBootH);
          }

          // 2. Skirt / Cloak Hem layer — gentle swish opposite to stride!
          const sHemY = Math.round(22 * sUnitY);
          const sHemH = Math.round(6 * sUnitY);
          const dHemY = Math.round(22 * dUnit);
          const dHemH = Math.round(6 * dUnit);
          ctx.drawImage(customSheet, sx0, sy0 + sHemY, cellW, sHemH, dx0 + hemSway, dy0 + dHemY + bodyLift, scaledSize, dHemH);

          // 3. Upper Body & Head layer — smooth passing lift & subtle sway!
          const sUpperH = Math.round(23 * sUnitY);
          const dUpperH = Math.round(23 * dUnit);
          ctx.drawImage(customSheet, sx0, sy0, cellW, sUpperH, dx0 + headSway, dy0 + bodyLift, scaledSize, dUpperH);
        } else {
          const idleBob = moving
            ? -Math.abs(Math.sin(walkDist * 0.42)) * 1.8
            : (onPhone
              ? (animTick % 16 < 8 ? 0 : -0.8)
              : (animTick % 36 < 6 ? -0.5 : 0));
          ctx.drawImage(customSheet, sx0, sy0, cellW, cellH, dx0, dy0 + idleBob, scaledSize, scaledSize);
        }
        ctx.restore();
      } else {
        let sheet = null;
        let frameIdx = 0;
        if (onPhone && assets.whalePhone?.complete) {
          sheet = assets.whalePhone;
          const phoneAge = Math.max(0, Math.floor((Date.now() - (actor.phoneStartedAt || 0)) / 120));
          frameIdx = phoneAge < 5 ? phoneAge : 5 + (phoneAge % 4);
        } else if (moving) {
          sheet = isWhale ? assets.whaleRun : assets.playerRun;
          const runStep = walkDist > 0 ? (Math.floor(walkDist / 5.5) % 6) : (Math.floor(animTick / 2) % 6);
          frameIdx = (DIR_OFFSET[facing] ?? 18) + runStep;
        } else {
          sheet = isWhale ? assets.whaleIdle : assets.playerIdle;
          frameIdx = (DIR_OFFSET[facing] ?? 18) + (Math.floor(animTick / 6) % 6);
        }

        if (sheet && sheet.complete && sheet.naturalWidth > 0) {
          ctx.drawImage(sheet, frameIdx * 16, 0, 16, 32, x - 8, Math.round(y - 28 + wadeSink + waterBob), 16, 32);
        } else {
          px(ctx, x - 5, Math.round(y - 16 + wadeSink + waterBob), 10, 14, isWhale ? '#5bb5cf' : '#38bdf8');
          px(ctx, x - 4, Math.round(y - 22 + wadeSink + waterBob), 8, 7, '#fde2cc');
        }
      }

      if (inWater) {
        ctx.restore();
        // Foreground semi-transparent aqua waterline band + bright foam highlight across submerged ankles/waist
        const waveShift = Math.round(Math.sin(animTick * 0.22 + x * 0.2) * (isDeep ? 1.5 : 1.0));
        const bandHalf = isDeep ? 7 : 5;
        px(ctx, x - bandHalf, waterLineY - 1, bandHalf * 2, isDeep ? 2 : 1.5, isDeep ? 'rgba(64, 186, 224, 0.62)' : 'rgba(125, 218, 244, 0.52)');
        px(ctx, x - bandHalf + 1 + waveShift, waterLineY - 1, isDeep ? 4 : 3, 1, 'rgba(240, 252, 255, 0.88)');
        px(ctx, x + 1 - waveShift, waterLineY, isDeep ? 4 : 3, 1, 'rgba(224, 247, 255, 0.76)');
        // Pixel splash droplets kicking up behind & beside character when wading!
        if (moving) {
          const sp = (walkDist * 0.35) % 1;
          const splashH = isDeep ? 4.2 : 2.6;
          const arcY = Math.round(Math.sin(sp * Math.PI) * splashH);
          const dirX = facing === 'left' ? 1 : (facing === 'right' ? -1 : 0);
          px(ctx, Math.round(x - bandHalf - sp * 2.6 + dirX * 2), waterLineY - 1 - arcY, 1.5, 1.5, 'rgba(240, 252, 255, 0.9)');
          px(ctx, Math.round(x + bandHalf - 1 + sp * 2.6 + dirX * 2), waterLineY - 1 - Math.round(Math.sin(((sp + 0.45) % 1) * Math.PI) * (splashH * 0.85)), 1.5, 1.5, 'rgba(224, 247, 255, 0.84)');
          if (isDeep && (stridePhase === 1 || stridePhase === 3)) {
            px(ctx, Math.round(x + dirX * 4 + (stridePhase === 1 ? -2 : 2)), waterLineY - 3, 1, 1, 'rgba(255, 255, 255, 0.92)');
          }
        }
      }

      if (lanternOn && !hasCustomSheet) {
        const sway = moving ? Math.round(Math.sin(walkDist * 0.35) * 1.2) : (animTick % 16 < 8 ? 0 : 1);
        const lx = facing === 'left' ? x - 11 : x + 7;
        const ly = y - 13 + sway;
        px(ctx, lx + 1, ly - 3, 2, 2, '#78350f');
        px(ctx, lx, ly - 1, 4, 1, '#92400e');
        px(ctx, lx, ly, 4, 5, '#fef08a');
        px(ctx, lx + 1, ly + 1, 2, 3, '#fffbeb');
        px(ctx, lx, ly + 5, 4, 1, '#b45309');
      } else if (isLanternVisitor) {
        // Gentle orbiting stardust firefly wisp around the custom hooded Lantern Visitor
        const wx = x + Math.round(Math.cos(animTick * 0.14) * 11);
        const wy = y - 18 + Math.round(Math.sin(animTick * 0.2) * 3);
        px(ctx, wx, wy, 2, 2, lanternOn ? '#fef08a' : '#bae6fd');
      }

      if (onPhone) {
        const bob = animTick % 8 < 4 ? -1 : 0;
        px(ctx, x + 6, y - 30 + bob, 6, 8, '#1e293b');
        px(ctx, x + 7, y - 29 + bob, 4, 6, '#4ade80');
      } else if (isWhale && actor.activityState === 'resting') {
        const zy = y - 32 - (animTick % 4);
        px(ctx, x + 7, zy, 5, 1, '#fef3c7');
        px(ctx, x + 9, zy + 1, 2, 1, '#fef3c7');
        px(ctx, x + 7, zy + 2, 5, 1, '#fef3c7');
      } else if (isWhale && actor.activityState === 'working') {
        px(ctx, x + 7, y - 30, 4, 4, animTick % 4 < 2 ? '#5bb5cf' : '#fde047');
      }

      if (!extra?.skipNametag && fadeAlpha > 0.25) {
        const tagBg = extra?.tagBg || (isWhale ? 'rgba(30, 92, 114, 0.84)' : 'rgba(14, 72, 92, 0.78)');
        drawNametag(
          ctx,
          x,
          isDeep ? waterLineY + 2 : y,
          actor.label || (isWhale ? 'TA' : '萤光旅人'),
          tagBg,
        );
      }

      if (isWhale && actor.emoteText && !actor.bubbleText) {
        ctx.save();
        ctx.font = 'bold 8px "Segoe UI", "Microsoft YaHei", sans-serif';
        const txt = String(actor.emoteText).slice(0, 14);
        const tw = Math.ceil(ctx.measureText(txt).width);
        const bx = Math.round(x - (tw + 8) / 2);
        const by = Math.round(y - 42);
        px(ctx, bx, by, tw + 8, 12, 'rgba(15, 23, 42, 0.80)');
        ctx.fillStyle = '#fde68a';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(txt, bx + (tw + 8) / 2, by + 6);
        ctx.restore();
      }
      ctx.restore();
    }

    function computeCamera(sceneId, cssW, cssH, focusX, focusY, smoothCam, zoomOverride = null) {
      const def = SCENES[sceneId] || SCENES.home;
      const worldW = def.cols * TILE;
      const worldH = def.rows * TILE;
      const safeW = Math.max(200, Number(cssW) || 640);
      const safeH = Math.max(140, Number(cssH) || 400);
      const minCoverZoom = Math.max(safeW / worldW, safeH / worldH);
      const desiredZoom = Number.isFinite(Number(zoomOverride)) && Number(zoomOverride) > 0 ? Number(zoomOverride) : 2;
      const zoom = Math.max(desiredZoom, minCoverZoom);
      const viewW = Math.min(worldW, Math.max(160, Math.round(safeW / zoom)));
      const viewH = Math.min(worldH, Math.max(120, Math.round(safeH / zoom)));
      const rawX = smoothCam && Number.isFinite(smoothCam.x) ? smoothCam.x : (focusX - viewW / 2);
      const rawY = smoothCam && Number.isFinite(smoothCam.y) ? smoothCam.y : (focusY - viewH / 2);
      const camX = Math.max(0, Math.min(worldW - viewW, Math.round(rawX)));
      const camY = Math.max(0, Math.min(worldH - viewH, Math.round(rawY)));
      return { camX, camY, viewW, viewH, worldW, worldH, zoom };
    }

    function renderDynamicWeatherAndFurniture(ctx, sceneId, sky, st, animTick, worldW, worldH, hasHdBackdrop = false) {
      const weather = st?.weather || {};
      const cond = String(weather.condition || '').toLowerCase();
      const isRain = Boolean(weather.is_rain || cond === 'rain' || cond === 'storm');
      const isSnow = Boolean(weather.is_snow || cond === 'snow');
      const isCloudy = ['cloudy', 'overcast', 'fog'].includes(cond);
      const weatherIntensity = resolveWeatherIntensity(weather);

      if (sceneId === 'home') {
        // 1. Live sky + stars / snow / rain through sunroom bay windows (fallback only when layered transparent glass cutout isn't active)
        if (!hasHdBackdrop) {
          const windowPanes = [[10 * TILE + 5, 2 * TILE + 5, 3 * TILE - 10, 2 * TILE - 10], [14 * TILE + 5, 2 * TILE + 5, 3 * TILE - 10, 2 * TILE - 10]];
          for (const [x0, y0, w0, h0] of windowPanes) {
            if (sky.stars) {
              const b = animTick % 12 < 6;
              px(ctx, x0 + 8, y0 + 10, 2, 2, b ? '#fef08a' : '#cbd5e1');
              px(ctx, x0 + w0 - 12, y0 + 22, 2, 2, b ? '#cbd5e1' : '#fef08a');
            }
            if (isSnow || isRain) {
              ctx.save();
              ctx.beginPath();
              ctx.rect(x0, y0, w0, h0);
              ctx.clip();
              drawWindowWeatherParticles(ctx, x0, y0, w0, h0, animTick, {
                isSnow,
                isRain,
                isNight: sky.bucket === 'night',
                intensity: weatherIntensity,
              });
              ctx.restore();
            }
          }
        }

        // 2. Diagonal warm daytime sunbeams pouring onto sunroom floor!
        if (sky.sunbeams) {
          ctx.save();
          ctx.fillStyle = 'rgba(255, 246, 200, 0.14)';
          if (hasHdBackdrop) {
            for (const [bx0, bx1] of [[292, 336], [352, 416], [432, 474]]) {
              ctx.beginPath();
              ctx.moveTo(bx0, 24);
              ctx.lineTo(bx1, 24);
              ctx.lineTo(bx1 + 14, 152);
              ctx.lineTo(bx0 + 14, 152);
              ctx.closePath();
              ctx.fill();
            }
          } else {
            ctx.beginPath();
            ctx.moveTo(10 * TILE + 4, 4 * TILE);
            ctx.lineTo(13 * TILE - 4, 4 * TILE);
            ctx.lineTo(14 * TILE, 8 * TILE);
            ctx.lineTo(11 * TILE, 8 * TILE);
            ctx.closePath();
            ctx.fill();
            ctx.beginPath();
            ctx.moveTo(14 * TILE + 4, 4 * TILE);
            ctx.lineTo(17 * TILE - 4, 4 * TILE);
            ctx.lineTo(17 * TILE, 8 * TILE);
            ctx.lineTo(15 * TILE, 8 * TILE);
            ctx.closePath();
            ctx.fill();
          }
          ctx.restore();
        }

        // 3. Animated 4-frame flickering Fireplace Flames (LimeZu fallback only; HD loft has blue armchair & warm lamp there)
        if (!hasHdBackdrop) {
          const ff = Math.floor(animTick / 3) % 4;
          const fx = 5 * TILE + 11;
          const fy = 12 * TILE + 3;
          px(ctx, fx, fy + (ff % 2), 10, 6 - (ff % 2), '#f97316');
          px(ctx, fx + 2, fy + 1 - (ff === 2 ? 1 : 0), 6, 4, '#facc15');
          px(ctx, fx + 4, fy + 2, 2, 2, '#fef9c3');
          if (ff === 1 || ff === 3) px(ctx, fx + 3 + ff, fy - 2, 1, 1, '#fde047');
        }

        // 4. Steaming tea cup & cake aroma wisps on living coffee table + sunroom table
        const steam = Math.floor(animTick / 4) % 4;
        px(ctx, hasHdBackdrop ? 286 : (9 * TILE + 11), (hasHdBackdrop ? 355 : (15 * TILE - 2)) - steam, 1, 2, 'rgba(255,255,255,0.65)');
        px(ctx, hasHdBackdrop ? 384 : (13 * TILE + 7), (hasHdBackdrop ? 104 : (6 * TILE - 2)) - ((steam + 2) % 4), 1, 2, 'rgba(255,255,255,0.60)');

        // 5. Working computer monitor animated scrolling pixels (LimeZu fallback only)
        if (!hasHdBackdrop) {
          if (String(st?.activity_state || '') === 'working') {
            const line = Math.floor(animTick / 3) % 3;
            px(ctx, 21 * TILE + 4, 5 * TILE + 7 + line * 2, 10, 1, '#5bb5cf');
            px(ctx, 21 * TILE + 4, 5 * TILE + 12, 12, 1, '#6ee7b7');
          }
          // User's dual-monitor live animated code editor + terminal screens
          const uLine = Math.floor(animTick / 4) % 4;
          px(ctx, 13 * TILE + 6, 11 * TILE + 2, 10, 1, '#38bdf8');
          px(ctx, 13 * TILE + 6, 11 * TILE + 4, 13, 1, '#4ade80');
          px(ctx, 13 * TILE + 6, 11 * TILE + 6, 8 + (uLine % 2) * 4, 1, '#fbbf24');
          px(ctx, 13 * TILE + 26, 11 * TILE + 3, 9, 1, '#a78bfa');
          px(ctx, 13 * TILE + 26, 11 * TILE + 5 + (uLine % 2), 6, 2, '#34d399');
        }

        // 5b. Live drinks/snacks Whale Maid delivered to YOUR workstation coaster!
        const deskItems = Array.isArray(st?.player_desk_items) ? st.player_desk_items : [];
        for (let di = 0; di < Math.min(2, deskItems.length); di += 1) {
          const prop = deskItems[deskItems.length - 1 - di];
          const pxX = (hasHdBackdrop ? 446 : (13 * TILE + 38)) - di * 10;
          const pxY = hasHdBackdrop ? 320 : (11 * TILE + 11);
          if (prop.kind === 'cake') {
            px(ctx, pxX - 1, pxY + 2, 8, 5, '#fef3c7');
            px(ctx, pxX, pxY + 1, 6, 2, '#fb7185');
            px(ctx, pxX + 2, pxY, 2, 2, '#ef4444');
          } else {
            const liquidCol = prop.kind === 'coffee' ? '#78350f' : (prop.kind === 'milk_tea' ? '#d97706' : (prop.kind === 'soda' ? '#38bdf8' : '#b45309'));
            px(ctx, pxX, pxY + 1, 6, 6, '#f8fafc');
            px(ctx, pxX + 6, pxY + 2, 2, 3, '#cbd5e1');
            px(ctx, pxX + 1, pxY + 2, 4, 2, liquidCol);
            if (prop.steam !== false) {
              const stOff = Math.floor((animTick + di * 3) / 4) % 4;
              px(ctx, pxX + 2, pxY - 2 - stOff, 1, 2, 'rgba(255, 255, 255, 0.78)');
              px(ctx, pxX + 4, pxY - 1 - ((stOff + 2) % 4), 1, 2, 'rgba(255, 255, 255, 0.62)');
            }
          }
        }

        // 5c. Sunroom Focus Greenhouse: bloomed specimen pots + live growing Pomodoro flower!
        const flowers = Array.isArray(st?.greenhouse_flowers) ? st.greenhouse_flowers : [];
        for (let fi = 0; fi < Math.min(5, flowers.length); fi += 1) {
          const flw = flowers[flowers.length - 1 - fi];
          const fx0 = (hasHdBackdrop ? 356 : (11 * TILE + 14)) + fi * 11;
          const fy0 = hasHdBackdrop ? 96 : (4 * TILE + 2);
          px(ctx, fx0, fy0 + 5, 6, 4, '#b45309');
          px(ctx, fx0 + 2, fy0 + 2, 2, 3, '#22c55e');
          px(ctx, fx0 + 1, fy0, 4, 3, flw.color || '#60a5fa');
          px(ctx, fx0 + 2, fy0 + 1, 2, 1, '#fef9c3');
        }
        const fs = st?.focus_session;
        if (fs?.active) {
          const nowSec = Date.now() / 1000;
          const totalSec = Math.max(60, (fs.ends_ts || nowSec + 60) - (fs.started_ts || nowSec));
          const progress = Math.max(0, Math.min(1, (nowSec - (fs.started_ts || nowSec)) / totalSec));
          const stage = progress >= 0.9 ? 3 : (progress >= 0.55 ? 2 : (progress >= 0.2 ? 1 : 0));
          const gx = hasHdBackdrop ? 381 : (13 * TILE + 6);
          const gy = hasHdBackdrop ? 104 : (6 * TILE + 2);
          px(ctx, gx - 2, gy + 3, 10, 6, '#9a3412');
          px(ctx, gx - 1, gy + 2, 8, 2, '#c2410c');
          if (stage === 0) {
            px(ctx, gx + 2, gy + 1, 2, 2, '#a3e635');
          } else if (stage === 1) {
            px(ctx, gx + 2, gy - 2, 2, 4, '#22c55e');
            px(ctx, gx, gy - 3, 3, 2, '#86efac');
            px(ctx, gx + 3, gy - 3, 3, 2, '#4ade80');
          } else if (stage === 2) {
            px(ctx, gx + 2, gy - 5, 2, 7, '#16a34a');
            px(ctx, gx - 1, gy - 4, 3, 2, '#4ade80');
            px(ctx, gx + 4, gy - 4, 3, 2, '#4ade80');
            px(ctx, gx + 1, gy - 8, 4, 4, fs.color || '#60a5fa');
          } else {
            px(ctx, gx + 2, gy - 6, 2, 8, '#16a34a');
            px(ctx, gx - 2, gy - 11, 10, 6, fs.color || '#60a5fa');
            px(ctx, gx + 1, gy - 9, 4, 2, '#fef08a');
          }
          if (animTick % 12 < 6) {
            px(ctx, gx + 6, gy - 10 - (animTick % 4), 2, 2, '#fef08a');
          }
        }

        // 5d. Live Agent Artisan Helper Bot when built-in Agent is actively executing a task!
        if (st?.work?.active) {
          const ax = hasHdBackdrop ? 470 : (16 * TILE + 4);
          const ay = hasHdBackdrop ? 344 : (12 * TILE + 8);
          const bob = (animTick % 8 < 4) ? -1 : 0;
          px(ctx, ax - 6, ay + 4, 12, 3, 'rgba(15, 23, 42, 0.3)');
          // Holographic blue blueprint console
          px(ctx, ax - 9, ay - 12 + bob, 18, 8, 'rgba(56, 189, 248, 0.25)');
          px(ctx, ax - 8, ay - 11 + bob, 16, 1, '#38bdf8');
          px(ctx, ax - 7, ay - 9 + bob, 10 + (animTick % 5), 1, '#7dd3fc');
          // Cute pixel Artisan Bot chassis
          px(ctx, ax - 5, ay - 6 + bob, 10, 9, '#e2e8f0');
          px(ctx, ax - 4, ay - 5 + bob, 8, 4, '#0f172a');
          px(ctx, ax - 3, ay - 4 + bob, 2, 2, '#38bdf8');
          px(ctx, ax + 1, ay - 4 + bob, 2, 2, '#38bdf8');
          px(ctx, ax - 1, ay - 9 + bob, 2, 3, '#f59e0b');
          // Flying golden hammer sparks!
          if (animTick % 6 < 3) {
            px(ctx, ax - 8 + (animTick % 7), ay - 2 - (animTick % 5), 2, 2, '#fde047');
            px(ctx, ax + 5, ay - 5 - (animTick % 4), 1, 1, '#fb923c');
          }
        }

        // 6. Twinkling sparkle pixel over gifted shelf collectibles
        if (Array.isArray(st?.shelf_items) && st.shelf_items.length > 0 && animTick % 24 < 6) {
          const idx = Math.floor(animTick / 24) % Math.min(6, st.shelf_items.length);
          if (hasHdBackdrop) {
            px(ctx, 544 + idx * 20, 44 + (idx % 2) * 24, 2, 2, '#fef08a');
          } else {
            px(ctx, 18 * TILE + 9 + idx * 15, 3 * TILE + 4, 2, 2, '#fef08a');
          }
        }
      } else if (sceneId === 'town') {
        // ── Pure Cozy 48×38 Town Animated Details ──
        // 1. NW Mountain Waterfall cascading into West River (HD layered scenes use V6 drawLiveWaterEffects!)
        if (!hasHdBackdrop) {
          for (let wf = 0; wf < 5; wf += 1) {
            const wy = 1 * TILE + 8 + ((Math.floor(animTick * 1.4) + wf * 10) % 44);
            px(ctx, 1 * TILE + 8 + (wf % 3) * 7, wy, 2, 7, 'rgba(255, 255, 255, 0.85)');
          }
          const mistR = (animTick % 12 < 6) ? 14 : 18;
          px(ctx, 1 * TILE + 12 - mistR / 2, 4 * TILE + 12, mistR, 4, 'rgba(224, 242, 254, 0.72)');
        }

        // 2. Carved Stone Waterbird Fountain Jets & Ripples (HD layered fountain renders Y-sorted V6 water in pushSceneLayerProps!)
        if (!hasHdBackdrop) {
          const fcx = 20 * TILE + 24;
          const fcy = 16 * TILE + 26;
          const jetPhase = animTick % 10;
          px(ctx, fcx + 8, fcy - 26 - (jetPhase % 2), 2, 2, '#ffffff');
          px(ctx, fcx + 10, fcy - 27 + (jetPhase % 2), 2, 2, '#bae6fd');
          px(ctx, fcx + 11, fcy - 24 + (jetPhase % 3), 2, 3, '#e0f2fe');
          px(ctx, fcx + 10, fcy - 18 + (jetPhase % 4), 2, 4, 'rgba(224, 242, 254, 0.85)');
          const fallShift = animTick % 4;
          px(ctx, fcx - 8, fcy - 8 + fallShift, 2, 5, 'rgba(255, 255, 255, 0.82)');
          px(ctx, fcx + 6, fcy - 8 + ((fallShift + 2) % 4), 2, 5, 'rgba(255, 255, 255, 0.82)');
          const rip = (animTick % 14);
          if (rip < 10) {
            const rr = 4 + Math.floor(rip * 0.9);
            px(ctx, fcx - rr, fcy + 2, rr * 2, 1, 'rgba(224, 242, 254, 0.58)');
            px(ctx, fcx - Math.round(rr * 0.6), fcy - 1, Math.round(rr * 1.2), 1, 'rgba(255, 255, 255, 0.5)');
          }
        }

        // 3. Floating pixel musical notes drifting up from the Street Vinyl Kiosk (`vinyl_dark` at north-east row)
        for (let n = 0; n < 2; n += 1) {
          const nAge = (animTick + n * 14) % 28;
          const nx = (hasHdBackdrop ? 616 : (36 * TILE + 12)) + n * 14 + Math.round(Math.sin(nAge * 0.25) * 4);
          const ny = (hasHdBackdrop ? 68 : (5 * TILE + 2)) - Math.floor(nAge * 0.65);
          const col = n === 0 ? '#f472b6' : '#38bdf8';
          px(ctx, nx, ny, 3, 2, col);
          px(ctx, nx + 2, ny - 4, 1, 5, col);
          px(ctx, nx + 2, ny - 4, 3, 1, col);
        }

        // 4. Campfire flames & rising ember sparks (aligned to layered campfire at 158, 374)
        if (hasHdBackdrop) {
          for (let em = 0; em < 3; em += 1) {
            const eAge = (animTick + em * 7) % 18;
            const ex = 156 + ((em * 3 + Math.round(Math.sin(eAge * 0.4) * 3)) % 7) - 2;
            const ey = 370 - Math.floor(eAge * 0.8);
            px(ctx, ex, ey, 1.5, 1.5, em % 2 === 0 ? '#fde047' : '#fb923c');
          }
        } else if (assets.campfire?.complete) {
          const cf = Math.floor(animTick / 3) % 4;
          ctx.drawImage(assets.campfire, cf * 16, 0, 16, 16, 14 * TILE, 22 * TILE, 16, 16);
          px(ctx, 14 * TILE + 6 + (animTick % 5), 22 * TILE - (animTick % 9), 1, 1, '#fde047');
        }

        // 5. Palette-Matched Sparkling Water Shimmer (fallback only when HD layered water is inactive)
        if (!hasHdBackdrop) {
          const shimmerSpots = [
            [1, 10], [1, 15], [2, 27], [5, 25], [10, 27], [12, 30],
            [3, 35], [10, 35], [18, 36], [26, 36], [36, 35], [43, 34],
          ];
          for (let si = 0; si < shimmerSpots.length; si += 1) {
            const [sx, sy] = shimmerSpots[si];
            const phase = (animTick + si * 7) % 24;
            const drift = Math.floor(Math.sin((animTick + si * 9) * 0.08) * 3);
            const wx0 = sx * TILE + 3 + drift;
            const wy0 = sy * TILE + 6;
            px(ctx, wx0, wy0, phase < 12 ? 9 : 6, 1, 'rgba(224, 247, 255, 0.72)');
            px(ctx, wx0 + 3, wy0 + 3, phase < 12 ? 5 : 8, 1, 'rgba(147, 217, 255, 0.58)');
          }
          const foamW = (animTick % 10 < 5) ? 6 : 8;
          px(ctx, 8 * TILE + 1, 25 * TILE + 12, foamW, 1, 'rgba(255, 255, 255, 0.72)');
          px(ctx, 3 * TILE + 2, 20 * TILE + 14, foamW, 1, 'rgba(255, 255, 255, 0.72)');
        }

        // 6. Cafe chimney smoke wisps (aligned to layered cafe_red stone chimney at 314, 68)
        for (let s = 0; s < 3; s += 1) {
          const age = (Math.floor(animTick / 4) + s * 6) % 18;
          const sx = (hasHdBackdrop ? 314 : (18 * TILE + 4)) + Math.floor(age * 0.4);
          const sy = (hasHdBackdrop ? 68 : (4 * TILE)) - age;
          px(ctx, sx, sy, 3, 2, `rgba(255,255,255,${Math.max(0.08, 0.52 - age * 0.025).toFixed(2)})`);
        }

        // 7. South Crescent Beach Drift Bottle Cove (town:bottle_cove)
        const bBob = Math.floor(Math.sin(animTick * 0.14) * 1.6);
        const bx0 = 22 * TILE + 6;
        const by0 = 34 * TILE + 4 + bBob;
        px(ctx, 20 * TILE + 4, 32 * TILE + 6, 3, 2, '#fbcfe8');
        px(ctx, 25 * TILE + 8, 32 * TILE + 8, 3, 2, '#fef08a');
        px(ctx, bx0 - 2, by0 + 5, 10, 2, 'rgba(224, 242, 254, 0.55)');
        px(ctx, bx0, by0, 6, 6, '#34d399');
        px(ctx, bx0 + 1, by0 + 1, 4, 4, '#a7f3d0');
        px(ctx, bx0 + 2, by0 + 2, 2, 2, '#fef3c7');
        px(ctx, bx0 + 1, by0 - 2, 4, 2, '#b45309');
        if (animTick % 20 < 7) px(ctx, bx0 + 5, by0 - 3, 2, 2, '#fef08a');

        // 8. Live Agent Artisan Bot on Central Waterbird Plaza when Agent runs
        if (st?.work?.active) {
          const ax = 23 * TILE + 8;
          const ay = 20 * TILE;
          const bob = (animTick % 8 < 4) ? -1 : 0;
          px(ctx, ax - 5, ay - 6 + bob, 10, 9, '#e2e8f0');
          px(ctx, ax - 4, ay - 5 + bob, 8, 4, '#0f172a');
          px(ctx, ax - 3, ay - 4 + bob, 2, 2, '#38bdf8');
          px(ctx, ax + 1, ay - 4 + bob, 2, 2, '#38bdf8');
          if (animTick % 6 < 3) px(ctx, ax + 6, ay - 6, 2, 2, '#fde047');
        }
      } else if (sceneId === 'sandbox') {
        // ── East Valley 64x44 Sandbox South Lake Shimmer (fallback only when HD layered water is inactive) ──
        if (!hasHdBackdrop) {
          for (let si = 0; si < 10; si += 1) {
            const sx = 4 + si * 6;
            const sy = 38 + (si % 3);
            const drift = Math.floor(Math.sin((animTick + si * 7) * 0.08) * 3);
            px(ctx, sx * TILE + drift, sy * TILE + 6, 8, 1, 'rgba(224, 247, 255, 0.70)');
            px(ctx, sx * TILE + 3 - drift, sy * TILE + 9, 5, 1, 'rgba(147, 217, 255, 0.55)');
          }
        }
      } else if (sceneId === 'west_peninsula') {
        // ── West Lighthouse Peninsula Ocean Surf Shimmer (fallback only when HD layered water is inactive) ──
        if (!hasHdBackdrop) {
          const oceanSpots = [
            [1, 5], [1, 14], [2, 22], [10, 1], [20, 1], [30, 6], [31, 18], [16, 23], [24, 23],
          ];
          for (let si = 0; si < oceanSpots.length; si += 1) {
            const [sx, sy] = oceanSpots[si];
            const phase = (animTick + si * 9) % 24;
            const drift = Math.floor(Math.sin((animTick + si * 8) * 0.08) * 3);
            px(ctx, sx * TILE + 2 + drift, sy * TILE + 6, phase < 12 ? 9 : 6, 1, 'rgba(224, 247, 255, 0.75)');
            px(ctx, sx * TILE + 5 + drift, sy * TILE + 9, phase < 12 ? 5 : 8, 1, 'rgba(147, 217, 255, 0.58)');
          }
        }
      } else if (sceneId === 'teashop') {
        // ── Qwen's Boutique Milk Tea & Dessert Shop Indoor Live Details ──
        // When layeredScene is active, arched window rain/snow/stars are rendered behind the transparent glass cutout in drawLayeredGround()!
        if (!hasHdBackdrop && (isSnow || isRain)) {
          const wx0 = 10 * TILE + 2;
          const wy0 = 1 * TILE + 2;
          const ww0 = 4 * TILE - 4;
          const wh0 = 3 * TILE - 6;
          ctx.save();
          ctx.beginPath();
          ctx.rect(wx0, wy0, ww0, wh0);
          ctx.clip();
          drawWindowWeatherParticles(ctx, wx0, wy0, ww0, wh0, animTick, {
            isSnow,
            isRain,
            isNight: sky.bucket === 'night',
            intensity: weatherIntensity,
          });
          ctx.restore();
        }
        // Subtle rising milk-tea steam over marble shaker counter & upper/lower dessert booths!
        const stOff = Math.floor(animTick / 4) % 4;
        px(ctx, 84, 96 - stOff, 1.2, 2.5, 'rgba(255, 255, 255, 0.66)');
        px(ctx, 290, 96 - ((stOff + 2) % 4), 1.2, 2.5, 'rgba(255, 255, 255, 0.58)');
        px(ctx, 290, 156 - ((stOff + 1) % 4), 1.2, 2.5, 'rgba(255, 255, 255, 0.58)');
      } else if (sceneId === 'library') {
        // ── Claude's Lakeside Bookstore & Library Indoor Live Details ──
        // When layeredScene is active, 6-pane lakeside window rain/snow/stars render cleanly behind transparent glass in drawLayeredGround()!
        if (!hasHdBackdrop && (isSnow || isRain)) {
          const wx0 = 10 * TILE + 8;
          const wy0 = 1 * TILE + 2;
          const ww0 = 5 * TILE - 12;
          const wh0 = 3 * TILE - 4;
          ctx.save();
          ctx.beginPath();
          ctx.rect(wx0, wy0, ww0, wh0);
          ctx.clip();
          drawWindowWeatherParticles(ctx, wx0, wy0, ww0, wh0, animTick, {
            isSnow,
            isRain,
            isNight: sky.bucket === 'night',
            intensity: weatherIntensity,
          });
          ctx.restore();
        }
        // Steaming teacup on reading desk + gentle cat purr sparkle on terracotta chair!
        const stOff = Math.floor(animTick / 4) % 4;
        px(ctx, 98, 130 - stOff, 1.2, 2.5, 'rgba(255, 255, 255, 0.68)');
        if (animTick % 26 < 6) {
          px(ctx, 314, 120 - (animTick % 4), 1.5, 1.5, '#fef08a');
        }
      }

      // Shared Outdoor Ambient Particles (fireflies / butterflies / rain / snow / clouds)
      if (sceneId !== 'home' && sceneId !== 'teashop' && sceneId !== 'library') {
        if (!isRain && !isSnow) {
          if (sky.bucket === 'night') {
            for (let i = 0; i < 8; i += 1) {
              const bx = 4 * TILE + ((i * 73 + Math.floor(Math.sin((animTick + i * 19) * 0.06) * 16)) % Math.max(64, worldW - 8 * TILE));
              const by = 6 * TILE + ((i * 41 + Math.floor(Math.cos((animTick + i * 13) * 0.07) * 12)) % Math.max(64, worldH - 12 * TILE));
              if ((animTick + i * 7) % 16 < 10) px(ctx, bx, by, 2, 2, '#fef08a');
            }
          } else if (sky.bucket === 'day') {
            for (let i = 0; i < 4; i += 1) {
              const bx = 6 * TILE + ((i * 110 + animTick + Math.floor(Math.sin(animTick * 0.1 + i) * 8)) % Math.max(64, worldW - 12 * TILE));
              const by = 6 * TILE + ((i * 46) % Math.max(64, worldH - 12 * TILE)) + Math.floor(Math.sin(animTick * 0.2 + i * 2) * 5);
              px(ctx, bx, by, 2, 1, i % 2 === 0 ? '#fef08a' : '#f9a8d4');
            }
          }
        }
        if (isSnow) {
          drawOutdoorSnow(ctx, worldW, worldH, animTick, sky, weather);
        } else if (isRain) {
          drawOutdoorRain(ctx, worldW, worldH, animTick, sky, weather);
        } else if (isCloudy) {
          const cx = (animTick * 0.6) % (worldW + 180) - 90;
          px(ctx, cx, 50, 110, 40, 'rgba(25, 35, 50, 0.07)');
          px(ctx, (cx + 320) % (worldW + 180) - 90, 220, 128, 44, 'rgba(25, 35, 50, 0.06)');
        }
      }

      // 4-period atmospheric color glaze
      if (sky.tint) {
        px(ctx, 0, 0, worldW, worldH, sky.tint);
      }

      // Scene-specific Warm Radial Halos & Sweeping Coastal Lighthouse Beam!
      if (sceneId === 'home') {
        if (sky.lightOn) {
          if (hasHdBackdrop) {
            // Exact measured 48x32 loft lamp bulbs (world 768x512)
            drawWarmLightHalo(ctx, 63, 71, 34, sky.lampAlpha);      // Bedroom nightstand lamp
            drawWarmLightHalo(ctx, 679, 134, 36, sky.lampAlpha);    // Study desk lamp
            drawWarmLightHalo(ctx, 148, 273, 44, sky.lampAlpha);    // Living room tall floor lamp
            drawWarmLightHalo(ctx, 453, 457, 36, sky.lampAlpha);    // Entrance door floor lamp
            drawWarmLightHalo(ctx, 384, 112, 42, sky.lampAlpha * 0.55); // Sunroom warm ambient glow
          } else {
            const firePulse = 0.22 + Math.sin(animTick * 0.25) * 0.04;
            drawWarmLightHalo(ctx, 6 * TILE, 12 * TILE + 8, 48, firePulse + sky.lampAlpha * 0.4, 'rgba(255, 168, 76, 0.34)');
            drawWarmLightHalo(ctx, 5 * TILE + 8, 3 * TILE + 8, 34, sky.lampAlpha);
            drawWarmLightHalo(ctx, 7 * TILE + 8, 12 * TILE, 42, sky.lampAlpha);
            drawWarmLightHalo(ctx, 14 * TILE + 8, 11 * TILE + 8, 38, sky.lampAlpha * 0.85, 'rgba(125, 211, 252, 0.28)');
            drawWarmLightHalo(ctx, 22 * TILE, 6 * TILE, 38, sky.lampAlpha);
          }
        }
      } else if (sceneId === 'town') {
        const campPulse = 0.24 + Math.sin(animTick * 0.3) * 0.05;
        // Aligned to layered SW campfire center (158, 374) instead of legacy LimeZu tile (232, 360)
        drawWarmLightHalo(ctx, hasHdBackdrop ? 158 : (14 * TILE + 8), hasHdBackdrop ? 374 : (22 * TILE + 8), 44, campPulse + sky.lampAlpha * 0.4, 'rgba(255, 160, 68, 0.36)');
        if (sky.lightOn) {
          if (hasHdBackdrop) {
            // Exact measured lamp bulbs: West Bridge 4 posts, East Arch 2 lanterns, SW & East streetlamps, Pier 2 lanterns
            for (const [lx, ly, rad] of [
              [35, 215, 26], [143, 215, 26], [35, 249, 26], [145, 250, 26],
              [668, 174, 28], [748, 174, 28],
              [295, 358, 34], [559, 330, 34],
              [453, 441, 28], [555, 451, 28],
              [694, 466, 36], // SE Lighthouse lantern dome
            ]) {
              drawWarmLightHalo(ctx, lx, ly, rad, sky.lampAlpha);
            }
            // Warm glowing shop & cottage windows + pelican fountain blue shimmer
            drawWarmLightHalo(ctx, 174, 102, 36, sky.lampAlpha * 0.80);
            drawWarmLightHalo(ctx, 292, 146, 38, sky.lampAlpha * 0.85);
            drawWarmLightHalo(ctx, 387, 142, 36, sky.lampAlpha * 0.80);
            drawWarmLightHalo(ctx, 492, 148, 40, sky.lampAlpha * 0.88);
            drawWarmLightHalo(ctx, 613, 136, 38, sky.lampAlpha * 0.88, 'rgba(125, 211, 252, 0.28)');
            drawWarmLightHalo(ctx, 566, 266, 40, sky.lampAlpha * 0.85);
            drawWarmLightHalo(ctx, 611, 386, 34, sky.lampAlpha * 0.80);
            drawWarmLightHalo(ctx, 704, 386, 34, sky.lampAlpha * 0.80);
            drawWarmLightHalo(ctx, 406, 256, 36, sky.lampAlpha * 0.50, 'rgba(125, 211, 252, 0.28)');
          } else {
            for (const [lx, ly] of [
              [17, 14], [25, 14], [17, 20], [25, 20],
              [20, 9], [27, 20], [34, 15], [13, 20], [42, 15], [31, 30], [45, 16], [34, 34],
            ]) {
              drawWarmLightHalo(ctx, lx * TILE + 8, ly * TILE + 4, 34, sky.lampAlpha);
            }
            drawWarmLightHalo(ctx, 8 * TILE + 8, 5 * TILE + 8, 36, sky.lampAlpha * 0.85);
            drawWarmLightHalo(ctx, 17 * TILE + 8, 6 * TILE + 8, 42, sky.lampAlpha * 0.95);
            drawWarmLightHalo(ctx, 29 * TILE + 8, 6 * TILE + 8, 40, sky.lampAlpha * 0.90);
            drawWarmLightHalo(ctx, 37 * TILE, 7 * TILE + 8, 38, sky.lampAlpha * 0.90, 'rgba(244, 114, 182, 0.26)');
            drawWarmLightHalo(ctx, 30 * TILE + 8, 16 * TILE + 8, 40, sky.lampAlpha * 0.90);
            drawWarmLightHalo(ctx, 36 * TILE, 23 * TILE + 8, 36, sky.lampAlpha * 0.85);
            drawWarmLightHalo(ctx, 41 * TILE, 23 * TILE + 8, 36, sky.lampAlpha * 0.85);
            drawWarmLightHalo(ctx, 21 * TILE + 8, 17 * TILE + 8, 34, sky.lampAlpha * 0.55, 'rgba(125, 211, 252, 0.30)');
          }
        }
      } else if (sceneId === 'sandbox') {
        // Centered North Cliff Crystal Mine lantern + perimeter lanterns + player-built warm lights!
        drawWarmLightHalo(ctx, 31.5 * TILE, 5.2 * TILE, 34, 0.18 + sky.lampAlpha * 0.58, 'rgba(125, 211, 252, 0.42)');
        if (sky.lightOn) {
          drawWarmLightHalo(ctx, 105, 204, 34, sky.lampAlpha * 0.9);   // West gate lantern
          drawWarmLightHalo(ctx, 943, 282, 34, sky.lampAlpha * 0.9);   // East trail lantern
          drawWarmLightHalo(ctx, 239, 566, 32, sky.lampAlpha * 0.85);  // South-west bench lantern
          drawWarmLightHalo(ctx, 753, 566, 32, sky.lampAlpha * 0.85);  // South-east bench lantern
          for (const s of st?.sandbox?.structures || []) {
            const rad = s.blueprint === 'prop_lantern' ? 30 : (s.w >= 3 ? 40 : 28);
            if (s.w >= 2 || s.blueprint === 'prop_lantern') {
              drawWarmLightHalo(ctx, (s.tx + s.w / 2) * TILE, (s.ty + s.h / 2) * TILE, rad, sky.lampAlpha * 0.85);
            }
          }
        }
      } else if (sceneId === 'west_peninsula') {
        // Sweeping Golden Coastal Lighthouse Beam Cone aligned to layered Option A lighthouse lantern center (139, 41.5)
        const lhx = hasHdBackdrop ? 139 : (8 * TILE + 8);
        const lhy = hasHdBackdrop ? 41.5 : (4 * TILE + 12);
        if (sky.lightOn || sky.bucket === 'dusk' || sky.bucket === 'night') {
          const sweepAngle = Math.sin(animTick * 0.03) * 0.95 + 0.55;
          const beamLen = 200;
          const spread = 0.22;
          ctx.save();
          ctx.globalCompositeOperation = 'lighter';
          const grad = ctx.createRadialGradient(lhx, lhy, 6, lhx, lhy, beamLen);
          grad.addColorStop(0, 'rgba(254, 240, 138, 0.42)');
          grad.addColorStop(0.55, 'rgba(253, 224, 71, 0.16)');
          grad.addColorStop(1, 'rgba(253, 224, 71, 0)');
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.moveTo(lhx, lhy);
          ctx.lineTo(lhx + Math.cos(sweepAngle - spread) * beamLen, lhy + Math.sin(sweepAngle - spread) * beamLen);
          ctx.lineTo(lhx + Math.cos(sweepAngle + spread) * beamLen, lhy + Math.sin(sweepAngle + spread) * beamLen);
          ctx.closePath();
          ctx.fill();
          ctx.restore();
          drawWarmLightHalo(ctx, lhx, lhy, 34, 0.35 + sky.lampAlpha * 0.4);
          if (hasHdBackdrop) {
            // Measured lamp posts & lanterns on layered west_peninsula: stairs lantern, stargazing deck torches, camping lantern, south lantern, pier & east bridge posts
            for (const [lx, ly, rad] of [
              [197, 152, 26],
              [304, 119, 26],
              [442, 126, 26],
              [352, 193, 20],
              [367, 253, 26],
              [202, 276, 26],
              [483, 166, 26],
              [483, 198, 26],
              [565, 166, 26],
              [565, 198, 26],
            ]) {
              drawWarmLightHalo(ctx, lx, ly, rad, sky.lampAlpha * 0.9);
            }
          } else {
            drawWarmLightHalo(ctx, 16 * TILE, 6 * TILE, 32, sky.lampAlpha * 0.9);
            drawWarmLightHalo(ctx, 21 * TILE, 6 * TILE, 32, sky.lampAlpha * 0.9);
          }
        }
      } else if (sceneId === 'teashop') {
        const lampA = Math.max(0.18, sky.lampAlpha * 0.92);
        // Exact measured 4 pendant lamps + right brass console lamp + south door hanging lantern
        for (const [lx, ly, rad] of [
          [34, 35, 34],
          [129, 35, 34],
          [261, 34, 34],
          [348, 36, 34],
          [361, 123, 36],
          [217, 212, 28],
        ]) {
          drawWarmLightHalo(ctx, lx, ly, rad, lampA);
        }
      } else if (sceneId === 'library') {
        const lampA = Math.max(0.20, sky.lampAlpha * 0.95);
        // Exact measured emerald banker's lamp, right floor lamp, 2 north wall sconces & south door hanging lantern
        drawWarmLightHalo(ctx, 55, 128, 36, lampA, 'rgba(134, 239, 172, 0.34)');
        drawWarmLightHalo(ctx, 353, 106, 42, lampA);
        drawWarmLightHalo(ctx, 92, 43, 28, lampA * 0.85);
        drawWarmLightHalo(ctx, 349, 38, 28, lampA * 0.85);
        drawWarmLightHalo(ctx, 217, 222, 26, lampA * 0.9);
      }
    }

    function drawRooftopOccupantBadges(ctx, st, npc, neighbors, animTick) {
      // Maps enterable Pure Town buildings to rooftop pill anchors + warm window glow coordinates
      const buildings = [
        { id: 'home', rx: 10.5 * TILE, ry: 1.0 * TILE, wx: 12.5 * TILE, wy: 5.5 * TILE, tag: '🏠 小屋' },
        { id: 'teashop', rx: 30.5 * TILE, ry: 2.8 * TILE, wx: 30.5 * TILE, wy: 8.5 * TILE, tag: '🧋 在店' },
        { id: 'library', rx: 24.0 * TILE, ry: 2.8 * TILE, wx: 24.0 * TILE, wy: 8.5 * TILE, tag: '📖 在读' },
      ];
      const occupantsByBldg = { home: [], teashop: [], library: [] };
      const compScene = String(st?.scene || 'home');
      const compLoc = String(st?.location || '');
      if (compScene === 'home') {
        occupantsByBldg.home.push({ sheet: assets.whaleCustom, name: npc?.label || '鲸鱼娘', label: '🛋️ 小屋' });
      } else if (compScene === 'teashop' || compLoc === 'town:cafe') {
        occupantsByBldg.teashop.push({ sheet: assets.whaleCustom, name: npc?.label || '鲸鱼娘', label: '🧋 喝茶' });
      } else if (compScene === 'library' || compLoc === 'town:bookstore') {
        occupantsByBldg.library.push({ sheet: assets.whaleCustom, name: npc?.label || '鲸鱼娘', label: '📖 翻书' });
      }

      const roster = Array.isArray(st?.neighbors) ? st.neighbors : [];
      const spriteMap = { claude: assets.claudeCustom, qwen: assets.qwenCustom, grok: assets.grokCustom };
      for (const row of roster) {
        if (!row?.id) continue;
        const bId = row.interior_scene || (row.scene === 'home' ? 'home' : (row.location === 'town:cafe' ? 'teashop' : (row.location === 'town:bookstore' ? 'library' : '')));
        if (bId && occupantsByBldg[bId]) {
          occupantsByBldg[bId].push({
            sheet: spriteMap[row.id] || assets.whaleCustom,
            name: row.name || row.id,
            label: row.in_theater ? '🍵 茶话会' : (bId === 'home' ? '☕ 串门' : (bId === 'teashop' ? '🧋 摇奶茶' : '📖 看书')),
          });
        }
      }

      const bob = Math.sin(animTick * 0.12) * 1.1;
      for (const b of buildings) {
        const occ = occupantsByBldg[b.id];
        if (!occ || !occ.length) continue;
        // Warm glowing window light signifying the shop/home is occupied & cozy inside!
        drawWarmLightHalo(ctx, b.wx, b.wy, 28, 0.28, 'rgba(255, 206, 110, 0.42)');

        const shown = occ.slice(0, 3);
        const tagText = shown.some((o) => o.label.includes('茶话会')) ? '🍵 茶话会' : shown[0].label;
        ctx.save();
        ctx.font = 'bold 6.5px "Segoe UI", "Microsoft YaHei", sans-serif';
        const tw = Math.ceil(ctx.measureText(tagText).width);
        const avatarsW = shown.length * 10 + (shown.length > 1 ? (shown.length - 1) * 1.5 : 0);
        const boxW = Math.round(avatarsW + tw + 11);
        const boxH = 14;
        const bx = Math.round(b.rx - boxW / 2);
        const by = Math.round(b.ry + bob);

        ctx.fillStyle = 'rgba(15, 23, 42, 0.84)';
        ctx.fillRect(bx, by, boxW, boxH);
        ctx.strokeStyle = 'rgba(253, 224, 71, 0.65)';
        ctx.lineWidth = 0.8;
        ctx.strokeRect(bx + 0.4, by + 0.4, boxW - 0.8, boxH - 0.8);
        // Tiny downward pointer triangle
        ctx.fillStyle = 'rgba(15, 23, 42, 0.84)';
        ctx.fillRect(Math.round(b.rx - 2), by + boxH, 4, 2);

        let curX = bx + 3;
        for (const o of shown) {
          if (o.sheet?.complete && o.sheet.naturalWidth > 0) {
            ctx.drawImage(o.sheet, 5, 2, 22, 20, curX, by + 2, 10, 10);
          } else {
            ctx.fillStyle = '#38bdf8';
            ctx.fillRect(curX + 1, by + 3, 8, 8);
          }
          curX += 11.5;
        }
        ctx.fillStyle = '#fef3c7';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(tagText, curX + 1, by + boxH / 2 + 0.3);
        ctx.restore();
      }
    }

    function renderWorld(canvas, params) {
      if (!canvas) return null;
      ensureCoreSprites();
      const sceneId = SCENES[params.sceneId] ? params.sceneId : 'home';
      const def = SCENES[sceneId];
      const worldW = def.cols * TILE;
      const worldH = def.rows * TILE;
      const st = params.state || {};
      const sky = skyState(st?.weather);
      const animTick = Number(params.animTick || 0);

      const cam = computeCamera(sceneId, params.cssW, params.cssH, params.focusX, params.focusY, params.smoothCam, params.zoomOverride);
      const HD_SCALE = 2;
      const targetW = cam.viewW * HD_SCALE;
      const targetH = cam.viewH * HD_SCALE;
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      const ctx = canvas.getContext('2d');
      if (!ctx) return cam;
      if (typeof ctx.setTransform === 'function') ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.imageSmoothingEnabled = false;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      ctx.clearRect(0, 0, targetW, targetH);

      ctx.save();
      ctx.scale(HD_SCALE, HD_SCALE);
      ctx.translate(-cam.camX, -cam.camY);

      const useLayeredCozy = customImages.themeId === 'limezu_cozy' && Boolean(SCENE_LAYER_CONFIGS[sceneId]);
      const layeredScene = useLayeredCozy ? getLayeredSceneData(sceneId) : null;
      const hdImg = customImages.themeId === 'limezu_cozy' && !useLayeredCozy ? getHdSceneImage(sceneId) : null;
      const hasHdBackdrop = Boolean(layeredScene || hdImg || useLayeredCozy);
      if (layeredScene) {
        drawLayeredGround(ctx, layeredScene, worldW, worldH, sky, st, animTick, sceneId);
      } else if (useLayeredCozy) {
        px(ctx, 0, 0, worldW, worldH, '#231913');
      } else if (hdImg) {
        ctx.save();
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(hdImg, 0, 0, worldW, worldH);
        ctx.restore();
      } else {
        const bg = getOrBakeGround(sceneId, sky, st);
        if (bg) ctx.drawImage(bg, 0, 0);
      }

      // Dynamic Auto-Tile Sandbox Ground Layer (roads, boardwalks, flowers, ponds!)
      if (sceneId === 'sandbox' && st?.sandbox) {
        drawSandboxAutoTiles(ctx, st.sandbox);
      }
      // V6 Cozy Pixel Live Water (Waterfall, Creek, South Bay, West Peninsula Ring, Sandbox Lake & Lotus Pond)
      if (layeredScene) {
        drawLiveWaterEffects(ctx, sceneId, layeredScene, sky, st, animTick);
      }
      // Route A: 3-tier organic rain puddles + localized night lamp reflections (drawn strictly under Y-sort props & characters!)
      drawOutdoorRainPuddles(ctx, sceneId, sky, st, animTick);

      // Y-sorted renderables: layered HD props (buildings/trees/fountain) + fallback trees + sandbox fences/structures + live Plot Archetypes + Player + NPC + Neighbors!
      const renderables = [];
      if (layeredScene) {
        pushSceneLayerProps(ctx, layeredScene, renderables, sceneId, sky, st, animTick);
      } else if (!hdImg && assets.serene?.complete) {
        const treeList = sceneId === 'town'
          ? TOWN_DECOR_TREES
          : (sceneId === 'sandbox' ? SANDBOX_DECOR_TREES : (sceneId === 'west_peninsula' ? PENINSULA_DECOR_TREES : []));
        for (const [tx, ty, kind] of treeList) {
          renderables.push({
            footY: ty * TILE + 30,
            draw: () => drawTownTree(ctx, assets.serene, tx, ty, kind),
          });
        }
      }

      if (sceneId === 'sandbox' && st?.sandbox) {
        const sbSnow = (st?.weather?.is_snow || String(st?.weather?.condition || '').toLowerCase() === 'snow')
          ? resolveWeatherIntensity(st.weather)
          : '';
        pushSandboxFencesRenderables(ctx, st.sandbox, renderables);
        for (const s of st.sandbox.structures || []) {
          pushSandboxStructureRenderable(ctx, s, animTick, renderables, sbSnow);
        }
      }

      const customObjs = Array.isArray(params.customObjects) ? params.customObjects : [];
      const dynLayout = sceneId !== 'home' ? resolveDynamicPlotLayout(customObjs, sceneId, st?.sandbox) : { byModId: {} };
      let modIdx = 0;
      for (const mod of customObjs) {
        if (!mod?.is_custom || mod.scene !== sceneId) continue;
        const slot = dynLayout.byModId[mod.object_id] || PLOT_METADATA[mod.location] || null;
        if (sceneId !== 'home' && drawLivePlotMod(ctx, mod, slot, st, animTick, renderables)) {
          modIdx += 1;
          continue;
        }
        const spot = slot?.standTile || def.locationSpots?.[mod.location] || def.defaultNpcTile;
        const mx = spot[0] * TILE + 8 + ((modIdx % 3) - 1) * 14;
        const my = spot[1] * TILE + 8;
        renderables.push({
          footY: my,
          draw: () => drawPixelModProp(ctx, mx, my, mod.sprite_tag || 'desk_toy', PALETTE_PRESET_HEX[mod.palette_preset]),
        });
        modIdx += 1;
      }

      const visitorVisible = Boolean(params.player && params.player.visible !== false);
      const visitorLanternOn = Boolean(visitorVisible && (sky.lightOn || sky.bucket === 'dusk' || sky.bucket === 'night' || st?.weather?.is_rain));
      let visitorFadeAlpha = 1;
      if (params.visitorFx && params.visitorFx.startedAt) {
        const dur = Math.max(200, Number(params.visitorFx.durationMs) || 600);
        const prog = Math.max(0, Math.min(1, (Date.now() - params.visitorFx.startedAt) / dur));
        if (params.visitorFx.phase === 'spawn') visitorFadeAlpha = Math.min(1, prog * 1.15);
        else if (params.visitorFx.phase === 'despawn') visitorFadeAlpha = Math.max(0, 1 - prog);
      }

      if (visitorVisible && Array.isArray(params.player.trail) && params.player.trail.length) {
        drawLanternTrail(ctx, params.player.trail);
      }

      const nowMs = Date.now();
      const playerSurface = visitorVisible ? getSurfaceAtPx(sceneId, params.player.x, params.player.y) : 'land';
      const npcSurface = (params.npc && params.npc.visible !== false) ? getSurfaceAtPx(sceneId, params.npc.x, params.npc.y) : 'land';
      const neighborActors = Array.isArray(params.neighbors) ? params.neighbors : [];
      if (visitorVisible) recordActorSurfaceMark(sceneId, 'player', params.player, playerSurface, nowMs, st);
      if (params.npc && params.npc.visible !== false) recordActorSurfaceMark(sceneId, 'npc', params.npc, npcSurface, nowMs, st);
      for (const nb of neighborActors) {
        if (!nb || nb.visible === false) continue;
        const nbSurf = getSurfaceAtPx(sceneId, nb.x, nb.y);
        recordActorSurfaceMark(sceneId, `nb:${nb.id || nb.name || 'n'}`, nb, nbSurf, nowMs, st);
      }
      drawSurfaceMarks(ctx, sceneId, nowMs);

      if (visitorVisible) {
        renderables.push({
          footY: params.player.y,
          draw: () => drawLimeZuCharacter(ctx, params.player, false, animTick, {
            lanternOn: visitorLanternOn,
            fadeAlpha: visitorFadeAlpha,
            surface: playerSurface,
            skipNametag: true,
          }),
        });
      }
      if (params.npc && params.npc.visible !== false) {
        renderables.push({
          footY: params.npc.y,
          draw: () => drawLimeZuCharacter(ctx, params.npc, true, animTick, { surface: npcSurface, skipNametag: true }),
        });
      }
      for (const nb of neighborActors) {
        if (!nb || nb.visible === false) continue;
        const nbSurf = getSurfaceAtPx(sceneId, nb.x, nb.y);
        renderables.push({
          footY: nb.y,
          draw: () => drawLimeZuCharacter(ctx, nb, true, animTick, { tagBg: nb.tagBg, surface: nbSurf, skipNametag: true }),
        });
      }

      renderables.sort((a, b) => a.footY - b.footY);
      for (const item of renderables) item.draw();

      // Independent post-Y-sort nametag UI pass so furniture never slices character names!
      if (visitorVisible && visitorFadeAlpha > 0.25) {
        const py = playerSurface === 'deep_water' ? Math.round(params.player.y - 3) : Math.round(params.player.y);
        drawNametag(ctx, Math.round(params.player.x), py, params.player.label || '萤光旅人', 'rgba(14, 72, 92, 0.78)');
      }
      if (params.npc && params.npc.visible !== false) {
        const ny = npcSurface === 'deep_water' ? Math.round(params.npc.y - 3) : Math.round(params.npc.y);
        drawNametag(ctx, Math.round(params.npc.x), ny, params.npc.label || 'TA', 'rgba(30, 92, 114, 0.84)');
      }
      for (const nb of neighborActors) {
        if (!nb || nb.visible === false) continue;
        const nbSurf = getSurfaceAtPx(sceneId, nb.x, nb.y);
        const by = nbSurf === 'deep_water' ? Math.round(nb.y - 3) : Math.round(nb.y);
        drawNametag(ctx, Math.round(nb.x), by, nb.label || nb.name || nb.id, nb.tagBg || 'rgba(30, 92, 114, 0.84)');
      }

      if (params.visitorFx) {
        drawLanternVisitorFx(ctx, params.visitorFx, animTick);
      }

      // Dynamic weather particles, fireplace flames, sunbeams, 4-period lighting & warm lamp glows!
      renderDynamicWeatherAndFurniture(ctx, sceneId, sky, st, animTick, worldW, worldH, hasHdBackdrop);

      // Pure Town Rooftop Occupant Badges & Glowing Warm Windows (see at a glance who's inside each shop/home!)
      if (sceneId === 'town') {
        drawRooftopOccupantBadges(ctx, st, params.npc, neighborActors, animTick);
      }

      // Warm golden hand-lantern light pool around the Lantern Visitor at dusk/night/rain!
      if (visitorLanternOn && visitorFadeAlpha > 0.15) {
        const lOffX = params.player.facing === 'left' ? -10 : 8;
        drawWarmLightHalo(
          ctx,
          params.player.x + lOffX,
          params.player.y - 10,
          36,
          0.34 * visitorFadeAlpha,
          'rgba(255, 214, 118, 0.44)',
        );
      }

      // Sandbox Build Mode Overlay: subtle buildable border + live Green/Red Placement Ghost!
      if (sceneId === 'sandbox' && params.buildMode) {
        ctx.save();
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.24)';
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 4]);
        ctx.strokeRect(
          SANDBOX_BOUNDS.x0 * TILE + 0.5,
          SANDBOX_BOUNDS.y0 * TILE + 0.5,
          (SANDBOX_BOUNDS.x1 - SANDBOX_BOUNDS.x0 + 1) * TILE - 1,
          (SANDBOX_BOUNDS.y1 - SANDBOX_BOUNDS.y0 + 1) * TILE - 1,
        );
        const ghost = params.buildGhost;
        if (ghost && Number.isFinite(ghost.tx) && Number.isFinite(ghost.ty)) {
          const gw = Math.max(1, Number(ghost.w || 1));
          const gh = Math.max(1, Number(ghost.h || 1));
          ctx.setLineDash([]);
          ctx.fillStyle = ghost.valid ? 'rgba(52, 211, 153, 0.30)' : 'rgba(248, 113, 113, 0.36)';
          ctx.fillRect(ghost.tx * TILE, ghost.ty * TILE, gw * TILE, gh * TILE);
          if (ghost.blueprint) {
            drawSandboxBlueprintSprite(
              ctx,
              ghost.blueprint,
              ghost.tx * TILE,
              ghost.ty * TILE,
              gw * TILE,
              gh * TILE,
              Boolean(ghost.flipX),
              Number(ghost.rot || 0),
              animTick,
              true,
            );
          }
          ctx.strokeStyle = ghost.valid ? '#34d399' : '#f87171';
          ctx.lineWidth = 1.5;
          ctx.strokeRect(ghost.tx * TILE + 0.5, ghost.ty * TILE + 0.5, gw * TILE - 1, gh * TILE - 1);
        }
        ctx.restore();
      } else if (params.hoverNpc && params.npc && params.npc.visible !== false) {
        ctx.save();
        ctx.strokeStyle = '#5bb5cf';
        ctx.lineWidth = 1.5;
        ctx.strokeRect(Math.round(params.npc.x - 10), Math.round(params.npc.y - 28), 20, 32);
        ctx.restore();
      } else if (params.hoverNeighbor && params.hoverNeighbor.visible !== false) {
        ctx.save();
        ctx.strokeStyle = params.hoverNeighbor.accent || '#fbbf24';
        ctx.lineWidth = 1.5;
        ctx.strokeRect(Math.round(params.hoverNeighbor.x - 10), Math.round(params.hoverNeighbor.y - 28), 20, 32);
        ctx.restore();
      } else if (params.hoverObj) {
        const o = params.hoverObj;
        ctx.save();
        ctx.strokeStyle = o.portalTo ? '#fbbf24' : (o.plotId || o.structureId ? '#34d399' : '#5bb5cf');
        ctx.lineWidth = 1.5;
        ctx.setLineDash([4, 2]);
        ctx.strokeRect(o.tx * TILE + 1, o.ty * TILE + 1, o.w * TILE - 2, o.h * TILE - 2);
        ctx.restore();
      }

      // Phase 3: Celebration FX (pixel fireworks + hot tea glint, or late-night emerald lamp glow)
      drawCelebrationFx(ctx, Date.now(), sceneId);

      // Auto-expiring speech bubbles (NPC + Active Theater Neighbors + Lantern Visitor)
      if (params.showBubble && params.npc?.visible !== false && params.npc?.bubbleText) {
        drawSpeechBubble(ctx, params.npc.x, params.npc.y, params.npc.bubbleText, worldW);
      }
      if (params.showBubble) {
        for (const nb of neighborActors) {
          if (nb && nb.visible !== false && nb.bubbleText) {
            drawSpeechBubble(ctx, nb.x, nb.y, nb.bubbleText, worldW);
          }
        }
      }
      if (params.showBubble && visitorVisible && params.player?.bubbleText) {
        drawSpeechBubble(ctx, params.player.x, params.player.y, params.player.bubbleText, worldW);
      }

      ctx.restore();

      // Cinematic 650ms Doorway Entrance / Scene Transition Curtain (in HD_SCALE world space)
      if (transition) {
        ctx.save();
        ctx.scale(HD_SCALE, HD_SCALE);
        const elapsed = Date.now() - transition.startedAt;
        const t = Math.min(1, elapsed / transition.durationMs);
        if (t >= 0.45 && !transition.swapped) {
          transition.swapped = true;
          transition.onSwap?.();
        }
        const cover = t < 0.45 ? (t / 0.45) : (1 - (t - 0.45) / 0.55);
        const alpha = Math.min(0.95, Math.max(0, cover * 1.15));
        const halfW = Math.ceil((cam.viewW / 2) * Math.min(1, cover * 1.15));
        ctx.fillStyle = `rgba(20, 18, 18, ${alpha.toFixed(3)})`;
        ctx.fillRect(0, 0, halfW, cam.viewH);
        ctx.fillRect(cam.viewW - halfW, 0, halfW, cam.viewH);
        if (alpha > 0.35) {
          ctx.fillStyle = `rgba(255, 248, 232, ${Math.min(1, alpha).toFixed(2)})`;
          ctx.font = 'bold 11px "Segoe UI", "Microsoft YaHei", sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(transition.bannerTitle, cam.viewW / 2, cam.viewH / 2 - 7);
          if (transition.bannerSub) {
            ctx.fillStyle = `rgba(186, 230, 253, ${Math.min(0.92, alpha).toFixed(2)})`;
            ctx.font = '9px "Segoe UI", "Microsoft YaHei", sans-serif';
            ctx.fillText(transition.bannerSub, cam.viewW / 2, cam.viewH / 2 + 9);
          }
        }
        ctx.restore();
        if (t >= 1) transition = null;
      }

      return cam;
    }

    function renderMinimap(mapCanvas, params) {
      if (!mapCanvas) return;
      const sceneId = SCENES[params?.sceneId] && params.sceneId !== 'home' ? params.sceneId : 'town';
      const def = SCENES[sceneId];
      const scale = sceneId === 'west_peninsula' ? 4 : (sceneId === 'sandbox' ? 2 : 3);
      const W = def.cols * scale;
      const H = def.rows * scale;
      if (mapCanvas.width !== W || mapCanvas.height !== H) {
        mapCanvas.width = W;
        mapCanvas.height = H;
      }
      const mctx = mapCanvas.getContext('2d');
      if (!mctx) return;
      mctx.imageSmoothingEnabled = false;

      const sb = params?.state?.sandbox || {};
      const customObjs = Array.isArray(params?.customObjects) ? params.customObjects : [];

      // Terrain straight from the scene data, so the minimap can never drift
      // away from the collision grid again.
      const water = new Set();
      for (const [wy, wx0, wx1] of def.waterSpans || []) {
        for (let x = Math.max(0, wx0); x <= Math.min(def.cols - 1, wx1); x += 1) water.add(`${x},${wy}`);
      }
      const deck = new Set();
      for (const [dx, dy, dw, dh] of def.deckRects || []) {
        for (let y = dy; y < dy + dh; y += 1) {
          for (let x = dx; x < dx + dw; x += 1) deck.add(`${x},${y}`);
        }
      }
      const land = new Set();
      for (const [ly, lx0, lx1] of def.landSpans || []) {
        for (let x = Math.max(0, lx0); x <= Math.min(def.cols - 1, lx1); x += 1) land.add(`${x},${ly}`);
      }
      const deep = SURFACE_MAPS[sceneId]?.deep || new Set();
      const shallow = SURFACE_MAPS[sceneId]?.shallow || new Set();
      const sand = SURFACE_MAPS[sceneId]?.sand || new Set();
      const walkGrid = getWalkGrid(sceneId, params?.state, customObjs);

      for (let ty = 0; ty < def.rows; ty += 1) {
        for (let tx = 0; tx < def.cols; tx += 1) {
          const key = `${tx},${ty}`;
          let col = '#6fb25d';
          if (deck.has(key)) col = '#9c6638';
          else if (deep.has(key) && walkGrid[ty]?.[tx] === 1) col = '#2fa4d6';
          else if (shallow.has(key) && walkGrid[ty]?.[tx] === 1) col = '#7ddff5';
          else if (sand.has(key) && walkGrid[ty]?.[tx] === 1) col = '#e7c888';
          else if (water.has(key)) col = '#4ea6e0';
          else if (!walkGrid[ty] || walkGrid[ty][tx] !== 1) col = def.landSpans && !land.has(key) ? '#4ea6e0' : '#6f665d';
          if (sceneId === 'sandbox') {
            const t = sb?.tiles?.[key];
            if (t === 'dirt') col = '#cfa468';
            else if (t === 'cobble') col = '#cbd5e1';
            else if (t === 'wood') col = '#b87c44';
            else if (t === 'flower') col = '#f472b6';
            else if (t === 'pond') col = '#38bdf8';
          }
          mctx.fillStyle = col;
          mctx.fillRect(tx * scale, ty * scale, scale, scale);
        }
      }

      for (const o of def.objects || []) {
        mctx.fillStyle = o.portalTo ? '#f59e0b' : (o.plotId ? '#34d399' : '#dc2626');
        mctx.fillRect(o.tx * scale, o.ty * scale, o.w * scale, o.h * scale);
      }

      if (sceneId === 'sandbox') {
        for (const s of sb?.structures || []) {
          mctx.fillStyle = '#f59e0b';
          mctx.fillRect(s.tx * scale, s.ty * scale, s.w * scale, s.h * scale);
        }
        const sbLayout = resolveDynamicPlotLayout(customObjs, 'sandbox', sb);
        for (const dyn of sbLayout.dynamicObjects) {
          mctx.fillStyle = 'rgba(52, 211, 153, 0.72)';
          mctx.fillRect(dyn.tx * scale, dyn.ty * scale, dyn.w * scale, dyn.h * scale);
        }
      } else if (sceneId === 'west_peninsula') {
        mctx.fillStyle = '#ef4444';
        mctx.fillRect(6 * scale, 4 * scale, 5 * scale, 6 * scale);
        mctx.fillStyle = '#b45309';
        mctx.fillRect(15 * scale, 5 * scale, 7 * scale, 5 * scale);
        mctx.fillStyle = '#fb7185';
        mctx.fillRect(16 * scale, 14 * scale, 5 * scale, 4 * scale);
      }

      // Live Camera Viewport Box
      const cam = params?.camera;
      if (cam && cam.worldW && cam.worldH) {
        mctx.strokeStyle = 'rgba(255, 255, 255, 0.78)';
        mctx.lineWidth = 1;
        mctx.strokeRect(
          Math.round((cam.camX / TILE) * scale) + 0.5,
          Math.round((cam.camY / TILE) * scale) + 0.5,
          Math.round((cam.viewW / TILE) * scale),
          Math.round((cam.viewH / TILE) * scale),
        );
      }

      // Neighbor Dots (Claude amber, Qwen blue, Grok crimson)
      if (Array.isArray(params?.neighbors)) {
        for (const nb of params.neighbors) {
          if (!nb || nb.visible === false) continue;
          const bx = Math.round((nb.x / TILE) * scale);
          const by = Math.round((nb.y / TILE) * scale);
          mctx.fillStyle = '#0f172a';
          mctx.fillRect(bx - 2, by - 2, 5, 5);
          mctx.fillStyle = nb.accent || '#f59e0b';
          mctx.fillRect(bx - 1, by - 1, 3, 3);
        }
      }
      // NPC & Player Dots
      if (params?.npc && params.npc.visible !== false) {
        const nx = Math.round((params.npc.x / TILE) * scale);
        const ny = Math.round((params.npc.y / TILE) * scale);
        mctx.fillStyle = '#0f172a';
        mctx.fillRect(nx - 3, ny - 3, 6, 6);
        mctx.fillStyle = '#38bdf8';
        mctx.fillRect(nx - 2, ny - 2, 4, 4);
      }
      if (params?.player && params.player.visible !== false) {
        const px0 = Math.round((params.player.x / TILE) * scale);
        const py0 = Math.round((params.player.y / TILE) * scale);
        mctx.fillStyle = '#0f172a';
        mctx.fillRect(px0 - 3, py0 - 3, 6, 6);
        mctx.fillStyle = '#fde047';
        mctx.fillRect(px0 - 2, py0 - 2, 4, 4);
      }
    }

    function resolveSmartTrackerTarget(fallbackScene, npc, state, customObjects) {
      const theater = state?.active_theater;
      if (theater && theater.active && theater.location) {
        const thScene = SCENES[theater.scene] ? theater.scene : (SCENES[fallbackScene] ? fallbackScene : 'town');
        const spot = tileCenterPx(resolveSpotForLocation(thScene, theater.location, customObjects, state));
        return {
          sceneId: thScene,
          x: spot.x,
          y: spot.y,
          mode: 'theater',
          badge: '🍵 茶话会直播',
        };
      }
      const npcScene = SCENES[state?.scene] ? state.scene : (SCENES[fallbackScene] ? fallbackScene : 'home');
      const liveCoords = npc && Number.isFinite(npc.x) && Number.isFinite(npc.y) && npc.scene === npcScene;
      const pos = liveCoords
        ? { x: npc.x, y: npc.y }
        : tileCenterPx(resolveSpotForLocation(npcScene, state?.location, customObjects, state));
      let badge = '';
      if (npc?.onPhone) badge = '📱 回消息中';
      else if (state?.work?.active) badge = '⚡ 工坊协作';
      else if (state?.focus_session?.active) badge = '🌱 专注种花';
      return {
        sceneId: npcScene,
        x: pos.x,
        y: pos.y,
        mode: 'companion',
        badge,
      };
    }

    function renderMiniTerrarium(miniCanvas, params) {
      if (!miniCanvas) return;
      ensureCoreSprites();
      const st = params.state || {};
      const customObjs = Array.isArray(params.customObjects) ? params.customObjects : [];
      const tracker = resolveSmartTrackerTarget(params.sceneId, params.npc, st, customObjs);
      const sceneId = tracker.sceneId;
      const def = SCENES[sceneId];
      const worldW = def.cols * TILE;
      const worldH = def.rows * TILE;
      const sky = skyState(st?.weather);
      const animTick = Number(params.animTick || 0);
      const focusX = Number.isFinite(params.focusX) ? params.focusX : tracker.x;
      const focusY = Number.isFinite(params.focusY) ? params.focusY : tracker.y;

      const mctx = miniCanvas.getContext('2d', { alpha: false }) || miniCanvas.getContext('2d');
      if (!mctx) return;
      // 1x native pixel buffer (260x130) cuts GPU canvas surface VRAM by 75% while keeping pixel art crisp.
      const MINI_HD = 1;
      if (miniCanvas.width !== MINI_W * MINI_HD || miniCanvas.height !== MINI_H * MINI_HD) {
        miniCanvas.width = MINI_W * MINI_HD;
        miniCanvas.height = MINI_H * MINI_HD;
      }
      if (typeof mctx.setTransform === 'function') mctx.setTransform(1, 0, 0, 1, 0, 0);
      mctx.imageSmoothingEnabled = false;
      mctx.fillStyle = '#241a13';
      mctx.fillRect(0, 0, MINI_W * MINI_HD, MINI_H * MINI_HD);

      const rawCamX = params.smoothCam && Number.isFinite(params.smoothCam.x) ? params.smoothCam.x : (focusX - MINI_W / 2);
      const rawCamY = params.smoothCam && Number.isFinite(params.smoothCam.y) ? params.smoothCam.y : (focusY - MINI_H * 0.58);
      const camX = Math.max(0, Math.min(worldW - MINI_W, Math.round(rawCamX)));
      const camY = Math.max(0, Math.min(worldH - MINI_H, Math.round(rawCamY)));

      mctx.save();
      mctx.scale(MINI_HD, MINI_HD);
      mctx.save();
      mctx.translate(-camX, -camY);
      const useMiniLayered = customImages.themeId === 'limezu_cozy' && Boolean(SCENE_LAYER_CONFIGS[sceneId]);
      const miniLayered = useMiniLayered ? getLayeredSceneData(sceneId) : null;
      const miniHdImg = customImages.themeId === 'limezu_cozy' && !useMiniLayered ? getHdSceneImage(sceneId) : null;
      const miniHasHd = Boolean(miniLayered || miniHdImg || useMiniLayered);
      if (miniLayered) {
        drawLayeredGround(mctx, miniLayered, worldW, worldH, sky, st, animTick, sceneId);
      } else if (useMiniLayered) {
        px(mctx, camX, camY, MINI_W, MINI_H, '#241a13');
      } else if (miniHdImg) {
        mctx.save();
        mctx.imageSmoothingEnabled = true;
        mctx.imageSmoothingQuality = 'high';
        mctx.drawImage(miniHdImg, 0, 0, worldW, worldH);
        mctx.restore();
      } else {
        const bg = getOrBakeGround(sceneId, sky, st);
        if (bg) mctx.drawImage(bg, 0, 0);
      }
      if (sceneId === 'sandbox' && st?.sandbox) {
        drawSandboxAutoTiles(mctx, st.sandbox);
      }
      if (miniLayered) {
        drawLiveWaterEffects(mctx, sceneId, miniLayered, sky, st, animTick);
      }
      drawOutdoorRainPuddles(mctx, sceneId, sky, st, animTick);

      const miniRenderables = [];
      if (miniLayered) {
        pushSceneLayerProps(mctx, miniLayered, miniRenderables, sceneId, sky, st, animTick);
      } else if (!miniHdImg && assets.serene?.complete) {
        const treeList = sceneId === 'town'
          ? TOWN_DECOR_TREES
          : (sceneId === 'sandbox' ? SANDBOX_DECOR_TREES : (sceneId === 'west_peninsula' ? PENINSULA_DECOR_TREES : []));
        for (const [tx, ty, kind] of treeList) {
          miniRenderables.push({
            footY: ty * TILE + 30,
            draw: () => drawTownTree(mctx, assets.serene, tx, ty, kind),
          });
        }
      }
      if (sceneId === 'sandbox' && st?.sandbox) {
        const miniSbSnow = (st?.weather?.is_snow || String(st?.weather?.condition || '').toLowerCase() === 'snow')
          ? resolveWeatherIntensity(st.weather)
          : '';
        pushSandboxFencesRenderables(mctx, st.sandbox, miniRenderables);
        for (const s of st.sandbox.structures || []) {
          pushSandboxStructureRenderable(mctx, s, animTick, miniRenderables, miniSbSnow);
        }
      }
      if (sceneId !== 'home' && customObjs.length) {
        const dynLayout = resolveDynamicPlotLayout(customObjs, sceneId, st?.sandbox);
        for (const mod of customObjs) {
          if (!mod?.is_custom || mod.scene !== sceneId) continue;
          const slot = dynLayout.byModId[mod.object_id] || PLOT_METADATA[mod.location] || null;
          drawLivePlotMod(mctx, mod, slot, st, animTick, miniRenderables);
        }
      }
      const miniNowMs = Date.now();
      const npcActor = params.npc ? { ...params.npc, x: tracker.mode === 'companion' ? focusX : (params.npc.x ?? focusX), y: tracker.mode === 'companion' ? focusY : (params.npc.y ?? focusY) } : null;
      const miniNeighbors = Array.isArray(params.neighbors)
        ? params.neighbors.filter((nb) => nb && nb.visible !== false && nb.scene === sceneId)
        : [];
      drawSurfaceMarks(mctx, sceneId, miniNowMs);
      if (npcActor && (tracker.mode === 'companion' || npcActor.scene === sceneId)) {
        const npcSurf = getSurfaceAtPx(sceneId, npcActor.x, npcActor.y);
        miniRenderables.push({
          footY: npcActor.y,
          draw: () => drawLimeZuCharacter(mctx, npcActor, true, animTick, { surface: npcSurf, skipNametag: true }),
        });
      }
      for (const nb of miniNeighbors) {
        const nbSurf = getSurfaceAtPx(sceneId, nb.x, nb.y);
        miniRenderables.push({
          footY: nb.y,
          draw: () => drawLimeZuCharacter(mctx, nb, true, animTick, { tagBg: nb.tagBg, surface: nbSurf, skipNametag: true }),
        });
      }
      miniRenderables.sort((a, b) => a.footY - b.footY);
      for (const item of miniRenderables) item.draw();

      if (npcActor && (tracker.mode === 'companion' || npcActor.scene === sceneId)) {
        const npcSurf = getSurfaceAtPx(sceneId, npcActor.x, npcActor.y);
        const ny = npcSurf === 'deep_water' ? Math.round(npcActor.y - 3) : Math.round(npcActor.y);
        drawNametag(mctx, Math.round(npcActor.x), ny, npcActor.label || 'TA', 'rgba(30, 92, 114, 0.84)');
      }
      for (const nb of miniNeighbors) {
        const nbSurf = getSurfaceAtPx(sceneId, nb.x, nb.y);
        const by = nbSurf === 'deep_water' ? Math.round(nb.y - 3) : Math.round(nb.y);
        drawNametag(mctx, Math.round(nb.x), by, nb.label || nb.name || nb.id, nb.tagBg || 'rgba(30, 92, 114, 0.84)');
      }

      renderDynamicWeatherAndFurniture(mctx, sceneId, sky, st, animTick, worldW, worldH, miniHasHd);

      // Compact clamped mini speech bubble inside the 260×130 tracking window (prioritizes active theater speaker!)
      const speakingNeighbor = miniNeighbors.find((nb) => nb.bubbleText);
      const speakerActor = (tracker.mode === 'theater' && speakingNeighbor)
        ? speakingNeighbor
        : (npcActor?.bubbleText ? npcActor : speakingNeighbor || null);
      const miniText = String(speakerActor?.bubbleText || '').trim();
      if (miniText && speakerActor) {
        const clipped = miniText.length > 16 ? `${miniText.slice(0, 15)}…` : miniText;
        mctx.save();
        mctx.font = 'bold 8px "Segoe UI", "Microsoft YaHei", sans-serif';
        const tw = Math.ceil(mctx.measureText(clipped).width);
        const boxW = Math.min(MINI_W - 12, Math.max(42, tw + 10));
        const boxH = 14;
        const bx = Math.max(camX + 6, Math.min(camX + MINI_W - boxW - 6, Math.round(speakerActor.x - boxW / 2)));
        const by = Math.max(camY + 6, Math.round(speakerActor.y - 42));
        px(mctx, bx - 1, by, boxW + 2, boxH, '#2c221d');
        px(mctx, bx, by - 1, boxW, boxH + 2, '#2c221d');
        px(mctx, bx, by, boxW, boxH, '#fffdf7');
        px(mctx, bx, by + boxH - 2, boxW, 2, '#eadbc2');
        mctx.fillStyle = '#2b211a';
        mctx.textAlign = 'center';
        mctx.textBaseline = 'middle';
        mctx.fillText(clipped, bx + boxW / 2, by + boxH / 2);
        mctx.restore();
      }
      drawCelebrationFx(mctx, Date.now(), tracker.sceneId);
      mctx.restore();

      // Subtle corner live tracking badge when in active state (phone / focus / agent / theater)
      if (tracker.badge) {
        mctx.save();
        mctx.font = 'bold 8px "Segoe UI", "Microsoft YaHei", sans-serif';
        const bw = Math.ceil(mctx.measureText(tracker.badge).width) + 10;
        px(mctx, 5, 5, bw, 13, 'rgba(15, 23, 42, 0.72)');
        mctx.fillStyle = '#fef08a';
        mctx.textAlign = 'left';
        mctx.textBaseline = 'middle';
        mctx.fillText(tracker.badge, 10, 11.5);
        mctx.restore();
      }
      mctx.restore();
    }

    // ── Phase 3：现实正向庆祝与深夜守候轻量像素粒子特效 ──────────────────
    let activeCelebrationFx = null;

    function triggerCelebrationFx(fx, worldX, worldY, sceneId = '') {
      const kind = fx === 'emerald_lamp' ? 'emerald_lamp' : 'fireworks_tea';
      const nowMs = Date.now();
      const palette = ['#fde047', '#fb7185', '#38bdf8', '#6ee7b7', '#fef3c7', '#c084fc'];
      const bursts = [];
      if (kind === 'fireworks_tea') {
        const offsets = [
          { dx: 0, dy: -26, delay: 0 },
          { dx: -16, dy: -32, delay: 650 },
          { dx: 15, dy: -30, delay: 1300 },
        ];
        offsets.forEach((b, bIdx) => {
          const sparks = [];
          for (let i = 0; i < 14; i += 1) {
            const ang = (Math.PI * 2 * i) / 14 + (bIdx * 0.23);
            const speed = 12 + ((i * 7 + bIdx * 5) % 13);
            sparks.push({
              ang,
              speed,
              color: palette[(i + bIdx * 2) % palette.length],
            });
          }
          bursts.push({ cx: Math.round(worldX + b.dx), cy: Math.round(worldY + b.dy), delay: b.delay, sparks });
        });
      }
      activeCelebrationFx = {
        kind,
        sceneId: String(sceneId || ''),
        x: Math.round(worldX || 0),
        y: Math.round(worldY || 0),
        startedAt: nowMs,
        durationMs: kind === 'emerald_lamp' ? 7500 : 4800,
        bursts,
      };
    }

    function drawCelebrationFx(targetCtx, nowMs, currentSceneId) {
      const fx = activeCelebrationFx;
      if (!fx) return;
      const elapsed = nowMs - fx.startedAt;
      if (elapsed < 0 || elapsed > fx.durationMs) {
        if (elapsed > fx.durationMs) activeCelebrationFx = null;
        return;
      }
      if (fx.sceneId && currentSceneId && fx.sceneId !== currentSceneId) return;

      targetCtx.save();
      if (fx.kind === 'emerald_lamp') {
        const fade = elapsed < 700
          ? (elapsed / 700)
          : (elapsed > fx.durationMs - 1400 ? Math.max(0, (fx.durationMs - elapsed) / 1400) : 1);
        const pulse = 0.85 + Math.sin(elapsed * 0.004) * 0.15;
        const r = 34 * pulse;
        const grad = targetCtx.createRadialGradient(fx.x, fx.y - 12, 3, fx.x, fx.y - 12, r);
        grad.addColorStop(0, `rgba(110, 231, 183, ${(0.34 * fade).toFixed(3)})`);
        grad.addColorStop(0.55, `rgba(16, 185, 129, ${(0.16 * fade).toFixed(3)})`);
        grad.addColorStop(1, 'rgba(16, 185, 129, 0)');
        targetCtx.fillStyle = grad;
        targetCtx.beginPath();
        targetCtx.arc(fx.x, fx.y - 12, r, 0, Math.PI * 2);
        targetCtx.fill();
        // Floating soft emerald fireflies
        for (let i = 0; i < 6; i += 1) {
          const ph = elapsed * 0.0022 + i * 1.15;
          const px0 = Math.round(fx.x + Math.cos(ph) * (10 + i * 3));
          const py0 = Math.round(fx.y - 14 - ((elapsed * 0.008 + i * 7) % 24));
          const a = (0.45 + 0.45 * Math.sin(ph * 1.8)) * fade;
          targetCtx.fillStyle = `rgba(167, 243, 208, ${a.toFixed(3)})`;
          targetCtx.fillRect(px0, py0, 2, 2);
        }
      } else {
        // Pixel fireworks + warm rising tea steam wisps
        for (const b of fx.bursts) {
          const bt = elapsed - b.delay;
          if (bt < 0 || bt > 2200) continue;
          const p = bt / 2200;
          const alpha = p < 0.15 ? (p / 0.15) : Math.max(0, 1 - (p - 0.15) / 0.85);
          targetCtx.globalAlpha = alpha;
          for (const s of b.sparks) {
            const sx = Math.round(b.cx + Math.cos(s.ang) * s.speed * Math.pow(p, 0.72));
            const sy = Math.round(b.cy + Math.sin(s.ang) * s.speed * Math.pow(p, 0.72) + p * p * 11);
            targetCtx.fillStyle = s.color;
            targetCtx.fillRect(sx, sy, 2, 2);
          }
        }
        targetCtx.globalAlpha = Math.max(0, 1 - elapsed / fx.durationMs) * 0.82;
        for (let i = 0; i < 3; i += 1) {
          const rise = ((elapsed * 0.015 + i * 6) % 18);
          const wx = Math.round(fx.x - 4 + i * 4 + Math.sin(elapsed * 0.008 + i) * 1.8);
          const wy = Math.round(fx.y - 18 - rise);
          targetCtx.fillStyle = '#fffbeb';
          targetCtx.fillRect(wx, wy, 2, 2);
        }
      }
      targetCtx.restore();
    }

    return {
      TILE,
      MINI_W,
      MINI_H,
      SCENES,
      WALK_GRIDS,
      HOME_FLOOR_MASK,
      SV_TREES,
      PLOT_METADATA,
      EXPANSION_RESERVE_LOTS,
      SKIN_SLOT_CATALOG,
      SANDBOX_BLUEPRINTS,
      SANDBOX_BOUNDS,
      localTimeForTimezone,
      skyState,
      getWalkGrid,
      getSurfaceAtTile,
      getSurfaceAtPx,
      getSpeedMultiplierAtPx,
      getSandboxTileType,
      isWalkablePx,
      findGridPath,
      smoothGridPath,
      resolveDynamicPlotLayout,
      tileCenterPx,
      resolveSpotForLocation,
      hitTestObject,
      computeCamera,
      resolveSmartTrackerTarget,
      setThemeImages,
      setSkinOverrides,
      triggerCelebrationFx,
      startTransition,
      renderWorld,
      renderMinimap,
      renderMiniTerrarium,
      ensureSceneAssets,
      releaseUnusedAssets,
      onAssetLoaded,
    };
  }

  const api = {
    TILE,
    MINI_W,
    MINI_H,
    SCENES,
    SCENE_LAYER_CONFIGS,
    WALK_GRIDS,
    HOME_FLOOR_MASK,
    SV_TREES,
    PLOT_METADATA,
    EXPANSION_RESERVE_LOTS,
    SKIN_SLOT_CATALOG,
    SANDBOX_BLUEPRINTS,
    SANDBOX_BOUNDS,
    localTimeForTimezone,
    skyState,
    resolveWindowBackdropVariant,
    resolveWeatherIntensity,
    resolveWaterPalette,
    weatherHash,
    WATER_RUNTIME_META,
    OUTDOOR_RAIN_PUDDLES,
    snowOverlayKey,
    buildOrganicPuddleSpans,
    isPointInActivePuddle,
    getWalkGrid,
    getSurfaceAtTile,
    getSurfaceAtPx,
    getSpeedMultiplierAtPx,
    getSandboxTileType,
    isWalkablePx,
    findGridPath,
    smoothGridPath,
    resolveDynamicPlotLayout,
    tileCenterPx,
    resolveSpotForLocation,
    hitTestObject,
    createRenderer,
  };

  if (globalScope && typeof globalScope === 'object') {
    globalScope.whaleLifeTownRenderer = Object.freeze(api);
  }
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
