/** Synthetic model answers for group inventory. No real photos or possessions. */

const base = { description: "Synthetic object.", category: "Household", tags: ["synthetic"], confidence: 0.9 };

/** The same lamp from three angles; a book visible in only one */
export const overlappingViews = {
  items: [
    { ...base, id: 1, name: "Desk lamp", photos: [2, 1, 3] },
    { ...base, id: 2, name: "Red book", photos: [3] },
  ],
  overallNotes: null,
};

export const kitWithAccessories = {
  items: [
    { ...base, id: 1, name: "Cordless drill", category: "Tools", photos: [1, 2], components: ["charger", "spare battery", "charger", " "] },
  ],
  overallNotes: "The closed case may hold more.",
};

/** Both mugs are in photo 1, so they are two objects */
export const similarObjects = {
  items: [
    { ...base, id: 1, name: "Blue mug", position: "Left", photos: [1, 2] },
    { ...base, id: 2, name: "Blue mug", position: "Right", photos: [1] },
  ],
};

/** Never seen together: one mug from two sides, or two mugs */
export const possibleDoubleCount = {
  items: [
    { ...base, id: 1, name: "Blue mug", photos: [1] },
    { ...base, id: 2, name: "blue mug", photos: [2] },
    { ...base, id: 3, name: "Tray", photos: [1, 2] },
  ],
};

export const partiallyVisible = {
  items: [
    { ...base, id: 1, name: "Partly visible cord", photos: [1], partiallyVisible: true, confidence: 0.3, uncertaintyNotes: "Only one end shows. It is worth $5.", possibleAlternatives: ["Rope"] },
  ],
};

/** One good box; one unusable box; one photo the item could not be placed in */
export const locatedObject = {
  items: [
    { ...base, id: 1, name: "Clock", photos: [2, 1, 3], boxes: { "1": [100, 200, 300, 1200], "2": [500, 500, 400, 600] } },
  ],
};

/** Proposals that must not survive as given */
export const unsupported = {
  items: [
    { ...base, id: 7, name: "Unseen toolbox", photos: [] },
    { ...base, id: 8, name: "Out of range", photos: [9] },
    { ...base, id: 9, name: "Real box", photos: [1, 1, "2", 0], possiblySameAs: [7, 9, 10], price: 50 },
    { ...base, id: 10, name: "Similar crate", photos: [2] },
    "not an object",
  ],
};
