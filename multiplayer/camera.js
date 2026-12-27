const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const wrapAngle = angle => Math.atan2(Math.sin(angle), Math.cos(angle));

export function bindWheelCamera(canvas, activeSimulation) {
  canvas.addEventListener("wheel", event => {
    // Pinch-to-zoom also arrives as a wheel event with Ctrl held.
    if (event.ctrlKey || event.metaKey) return;
    const sim = activeSimulation();
    if (!sim) return;

    const mode = event.deltaMode;
    const line = mode === WheelEvent.DOM_DELTA_LINE ? 16 : 1;
    const width = mode === WheelEvent.DOM_DELTA_PAGE ? canvas.clientWidth : line;
    const height = mode === WheelEvent.DOM_DELTA_PAGE ? canvas.clientHeight : line;
    const turn = clamp(event.deltaX * width, -120, 120) * 0.005;
    const tilt = clamp(event.deltaY * height, -120, 120) * 0.0035;
    if (!turn && !tilt) return;
    if (event.cancelable) event.preventDefault();

    if (sim.cameraOrbit?.mode !== sim.mode) {
      sim.cameraOrbit = { mode: sim.mode, yaw: 0, pitch: 0 };
    }
    const orbit = sim.cameraOrbit;
    // Walking and aiming already use the native on-foot camera angle.
    if (sim.mode === "foot") sim.footCameraYaw = wrapAngle(sim.footCameraYaw + turn);
    else orbit.yaw = wrapAngle(orbit.yaw + turn);
    orbit.pitch = clamp(orbit.pitch + tilt, -0.32, 0.55);
  }, { passive: false });
}

export function recenterWheelCamera(sim) {
  if (!sim.cameraOrbit) return;
  sim.cameraOrbit = null;
  if (sim.mode === "foot") sim.footCameraYaw = sim.hero.yaw;
}
