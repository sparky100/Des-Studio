import { ModelDetail as ModelDetailBase } from "./ModelDetail.jsx";
import { SavedPatternsContext } from "./shared/SavedPatternsContext.js";
import { useSavedWeeklyPatterns } from "./useSavedWeeklyPatterns.js";

// ModelDetail, with a signed-in person's own saved weekly patterns available to
// the pattern editors inside it. Kept apart so ModelDetail.jsx stays within its line limit.
export function ModelDetail(props) {
  const saved = useSavedWeeklyPatterns(!!props.overrides?.userId);
  return <SavedPatternsContext.Provider value={saved}><ModelDetailBase {...props} /></SavedPatternsContext.Provider>;
}
