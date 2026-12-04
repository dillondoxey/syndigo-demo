// Product Type refines broad taxonomy nodes such as Model kits, paints & RC.
// The two shared image roles are always followed by category-specific views.
const genericImages = ["Side", "Contents", "Lifestyle"];
const hardwareImages = ["Side", "Contents", "Lifestyle", "Display"];
const collectorImages = ["Contents", "Booklet", "Screenshot 1", "Screenshot 2"];
const hardware = {
  group: "Hardware",
  fields: ["Compatible With"],
  images: hardwareImages,
  electronic: true,
};
const profiles = new Map(Object.entries({
  "Video Game": { videoGame: true, images: ["Screenshot 1", "Screenshot 2", "Promotional"] },
  Console: hardware,
  Controller: hardware,
  Headset: { ...hardware, images: ["Side", "Top", "Lifestyle", "Detail 1"] },
  Electronics: hardware,
  "Board Game": {
    group: "Board game",
    fields: ["Publisher", "Number of Players", "Piece Count"],
    images: ["Contents", "Lifestyle", "Detail 1"],
    hobby: true,
  },
  "Trading Card Game": {
    group: "Trading card game",
    fields: ["Publisher", "Piece Count"],
    images: ["Contents", "Detail 1", "Detail 2", "Display"],
    hobby: true,
  },
  "Model Kit": {
    group: "Model kit",
    fields: ["Piece Count", "Scale", "Skill Level", "Compatible With"],
    images: ["Assembled Model", "Contents", "Lifestyle", "Side"],
    hobby: true,
  },
  RC: {
    group: "RC",
    fields: ["Piece Count", "Scale", "Skill Level", "Compatible With"],
    images: ["Side", "Lifestyle", "Detail 1", "Detail 2"],
    hobby: true,
    electronic: true,
  },
  "Hobby Paint Set": {
    group: "Hobby paint",
    fields: ["Paint Type", "Paint Finish", "Compatible With"],
    images: ["Contents", "Detail 1", "Detail 2", "Lifestyle"],
    hobby: true,
  },
  Toy: { group: "Toy", fields: ["Piece Count"], images: genericImages, hobby: true },
}));
const categoryDefaults = new Map([
  ["Console video games", profiles.get("Video Game")],
  ["Board & tabletop games", profiles.get("Board Game")],
  ["Trading card games", profiles.get("Trading Card Game")],
  ["Consoles & hardware", hardware],
  ["Model kits, paints & RC", { group: "Hobby", images: genericImages, hobby: true }],
]);
const batteryDetails = ["Batteries Included", "Battery Type", "Battery Quantity"];
const specialized = ["Video game", "Hobby"];

export function productFieldGroups(config, product, values, required) {
  const categories = config.Taxonomy
    .filter(node => product.TaxonomyNodes?.includes(node.Id))
    .map(node => node.Name);
  const type = values.get("Product Type")?.[""];
  const profile = profiles.get(type) || categories.map(name => categoryDefaults.get(name)).find(Boolean) || {};
  const collector = categories.includes("Collector's / special editions") && (!type || profile.videoGame);
  const imageViews = collector ? collectorImages : profile.images || genericImages;
  const preferredImages = ["Primary", "Back", ...imageViews].map(role => role + " Image");
  const requiredImages = config.Attributes
    .filter(attr => attr.DataType === "asset" && required.has(attr.Name))
    .map(attr => attr.Name);
  const imageFields = new Set(["Primary Image", ...requiredImages]);
  for (const name of preferredImages) {
    if (imageFields.size >= preferredImages.length) break;
    imageFields.add(name);
  }
  const hasBattery = profile.electronic || values.get("Batteries Required")?.[""] === true;
  const populated = new Set([...values]
    .filter(([, locales]) => Object.values(locales).some(value =>
      value != null && value !== "" && (!Array.isArray(value) || value.length > 0),
    ))
    .map(([name]) => name));
  const groups = new Map();
  for (const attr of config.Attributes) {
    const { Name: name, Group: group } = attr;
    let label = group;
    if (attr.DataType === "asset") {
      if (!imageFields.has(name)) continue;
    } else if (specialized.includes(group)) {
      const applies = (profile.videoGame && group === "Video game") || profile.fields?.includes(name);
      if (!applies && !populated.has(name) && !required.has(name)) continue;
      label = applies ? profile.group || group : "Additional product details";
    } else if (group === "Compliance & safety" && !populated.has(name) && !required.has(name)) {
      if (batteryDetails.includes(name) && !hasBattery) continue;
      if (name === "Batteries Required" && !hasBattery && !["Model Kit", "Toy", "Board Game"].includes(type)) continue;
      if (["Minimum Age (years)", "Choking Hazard Warning"].includes(name) && !profile.hobby) continue;
      if (name === "Material" && !(profile.hobby || profile.electronic)) continue;
      if (name === "Prop 65 Warning Text" && values.get("Prop 65 Warning")?.[""] !== true) continue;
    }
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label).push(attr);
  }
  return groups;
}
