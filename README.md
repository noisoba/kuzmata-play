# KuzmaTA 0.75

The original browser release is at `index.html`. The shared-city build uses KuzmaTA 0.75 build `202612271701` from commit `83228b32b338b63c83bb4c30f4fcfa82e5253e18`, including the expanded Tbilisi map, WebGL scene, controls, and solo mode.

Run `npm start` from the repository root with Node.js 24 or later. This installs dependencies for the browser client and the backend in `server/`, builds both, and starts the game. Open `http://127.0.0.1:2567/?multiplayer=1`. The game is also available in solo mode at the same origin without query parameters.

Use `npm start -- --no-install` when dependencies are already installed. Standalone server commands and multiplayer tests are documented in [server/README.md](server/README.md).

For local checks, see [regression.md](regression.md) for setup, smoke tests and manual scenarios. [AGENTS.md](AGENTS.md) maps game mechanics to the client and server code.

To build the static client separately, run `npm ci` and then `npm run build`. The command writes `dist/`. The multiplayer page is `/?multiplayer=1`. The client uses the `server` query parameter if present, then the build-time `KUZMATA_PUBLIC_SERVER` value, then the page origin.

## Deployment

GitHub Pages serves the root of `main`. The [public home page](https://noisoba.github.io/kuzmata-play/) links to the prebuilt client in `play/`, which connects to the [game server](https://kuzmata.mistapp.io/city) on the VM.

Build the Pages release locally from the repository root with Node.js 24+.

```sh
npm ci
KUZMATA_PUBLIC_SERVER=https://kuzmata.mistapp.io npm run build -- play
```

Commit the updated `play/` alongside the frontend changes and merge into `main`. The existing **pages build and deployment** run publishes the files. After it succeeds, open the public home page and start a solo game. Then open **Общий город** in two separate browser contexts. Both players should enter the same city and see each other without a `server` query parameter.

Deploy backend changes with `./server/scripts/deploy-backend.sh`. Before publishing the frontend, compare the protocol and map versions it expects with the response from `/city`. If either version changes, coordinate the two releases because the client rejects an incompatible server. [Backend deployment](server/README.md#деплой-бэкенда)

To preview the Pages layout locally, serve the repository root over HTTP and open its home page.

## Playing

- Choose a name and Kuzma’s hat and jacket colors on the shared-city start screen. The game remembers them in this browser and sends them to the room.
- Walk and drive with WASD, arrows, or the touch stick. While driving, hold **S**, down, or the touch brake to slow down and then reverse.
- Over the outdoor game view, scroll with two fingers to turn or tilt the camera on foot or in a vehicle. Press **C** to recenter.
- Press **E** or the on-screen prompt to take the indicated seat or exit at low speed. On desktop, **Shift+E** selects the passenger seat in Tesla.
- Meet by the garage on Javakhishvili Street. Tesla is at the spawn and the moped is about four metres farther along the street. The radar marks Tesla in blue and the moped in amber. Taking the moped as driver triggers a police response.

The build verifies the pinned 0.75 game and renderer modules before inserting the multiplayer hooks. Clients join a server that reports protocol `4` and map `202612271701`. The room runs vehicle seats and damage, pedestrians, police responses, shared portal encounters, metro, interiors, orders, and pool tables. The browser saves personal statistics. The shared-city build uses local statistics, with the external leaderboard available from solo where the service is configured. See [multiplayer coverage](regression.md#паритет-общего-города) for verification and open scenarios.

Use `?multiplayer=1&debug=1&lag=60` to simulate 60 ms of delay in each direction for game messages. The `window.kuzmataMultiplayer` diagnostic API exposes the latest room snapshot, rendered poses, and recent effects.
