---
name: whale-town-mod
description: 当用户想在「栖隅 · Nooki（公寓与溪畔慢街）」新增摆件、种田、钓鱼、挖矿、放牧、宠物或街区摊位 Mod 时使用本指南，零 JS/Python 代码生成声明式 `object.json`（Schema V2）并通过校验自检。
---

# 栖隅 · Nooki 声明式小镇 Mod 制作规范（Schema V2）

你正在帮助用户在 `<dataDir>/life_plugins/<mod_id>/` 目录创建可热加载的声明式互动玩法 Mod。**完全不需要修改前端 JS 或后端 Python 代码！**

## 必须遵守的 5 条铁律
1. **零代码优先**：种田、钓鱼、挖矿、放牧、宠物、扭蛋机全部只写一份 `object.json`（`schema_version: 2`），由引擎内置的 4 套声明式玩法原型（`archetype`）自动接管渲染、成长、掉落表、背包与贝壳币闭环。
2. **唯一疲惫轴**：只使用 `fatigue_delta`（`-0.8 ~ 0.5`）。**严禁出现 `energy` 或 `energy_cost`！**
3. **冷却即门控**：`cooldown_min`（`0 ~ 1440` 分钟）直接决定冷却门控。
4. **合法地点与标准化扩展地块（`location`）**：
   - **室内公寓**：`home:desk`、`home:sofa`、`home:bed`、`home:window`、`home:balcony`、`home:shelf`
   - **小镇街区**：`town:cafe`、`town:bookstore`、`town:shop`、`town:park`
   - **小镇自然扩展地块（推荐用于大玩法）**：
     - `plot:farm_east`（东坡阳光梯田 — 种田/种花）
     - `plot:fishing_pier`（西南河畔木栈桥 — 钓鱼/捞宝）
     - `plot:mine_cave`（北面山崖矿洞口 — 挖矿/探险）
     - `plot:ranch_south`（东南草坡木围栏 — 放牧小羊/小鸡/养宠）
     - `plot:market_stall_1` / `plot:market_stall_2`（暖灯集市摊位 — 扭蛋/茶摊/占卜）
     - `plot:plaza_west`（广场西侧空地 — 温泉/许愿树/音乐亭）
5. **只读 MCP 联动（可选）**：仅允许绑定 `life_world_mcp.json` 中已配置的只读 `mcp_tool`。

## 四大内置玩法引擎模板（`archetype`）
- `plot_grid`：多格成长（种田/种花），`gameplay: { slots, crop_name, reward_coins, reward_icon }`，动作 `plant_water` / `harvest`。
- `timed_gather`：采集掉落表（钓鱼/挖矿），`gameplay: { verb, loot_table: [{ id, title, weight, coins, icon, rarity, weather_bonus, to_bag }] }`。支持 `weather_bonus: "rain" | "snow"` 真实天气双倍爆率！
- `companion_pet`：自由漫步宠物/放牧，`gameplay: { species, product_name, reward_coins, reward_icon }`，动作 `feed_pet` / `collect_produce`。
- `shop_stall`：交互设施/扭蛋/占卜，`gameplay: { cost_coins, loot_table }`。

## 预设素材 Tag 与色板
- `sprite_tag`：`pet_cat`, `pet_dog`, `potted_plant`, `book_stack`, `coffee_cup`, `arcade_cabinet`, `vinyl_player`, `notebook`, `snack_box`, `desk_toy`, `crop_patch`, `fishing_spot`, `mine_cart`, `farm_sheep`, `farm_chicken`, `gacha_machine`, `flower_stall`, `tea_cart`
- `palette_preset`：`orange_tabby`, `calico`, `sea_teal`, `moss_green`, `warm_amber`, `sakura_pink`

## 最小示例（30 行即可做出带天气加成的河畔钓鱼 Mod）
```json
{
  "schema_version": 2,
  "id": "riverside_fishing",
  "name": "河畔钓鱼栈桥",
  "location": "plot:fishing_pier",
  "archetype": "timed_gather",
  "sprite_tag": "fishing_spot",
  "palette_preset": "sea_teal",
  "gameplay": {
    "verb": "甩竿垂钓",
    "loot_table": [
      { "id": "carp", "title": "溪畔银鲤", "weight": 60, "coins": 14, "icon": "soda", "rarity": "common" },
      { "id": "koi", "title": "雨夜金锦鲤", "weight": 20, "coins": 45, "icon": "whale", "rarity": "rare", "weather_bonus": "rain", "to_bag": true }
    ]
  },
  "affordances": [
    { "id": "cast_line", "label": "甩竿钓鱼", "satisfies": { "curiosity": 0.65 }, "fatigue_delta": 0.04, "cooldown_min": 15 }
  ]
}
```

## 生成后必须执行的校验命令
```powershell
python -m core.life_world_plugins --validate "<dataDir>/life_plugins/<mod_id>/object.json"
```
退出码为 0 即合格，在 Mod 工坊点「重载」即可立即生效！
