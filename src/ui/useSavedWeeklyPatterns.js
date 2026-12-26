import { useCallback, useEffect, useMemo, useState } from "react";
import { listWeeklyPatterns, saveWeeklyPattern, deleteWeeklyPattern } from "../db/weeklyPatterns.js";

/** Loads a person's saved weekly patterns once, and saves or deletes them. `enabled` false does nothing. */
export function useSavedWeeklyPatterns(enabled) {
  const [items, setItems] = useState([]);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!enabled) return undefined;
    let live = true;
    listWeeklyPatterns()
      .then(rows => { if (live) setItems(rows); })
      .catch(() => { if (live) setError("Your saved patterns could not be loaded."); });
    return () => { live = false; };
  }, [enabled]);

  const save = useCallback(async (entry) => {
    const row = await saveWeeklyPattern(entry);
    setItems(prev => [...prev, row].sort((a, b) => a.name.localeCompare(b.name)));
    return row;
  }, []);

  const remove = useCallback(async (id) => {
    await deleteWeeklyPattern(id);
    setItems(prev => prev.filter(r => r.id !== id));
  }, []);

  return useMemo(() => (enabled ? { items, error, save, remove } : null), [enabled, items, error, save, remove]);
}
