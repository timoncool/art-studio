import { createInstance } from "i18next";
import { expect, it } from "vitest";
import { searchChipLabel } from "../src/components/create/search/searchLabels";
import { chipsOf, DEFAULTS } from "../src/components/create/search/worksQuery";
import ru from "../src/locales/ru.json";

it("names the review state, not a command to send the result to trash", async () => {
  const i18n = createInstance();
  await i18n.init({ lng: "ru", resources: { ru: { translation: ru } } });
  for (const [filter, label] of [
    [{ review: "pending" }, "Не разобрано"],
    [{ review: "kept" }, "Оставленные"],
    [{ rating: "liked" }, "Лучшие"],
    [{ rating: "disliked" }, "Корзина"],
  ] as const) {
    const chips = chipsOf({ ...DEFAULTS, ...filter });
    expect(chips.map(chip => searchChipLabel(i18n.t, chip, id => id))).toEqual([label]);
  }
});
