export const standardOutfit = Object.freeze({ capColor: "#efba04", jacketColor: "#285f9e" });

export const outfitPalette = [
  ["Серый", ["#191a20", "#31343d", "#4b5360", "#677181", "#8994a1", "#a9b2bd", "#cdd3dc", "#f2f4f8"]],
  ["Красный", ["#391e27", "#632638", "#922f46", "#bc3748", "#e14648", "#f66e61", "#f99582", "#ffd0c0"]],
  ["Оранжевый", ["#3c2620", "#62402b", "#89522e", "#b8642b", "#d37d27", "#ef9a37", "#fbb862", "#ffdaa0"]],
  ["Жёлтый", ["#393118", "#5d4d1e", "#80621a", "#a77a17", "#efba04", "#f7d447", "#fbe77b", "#fff3b3"]],
  ["Зелёный", ["#1d3524", "#2c5132", "#42703e", "#578f40", "#78ab46", "#9bcc59", "#b8dd83", "#dceeb4"]],
  ["Бирюзовый", ["#16343a", "#1e5058", "#26737b", "#288b90", "#35abac", "#5dc5c2", "#85dfd6", "#b9f1e7"]],
  ["Синий", ["#1b2b47", "#203e69", "#285f9e", "#3479bc", "#4498dc", "#62b6f1", "#93cdf5", "#c6e7ff"]],
  ["Фиолетовый и розовый", ["#352548", "#51346a", "#734596", "#9553b6", "#b95ebf", "#da79bf", "#eea3d3", "#f9cee8"]],
];

export function readOutfit(value) {
  function color(key) {
    const pick = value?.[key];
    return typeof pick === "string" && /^#[0-9a-f]{6}$/i.test(pick) ? pick.toLowerCase() : standardOutfit[key];
  }
  return { capColor: color("capColor"), jacketColor: color("jacketColor") };
}
