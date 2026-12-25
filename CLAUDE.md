# Lumiverse Spine extension

A Spindle extension for Lumiverse that shows Spine models as character avatars. It's the Spine counterpart of [Lumiverse-Live2d](https://github.com/isiggy/Lumiverse-Live2d-Public) and shares its structure, settings layout and model transfer code; when fixing something here, check whether the Live2D repo needs the same fix. See README.md for features.

## Layout

- `spindle.json`: extension manifest.
- `src/backend.ts`: runs in a Lumiverse-managed Bun process. Settings and model storage, ZIP import (finds the skeleton and atlas, checks the Spine version), streaming model files to the browser, LLM emotion classification.
- `src/frontend.ts`: browser entry. Wires the stage, settings tab and backend messages together.
- `src/frontend/stage.ts`: spine-webgl rendering, layout and model interaction. `ui.ts` is the settings tab, `assets.ts` the model file cache, `tus.ts` the upload client, `thumbnail.ts` turns a stage capture into a library thumbnail.
- `src/shared/`: the settings schema, the frontend/backend message types, and `settings-file.ts`, the export/import file format (shared with the Live2D extension; keep the two copies in step).
- Settings tab building blocks (`ui.ts`, same in both repos): `section()` is a `<details>` whose open/closed state is remembered per title in localStorage; `field()` lines a label up with its control(s); `slider()` has a typed number next to it and a ↺ reset to the default, and its range input carries the label as `aria-label`, which is how e2e finds sliders. A checkbox's optional hint sits inside its `<label>`, so e2e matches the label's first span, not its whole text. `help()` is a `note()` that Global → *Show help text* hides (it toggles `spn-hide-help` on the root, which also hides checkbox hints); keep `note()` for status and empty states. Order: Global, Debug, Character model, Model settings, Model library, Test emotion classification.
- The Character model dropdowns are Lumiverse's own searchable select (`ctx.components.mountSelect`), mounted after each render into placeholders and destroyed on the next; e2e drives them by clicking the trigger and the `[role="option"]` rows.
- The reload button in the chat's menu bar (the icons above the message input) goes in Lumiverse's `chat_actions` mount (`ctx.ui.mount`) and is styled like the host's own icons. An input bar action (`registerInputBarAction`) would only reach that bar through the composer's customizer, which lists extension actions only when the Lumiverse Suite extension is enabled.
- `dist/` is committed, because Lumiverse installs straight from the repo. Rebuild before committing source changes.

Each Spine editor version has its own skeleton format, so there's a runtime per supported version, all bundled into `dist/frontend.js`: the npm package `@esotericsoftware/spine-webgl` pinned to 4.1.x, the same package at 4.3.x under the alias `spine-webgl-4.3` (it brings its own nested `spine-core` 4.3), and spine-ts 3.8 vendored as `vendor/spine-webgl-3.8.js` (it isn't on npm). `SUPPORTED_SPINE_VERSIONS` in `src/shared/settings.ts` lists them; the import check uses it, and the stage picks a model's runtime from its `spineVersion`.

`src/frontend/runtimes.ts` types the 3.8 namespace as 4.1's and patches 3.8 where it differs, so the stage's code works with either: atlases are always parsed by 4.1's parser (3.8's can't read a 4.x-style atlas, which 3.8 models often come with) and copied into 3.8's classes, 3.8 pages get `setTexture()`, `RegionAttachment.computeWorldVertices` takes the slot, and 3.8's batcher blends alpha like 4.1's. Each runtime gets its own renderer on the canvas's one WebGL context. When the stage starts using a runtime feature it didn't use before, check that 3.8 has it with the same signature.

4.3 changed the skeleton API too much to patch into 4.1's shape (a slot's attachment and color live in `slot.appliedPose`, the draw order is an object with poses, `setupPose()`/`setupPoseSlots()` replace `setToSetupPose()`/`setSlotsToSetupPose()`, `updateWorldTransform(physics)` and `skeleton.update(delta)` drive physics, `Animation.apply` takes a `MixFrom`, attachments' `computeWorldVertices` take other arguments). So the skeleton calls that differ are methods on `SpineRuntime` (`setupSlots`, `poseAtStart`, `updateWorld`, `forEachVisibleTriangle`, `createTexture`), and the stage calls those instead of the skeleton. Constructors, `AnimationState`, the shaders, batcher and renderers have the same shape in all three. Don't call any of the renamed skeleton methods from the stage directly.

## How the stage lays out a model

`Stage.transform()` maps skeleton coordinates (y-up) to host CSS pixels; the render loop folds that into the MVP matrix each frame, and pointer hit-testing uses its inverse. Settings are read every frame, so the UI only has to mutate the settings object.

- Group chats: every chat member with a bound model is drawn on one shared canvas. The stage is split into equal columns, one per member with a model, in member order, and everything below is relative to the model's column instead of the whole stage (a solo chat has one column). The backend reads the members from `chat.metadata.character_ids` (`metadata.group === true`) and sends them as `chat_context` / `chat_members`. Members with a Live2D model get columns too: `src/frontend/columns.ts` shares the columns with the Live2D extension through a registry on `window` (it's the same file in both repos, keep them in step). It also stacks every model of both extensions in one order (per-character `characterLayers`, Send to front / Send to back): over the app the canvases go in a shared layer element (`[data-lumiverse-avatar-layer]`) sorted by rank, not in the stage host, and a click goes to the topmost model under the pointer. In background mode the chat is above the models, so `topmostAt` looks through the chat's elements that draw nothing at the point (no background, backdrop blur, text, control or media) and reports such a hit as `through`: the stage then leaves the press to the chat and only counts it as a tap if it's released quickly without moving or selecting text. When a Live2D model sits between Spine models in that order, the WebGL canvas draws the top run of Spine models and each lower run is drawn there first and copied onto its own 2D canvas (`Stage.drawLayers`). The Live2D repo's `e2e --group --spine-model …` tests a mixed group chat.
- Reference bounds: the visible parts at frame 0 of the idle animation, measured once per load. Zoom 1 fits these bounds to the column, upright.
- Rotation is about the center of those bounds. X/Y move that center by a percent of half the column's size.
- Render scale only sets the canvas's backing size (`devicePixelRatio × renderScale`, clamped to the GPU's limits); with several models the highest render scale wins.
- Premultiplied alpha: atlas pages are decoded with `premultiplyAlpha: 'none'` so the stored bytes reach the GPU untouched, and the toggle sets `SkeletonRenderer.premultipliedAlpha`. The default comes from the atlas's `pma:` line. 4.3's renderer always premultiplies (`premultipliesTextures`), so for a 4.3 model with the toggle off the stage premultiplies the page images itself (`createImageBitmap(..., { premultiplyAlpha: 'premultiply' })`; WebGL ignores `UNPACK_PREMULTIPLY_ALPHA_WEBGL` for ImageBitmaps), and flipping the toggle uploads the pages again (`Stage.retexture`). 4.3 batches additive slots as normal blending with zero alpha (`pmaAdditiveBatching`), which keeps the page's alpha like 4.1's `srcAlpha = 0` patch.

## Build

`node_modules` doesn't survive between cloud sessions, so run `bun install` first.

```bash
bun install && bun run typecheck && bun run build
```

## Testing in a real Lumiverse instance

Use `scripts/dev/lumiverse.sh`; don't set Lumiverse up by hand. In a Claude Code session, put its work directory in the session scratchpad:

```bash
export LUMI_WORK=<scratchpad>/lumi
scripts/dev/lumiverse.sh setup    # ~20s: Bun 1.4, clone Lumiverse, install deps
scripts/dev/lumiverse.sh start    # background server on http://127.0.0.1:7860 (owner / spinetest123)
scripts/dev/lumiverse.sh deploy   # build this repo, install or update the extension, grant permissions, enable
scripts/dev/lumiverse.sh e2e      # headless: create a chat, import and bind spineboy, check it renders
```

`e2e` prints `OK: avatar overlay is on screen` and writes screenshots to `$LUMI_WORK/shots/`. It reads the canvas back, so an overlay that's present but empty fails. After changing code, run `deploy` then `e2e` again.

- `e2e --model path/to/model.zip` tests a specific model instead of spineboy. The extension names an imported model after its zip file, so `e2e` finds it by that name and imports it only if it isn't in the library yet.
- `e2e --group` tests a three-member group chat (`seed-group` creates it): each member's model in its own column, a drag and a talking message reaching only the right model, and the stage re-laying out when a member leaves and comes back. Repeat `--model` to give members different models in turn.
- `e2e --controls` then drives every control in the Model settings tab (fit, zoom, rotation, fit while rotated, center, render scale, playback speed, premultiplied alpha, persistence across a reload), checks each one's effect on the drawn model, and saves a `control-*.png` screenshot for each.
- `e2e --library` then tests the model library (thumbnail, sorting, filter, tiles and list, persistence), search in the model dropdown, and settings file export and import. It imports six copies of the model zip under other names, so the dropdown has enough options to show its search field.
- `e2e --background` then checks taps with the model as the chat background: a tap through the empty chat plays *On click*, while a drag, a long press, a message and the input don't. The stage counts taps on its canvas (`data-spine-taps`, and `data-spine-tap`: the character tapped).
- `e2e --slow` sends the browser's traffic through a 3 MB/s proxy (`scripts/dev/throttle-proxy.mjs`), like a remote user. Use it for anything that touches model downloads.

Other commands: `stop`, `restart`, `status`, `logs [n]`, `seed` (character and chat only), `models` (downloads spineboy as Spine 4.1 and 4.3 exports to `$LUMI_WORK/models/`, `spineboy.zip` and `spineboy-4.3.zip`; there's no 3.8 test model to download, ask for one; the 4.3 branch of EsotericSoftware/spine-runtimes has more 4.3 examples under `examples/*/export/`, e.g. `celestial-circus` with physics). `export` the variable rather than prefixing one command, since every command reads it.

### Pitfalls the script handles (don't rediscover them)

- **Old Bun.** The preinstalled Bun may be older than the 1.4 Lumiverse needs, and `bun.sh` is blocked by the network proxy, so the script downloads Bun from GitHub releases.
- **Extension backend crashes with `TypeError: Unable to deserialize data`.** Lumiverse runs extension backends with `bun` from PATH, and the IPC handshake between Bun versions fails. The script sets `LUMIVERSE_BUN_METHOD=direct` and `LUMIVERSE_BUN_PATH` so they use the same Bun as the server.
- **`EAFNOSUPPORT` on listen.** Lumiverse binds `::` and the container has no IPv6. The script sets `LUMIVERSE_HOST=0.0.0.0`, which newer Lumiverse reads, and patches `src/main.ts` to bind `0.0.0.0` on versions that hard-code `::`.
- **Server exits asking for the setup wizard.** It needs `OWNER_PASSWORD` (and `OWNER_USERNAME`) on first boot to create the owner account.
- **Stopping the server.** Use `lumiverse.sh stop`, which kills the saved PID. `pkill -f "src/index.ts"` also matches the Bash tool's own shell command and kills it.
- **REST quirks.** Log in with `POST /api/auth/sign-in/username` and keep the cookie. `GET /api/v1/spindle/` with a trailing slash returns the web app's HTML.
- **Locally installed extensions** go in `$DATA_DIR/extensions/<identifier>/repo/` and are registered with `POST /api/v1/spindle/import-local`.

### Browser testing notes

- Playwright uses the preinstalled Chromium at `/opt/pw-browsers/chromium`. Pass `--enable-unsafe-swiftshader` or WebGL (and the model) won't render.
- The Spine drawer tab can be scrolled out of the sidebar, so click it from the DOM (see `scripts/dev/e2e.mjs`).
- The drawer tab's root isn't attached to the page until the tab is opened, so don't skip rendering into nodes that aren't connected yet.

## Sending data to the browser

`spindle.sendToFrontend` messages reach the browser through Bun's WebSocket pub/sub, which **silently drops** messages once about 16 MB is queued for a connection. That's why the browser pulls model files a few 1 MB chunks at a time (`src/frontend/assets.ts`, `get_model_manifest` / `get_model_chunk` in `src/backend.ts`) and re-requests chunks that don't arrive. Keep anything large on that pattern rather than pushing it.

## Reference

docs.lumiverse.chat is blocked by the network proxy. The same docs are in the Lumiverse repo under `developer-docs/docs/`, at `$LUMI_WORK/Lumiverse` after `setup`. The Spine 4.1 runtime source is in `node_modules/@esotericsoftware/spine-core` and `spine-webgl` (`dist/*.js` are readable ES modules), the 4.3 one in `node_modules/spine-webgl-4.3` (its core in that folder's own `node_modules`), and the 3.8 one is `vendor/spine-webgl-3.8.js`.

- Messages: Lumiverse documents a `CHARACTER_MESSAGE_RENDERED` event but never emits it. A reply's message is created once it has finished streaming (`MESSAGE_SENT`) and a regenerated reply arrives as `MESSAGE_SWIPED` with `action: 'added'`. In a group chat the message's `extra.character_id` names the member who wrote it (`extra.greeting_character_id` for greetings).
