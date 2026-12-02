import { defineConfig } from "vitest/config";

// Test files share one Postgres and create databases under a lock, so allow time for the queue.
export default defineConfig({ test: { hookTimeout: 60_000, testTimeout: 15_000 } });
