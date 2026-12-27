const nearbyDistance = 1.25;
const outerRadius = 34;
const outerDistance = 250;

function setNames(marker, names) {
  const title = names.join(", ");
  if (marker.title === title && marker.hasAttribute("aria-label")) return;
  marker.title = title;
  marker.setAttribute("aria-label", title);
}

export class PlayerCompass {
  constructor(element) {
    this.element = element;
    this.dial = element.querySelector(".compass-dial");
    this.markers = element.querySelector(".compass-players");
    this.nearby = element.querySelector(".compass-nearby");
    this.nearbyCount = this.nearby.querySelector("b");
  }

  hide() {
    this.element.hidden = true;
  }

  update(camera, look, origin, players, sessionId, vehicles) {
    const heading = Math.atan2(camera.x - look.x, camera.z - look.z);
    this.dial.style.setProperty("--compass-heading", `${heading}rad`);
    const english = document.documentElement.lang === "en";
    const label = english ? "Player compass" : "Компас игроков";
    if (this.element.getAttribute("aria-label") !== label) this.element.setAttribute("aria-label", label);

    const groups = [];
    const nearby = [];
    for (const [id, player] of players) {
      if (id === sessionId) continue;
      const name = player.playerName || (english ? "Kuzma" : "Кузьма");
      const position = vehicles.get(player.vehicleId) ?? player;
      const dx = position.x - origin.x;
      const dz = position.z - origin.z;
      const distance = Math.hypot(dx, dz);
      if (distance < nearbyDistance) {
        nearby.push(name);
        continue;
      }

      const radius = 12 + (outerRadius - 12) * Math.min(1, Math.log1p(distance) / Math.log1p(outerDistance));
      const x = dx / distance * radius;
      const y = dz / distance * radius;
      const group = groups.find(point => Math.hypot(x - point.x, y - point.y) < 12);
      if (group) group.names.push(name);
      else groups.push({ x, y, names: [name] });
    }

    for (const [index, { x, y, names }] of groups.entries()) {
      let marker = this.markers.children[index];
      if (!marker) {
        marker = document.createElement("span");
        marker.className = "compass-marker";
        marker.setAttribute("role", "img");
        this.markers.append(marker);
      }
      marker.style.left = `${50 + x}%`;
      marker.style.top = `${50 + y}%`;
      setNames(marker, names);
      const count = names.length > 1 ? String(names.length) : "";
      if (marker.textContent !== count) marker.textContent = count;
    }
    while (this.markers.children.length > groups.length) this.markers.lastElementChild.remove();

    this.nearby.hidden = nearby.length === 0;
    if (nearby.length) {
      const count = String(nearby.length);
      if (this.nearbyCount.textContent !== count) this.nearbyCount.textContent = count;
      setNames(this.nearby, nearby);
    } else if (this.nearby.hasAttribute("title")) {
      this.nearby.removeAttribute("title");
      this.nearby.removeAttribute("aria-label");
    }
    this.element.hidden = false;
  }
}
