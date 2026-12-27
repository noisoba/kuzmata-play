export const standardOutfit = Object.freeze({ capColor: "#efba04", jacketColor: "#285f9e" });

export function readOutfit(value) {
  function color(key) {
    const pick = value?.[key];
    return typeof pick === "string" && /^#[0-9a-f]{6}$/i.test(pick) ? pick.toLowerCase() : standardOutfit[key];
  }
  return { capColor: color("capColor"), jacketColor: color("jacketColor") };
}
