import { useCreate } from "../createStore";
import { createWorksSearch } from "./searchStore";

export const useFeedSearch = createWorksSearch({
  alwaysOpen: false,
  onPage: (works, readGeneration) => useCreate.getState().knowMarks(works, readGeneration),
});
