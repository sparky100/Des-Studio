// Guard for the live local-Supabase integration tier. Unlike unit/UI setup this
// deliberately does NOT mock Supabase: tests talk to the real local stack.

const required = [
  ["TEST_SUPABASE_URL", "API_URL from `supabase status -o env`"],
  ["TEST_SUPABASE_ANON_KEY", "ANON_KEY from `supabase status -o env`"],
  ["TEST_SUPABASE_SERVICE_ROLE_KEY", "SERVICE_ROLE_KEY from `supabase status -o env`"],
];

const missing = required.filter(([name]) => !process.env[name]);
if (missing.length) {
  throw new Error(
    `DB integration tests need a local Supabase instance. Missing: ${missing.map(([name]) => name).join(", ")}.\n` +
    "Run `npx supabase start --workdir .` then load `npx supabase status --workdir . -o env` and map " +
    "API_URL -> TEST_SUPABASE_URL, ANON_KEY -> TEST_SUPABASE_ANON_KEY, SERVICE_ROLE_KEY -> TEST_SUPABASE_SERVICE_ROLE_KEY."
  );
}

// supabase-js defaults to browser localStorage; provide an in-memory stand-in
// for Node so the app's singleton client can persist its session during tests.
if (typeof globalThis.localStorage === "undefined") {
  const store = new Map();
  globalThis.localStorage = {
    getItem: key => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => { store.set(key, String(value)); },
    removeItem: key => { store.delete(key); },
    clear: () => { store.clear(); },
    key: index => [...store.keys()][index] ?? null,
    get length() { return store.size; },
  };
}
if (typeof globalThis.sessionStorage === "undefined") {
  globalThis.sessionStorage = globalThis.localStorage;
}
