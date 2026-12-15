# Tribe Rush Backend Architecture Rules

1. **No `phase*` / `Phase*` Naming:** Never name source files, tests, functions, constants, or types with phase numbers. Always name by domain responsibility.
2. **Item Catalog Placement:** Always add new items directly to their domain file in `src/data/items/` (`resources.ts`, `food.ts`, `tools.ts`, `weapons.ts`, `buildables.ts`, `gear.ts`). Never create standalone update-dump item files. Append newly exported arrays at the end of `RAW_ALL_ITEMS` in `src/data/items/index.ts` so existing `netId`s never shift.
3. **Domain Folder Structure:**
   - `src/world/handlers/admin/` — admin commands & exclusive admin abilities
   - `src/world/handlers/building/` — structures, blueprints, totems, floors, furniture
   - `src/world/handlers/combat/` — melee swings, bows, wildlife status effects (grab/venom)
   - `src/world/handlers/farming/` — crop growth and farming stations
   - `src/world/handlers/player/` — inventory, cosmetics, lifecycle, snapshots, chat
   - `src/world/animals/`, `src/world/npcs/`, `src/world/terrain/`, `src/world/tribes/`
   - `tests/` — domain-named test files registered in `package.json`
4. **Limits & Hygiene:** Every `.ts` file in `src/` must stay `<= 700` lines; zero emojis; never commit `package-lock.json`; verify `npm.cmd run build` and `npm.cmd test` before push.
