import { createContext } from "react";

// Provided by ModelDetail (which may talk to the database). Null where there is
// no signed-in person to save for, so the pattern editors show only the ready-made ones.
// Value: { items, error, save(entry), remove(id) } where items are picker entries.
export const SavedPatternsContext = createContext(null);
