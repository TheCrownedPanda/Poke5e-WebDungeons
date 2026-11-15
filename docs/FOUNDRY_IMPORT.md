# Importing characters from Foundry VTT

This moves player trainers and their Pokémon from a Foundry VTT world that uses the Pokémon 5e module (MissingGlitch) into a Table Companion campaign. Only the DM can do it.

## 1. Get the export file

There are two ways. Both produce the same `{ users, folders, actors }` JSON file.

**A. You don't have Foundry, or have no licence (recommended).** Copy the world folder (the one containing `world.json` and `data/`, normally `%LOCALAPPDATA%\FoundryVTT\Data\worlds\<world>`) somewhere on the PC, then run:

```
node scripts/foundry-import/extract-world.mjs "<path to world folder>" ../foundry-export.json
```

This reads the world straight from disk. It handles Foundry v11+ (LevelDB) and v10 and older (`.db` files). It works on a temporary copy, so the original folder is never changed.

**B. Foundry is running.** As the GM, paste `PokeApp/foundry-export-macro.js` into a new Script macro and run it. It downloads `foundry-export.json`.

## 2. Preview

Console → **Backup & Import** → **Import from Foundry** → choose the file. Nothing is saved yet. The preview shows:

* One block for each Foundry user who owns a character. Use the dropdown to choose which app account gets it, or **Don't import**.
* The trainer: name, level, money, inventory, sheet details (class path, origin, abilities, skills).
* Each Pokémon: species, level, HP, moves, ability, held item, shiny. The first six go to the **Party** and the rest to the **PC**. You can change either per Pokémon.
* **Unmatched** warnings for anything with no counterpart in the app's data (a homebrew move, an item name that doesn't exist). These are listed, never silently dropped. Fix them by hand afterwards.

## 3. Confirm

**Confirm import** writes everything in one transaction.

## How things are mapped

| Foundry (dnd5e + Pokémon 5e module) | Table Companion |
| --- | --- |
| Actor type `character` with class item `Trainer '24` | Trainer (level from the class item, path = subclass, origin = race) |
| Actor type `npc` with class item `<Species> Level` | Pokémon of that species and level |
| `actor.ownership[userId] = 3` (Owner) | Belongs to that Foundry user → the account you picked |
| Ability scores, HP, moves (items of type feat/spell from the moves pack), ability, held item | Same fields, matched by name against Poke5e data (Poke5e wins any conflict) |
| — (Foundry has no natures) | Poke5e default base nature **Hardy**. The DM can change it on the Pokémon. |

## Running it again

Importing is **idempotent**. Each trainer and Pokémon remembers its Foundry actor ID (`source_ref = foundry:<actorId>`). Importing the same file again updates those records instead of creating duplicates. Party/PC placement follows the new preview.

## Tests

`src/lib/campaign/test/foundryImport.node.test.ts` and the DB tests in `test/db/companion.node.test.ts` use a trimmed copy of a real export, `test/fixtures/foundry-export.trimmed.json`, with personal names removed.
