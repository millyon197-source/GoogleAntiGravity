# Game Asset Setup Guide

The visualizer draws stations with the 3D models and textures of **X4: Foundations**. Those files belong to Egosoft and are not in this repository (`assets/` and `assets1/` are git-ignored), so you have to produce them from your own copy of the game.

Without them the app still runs: construction plans load and modules are drawn as placeholder shapes, and a "X4 game assets not found" pop-up explains why.

This guide covers the whole pipeline, from the game's `.cat`/`.dat` archives to the `assets1/` folder the viewer reads. For installing Node.js, npm and running the dev server, see [Installation.md](../Installation.md).

---

## 1. What you need

| Tool | Used for | Where to get it |
| :--- | :--- | :--- |
| **X4: Foundations** (Steam or GOG) | Source of the `.cat`/`.dat` archives | Your game install |
| **XRCatTool.exe** | Unpacks `.cat`/`.dat` archives into loose files | Steam: *Library > Tools > X4: Foundations - Modding Tools*, or the Egosoft forums |
| **XRConvertersMain.exe** | Converts the game's `.xmf` meshes into Collada `.dae` | Egosoft modding tools (e.g. `XRConverters-v0.2.1/`) |
| **Python 3.10+** | Runs the converter scripts in the repo root | `winget install Python.Python.3.12` or python.org |
| **Node.js 18+** | Runs the index, sync and cache tools | See [Installation.md](../Installation.md) |
| Blender + `simple_collada_importer-0.7.2.zip` *(optional)* | Inspecting `.dae` meshes by hand | blender.org; the add-on zip is in the repo root |

The converters are Windows executables, so the extraction and conversion steps run on Windows.

### Where the scripts look for the tools

`xmf_converter.py` (and the scripts that import it) searches these game folders, in order:

- the folder you pass with `--game-dir`
- `C:\SteamLibrary\steamapps\common\X4 Foundations`
- `C:\Program Files (x86)\Steam\steamapps\common\X4 Foundations`
- `D:\SteamLibrary\steamapps\common\X4 Foundations`
- `E:\SteamLibrary\steamapps\common\X4 Foundations`

In the game folder it expects `XRCatTool.exe`, and `XRConvertersMain.exe` inside `XRConverters-v0.2.1\` (or any subfolder whose name starts with `XRConverters`). If yours live elsewhere, pass `--converter-path` and `--cat-tool-path`.

---

## 2. Folder layout

Everything lives at the project root. `assets/` is the raw extraction; `assets1/` is the converted set the app serves.

```
GoogleAntiGravity/
├── assets/                                  # raw XRCatTool output (git-ignored)
│   ├── assets/                              # game paths start with assets/, so they nest
│   │   ├── structures/<category>/<module>_data/*.xmf
│   │   └── textures/...
│   └── libraries/material_library.xml       # needed by XRConvertersMain
├── assets1/                                 # what the viewer loads (git-ignored)
│   ├── structures/<category>/
│   │   ├── <module>.xml                     # component file: parts, offsets, snap connections
│   │   └── <module>_data/
│   │       ├── part_main-lod0.dae           # converted mesh
│   │       ├── part_main-lod0.bin / .json   # fast binary mesh (from dae_vulkan_compact.py)
│   │       ├── *.x4scene                    # binary scene cache (from generate:scene-cache)
│   │       └── *.ani                        # animation data
│   ├── textures/<group>/*.dds               # e.g. textures/fx/, textures/generic/
│   └── scene-cache-manifest.json
└── dae_hash_table.json                      # index: module name -> its .dae files
```

`<category>` is the game's structure folder, such as `connectionmodules`, `dock`, `production`, `storage` or `landmarks`.

The app checks for the assets by fetching
`/assets1/structures/connectionmodules/struct_arg_cross_01_data/part_main-lod0.json`. If that file is missing, or isn't a converted model, you get the "assets not found" pop-up.

---

## 3. Step by step

Run all commands from the project root (for example `D:\Ai\X4\GoogleAntiGravity`).

### Step 1: Extract the game archives

```powershell
XRCatTool.exe -in "C:\SteamLibrary\steamapps\common\X4 Foundations\01.cat" -out ".\assets"
```

Repeat for the other catalogs (`02.cat` … `09.cat`) that hold the structures and textures you need. The game's own paths start with `assets/`, which is why the meshes end up in `assets\assets\structures\...`.

You don't have to extract `libraries\material_library.xml` yourself: if it is missing, `xmf_converter.py` pulls it out of the catalogs with XRCatTool the first time it runs.

### Step 2: Convert the `.xmf` meshes to `.dae`

First check that the converter tools are found:

```powershell
python xmf_converter.py --help
```

Then batch convert the station structures into `assets1\structures`:

```powershell
python convert_structures.py --src-dir "assets\assets\structures" --dest-dir "assets1\structures"
```

Useful flags:

- `--all` converts every `.xmf`, not only `part_main-lod0.xmf` (the default).
- `--dry-run` (`-n`) lists what would be converted without doing it.
- `--game-dir` / `--converter-path` point at the tools if they aren't in a default location.

To convert a single file or folder in place, use the base script directly:

```powershell
python xmf_converter.py "assets\assets\structures\connectionmodules\struct_arg_cross_01_data\part_main-lod0.xmf"
python xmf_converter.py "assets\assets\structures\production" -r
```

How it works: `xmf_converter.py` copies the `.xmf` to a temporary name, writes a small wrapper component XML beside it, runs `XRConvertersMain.exe importxmf <assets root> <wrapper.xml>`, renames the nodes in the resulting `.dae`, and deletes the temporary files.

### Step 3: Convert the remaining parts (optional, for full detail)

`part_main` is only the main hull. Modules also have detail, animated and effect parts. These scripts read each module's component XML, find the parts that don't have a `.dae` yet, convert them and copy them into `assets1`:

```powershell
python convert_additional.py        # production modules only
python convert_all_additional.py    # every structure category except macros
```

> [!IMPORTANT]
> These two scripts have **hard-coded paths** at the top of `main()`: the component XML source (an `EgosoftBlenderModTools_v0.7.0` extraction under the Steam folder) and the project folder `D:\Ai\X4\GoogleAntiGravity`. Edit them to match your machine before running.

### Step 4: Copy component XML, animations and landmark meshes

```powershell
node scripts/sync_missing_assets.js                 # .dae and .ani files from assets/structures that assets1 lacks
node scripts/sync_station_textures_and_assets.mjs   # landmark meshes, component .xml files, libraries, and station .gz textures decompressed to .dds
npm run sync:dlc-components                         # component .xml files for DLC modules
```

`sync:dlc-components` looks in your X4 profile's `extensions` folders (`Documents\Egosoft\X4\<id>\extensions`). It never overwrites a file. Options: `--dry-run`, `--check`, `--extensions <dir>`, `--assets <dir>`.

### Step 5: Build the mesh index

```powershell
node generate_dae_hash_table.js
```

This scans `assets1\structures` for `<module>_data` folders and writes `dae_hash_table.json`: a 1223-bucket MurmurHash3 table mapping each module name to its LOD0 `.dae` files. The viewer uses it to find every module's meshes. Run it again whenever you add or remove `.dae` files.

### Step 6: Build the fast binary meshes

```powershell
python dae_vulkan_compact.py "assets1\structures" -r
```

For each `.dae` this writes a `.bin` (interleaved position/normal/UV vertex buffer plus index buffer) and a `.json` sidecar next to it. The viewer loads the `.bin` first and falls back to the `.dae` when there is none. Use `--verify` to check existing `.bin` files.

### Step 7: Build the scene cache

```powershell
npm run generate:scene-cache
```

Parts the viewer always loads from `.dae` (effects, animations, billboards, details, production hulls) and any part with no `.bin` are pre-parsed into `.x4scene` files, and `assets1\scene-cache-manifest.json` lists them. This makes large plans open much faster. Run it again after changing files in `assets1`; only new or changed parts are rebuilt (`-- --force` rebuilds everything).

### Step 8: Textures

Textures are requested as `/assets1/textures/...`. The dev server looks for each one, as `.dds` or as the game's gzip-compressed `.gz`, in this order:

1. `assets1\textures\`
2. `assets\textures\`
3. `assets\assets\textures\`
4. `C:\SteamLibrary\steamapps\common\X4 Foundations\assets\textures\` (set in `texture-sources.js`)

A `.gz` found this way is decompressed into `assets1\textures\` once. So extracting the textures into `assets\` in Step 1 is enough.

### Step 9: Run the app

```powershell
npm run dev
```

Load a plan. If models show up instead of placeholder shapes, the assets are set up.

---

## 4. Machine-specific paths to check

Several paths are written for the original author's machine. If yours differ, edit:

| File | Path | Used for |
| :--- | :--- | :--- |
| `xmf_converter.py` | `DEFAULT_STEAM_PATHS` | Finding XRCatTool and XRConvertersMain |
| `convert_structures.py` | `--src-dir` / `--dest-dir` defaults | Pass the flags instead of editing |
| `convert_additional.py`, `convert_all_additional.py` | `xml_dir` / `xml_root`, `D:\Ai\X4\GoogleAntiGravity` | Component XML source and project folder |
| `texture-sources.js` | `STEAM_TEXTURES_DIR` | Last-resort texture lookup |
| `vite.config.js` | `C:/Users/Zeus/OneDrive/Documents/Egosoft/X4/<id>/constructionplan` | Listing your saved in-game construction plans |

---

## 5. Regenerating the catalog tables (after a game update)

These tables are committed to the repo, so you only need to rebuild them when the game's module data changes:

```powershell
npm run generate:macro-refs          # packages/catalog/src/macro-component-refs.json
npm run generate:component-offsets   # src/component-offsets.json
npm run generate:snap-facings        # src/snap-facings.json
```

---

## 6. Troubleshooting

- **"X4 game assets not found" pop-up**: `assets1\structures\connectionmodules\struct_arg_cross_01_data\part_main-lod0.json` is missing. Run Steps 2 and 6 at least for that module.
- **`XRConvertersMain.exe not found`**: pass `--converter-path`, or `--game-dir` pointing at the folder that holds `XRConverters-v0.2.1\`.
- **`Could not determine loose assets root folder`**: the `.xmf` must sit somewhere below a folder named `assets`.
- **`material_library.xml` extraction failed**: pass `--game-dir` (the folder with the `.cat` files) and `--cat-tool-path`.
- **A module is missing from the scene, or `dae_hash_table.json` 404s**: re-run `node generate_dae_hash_table.js` from the project root (it resolves `assets1/` and the output file relative to the folder you run it from). `node audit_lod_entries.js` lists modules whose index entry holds both a LOD0 and a LOD1 `part_main`, which can draw a module twice; `node clean_lod1_from_hash_table.js` removes the LOD1 entries.
- **Parts drawn at the module's origin**: the module's component `.xml` is missing next to its `_data` folder. Run Step 4.

---

## Background

[walkthrough.md](../walkthrough.md) is the log of the original conversion run (379 `part_main` meshes, and how `dae_hash_table.json` replaced the old `src/dae-registry.js`). It is history, not setup instructions; this guide supersedes it.
