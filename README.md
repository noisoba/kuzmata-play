# KuzmaTA 0.5

The original browser release is at `index.html`. The shared-city build keeps its WebGL scene, assets, controls, and solo mode. It is based on game commit `702ef267f4c88394ffcba857c0ceacf5a627e9b8`.

With the `kuzmata-backend` checkout alongside this one, run `node scripts/play.mjs` from the backend checkout. Open `http://127.0.0.1:2567/?multiplayer=1`. The game is also available in solo mode at the same origin without query parameters.

To build the static client separately, run `npm ci` and then `npm run build`. The command writes `dist/`. The multiplayer page is `/?multiplayer=1`. Its default backend is the page origin. For a separate backend origin, add `&server=http%3A%2F%2F127.0.0.1%3A2567`.

- Pick Kuzma’s cap and jacket colors on the shared-city start screen. The game remembers both colors on this browser and shares them with other players.
- Walk and drive with WASD, arrows, or the touch stick. While driving, hold **S**, down, or the touch brake to slow down and then reverse.
- Press **E** or the on-screen prompt to take the indicated seat or exit at low speed. On desktop, **Shift+E** selects the passenger seat in Tesla.
- Meet by the garage on Javakhishvili Street. Tesla is at the spawn and the moped is about four metres farther along the street. The radar marks Tesla in blue and the moped in amber. Taking the moped as driver triggers a police response.

The build script verifies the two pinned 0.5 bundle inputs before inserting hooks for the shared simulation, networked avatars, and moped. It writes the patched modules into the distribution directory. Use `?multiplayer=1&debug=1&lag=60` to simulate 60 ms of delay in each direction for game messages. The `window.kuzmataMultiplayer` diagnostic API exposes the latest room snapshot, rendered poses, and recent effects.
