// Vitest config for the live local-Supabase integration tier (ADR-026, Sprint 100 Phase 2).
// Run with: npm run test:db
// Needs TEST_SUPABASE_URL, TEST_SUPABASE_ANON_KEY and TEST_SUPABASE_SERVICE_ROLE_KEY
// pointing at a LOCAL Supabase instance (see .github/workflows/db-integration.yml).
import { defineConfig } from "vitest/config";

const url = process.env.TEST_SUPABASE_URL || "";
const anonKey = process.env.TEST_SUPABASE_ANON_KEY || "";

export default defineConfig({
  define: {
    // src/db/supabase.js reads Vite-exposed env; keep the app singleton bound to
    // the local test project without relying on .env.local.
    "import.meta.env.VITE_SUPABASE_URL": JSON.stringify(url),
    "import.meta.env.VITE_SUPABASE_ANON_KEY": JSON.stringify(anonKey),
  },
  test: {
    environment: "node",
    globals: true,
    include: ["tests/integration/db/**/*.test.js"],
    setupFiles: ["tests/integration/setup-db.js"],
    testTimeout: 30000,
    hookTimeout: 60000,
    fileParallelism: false,
  },
});
