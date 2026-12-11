import { DatabaseSync } from "node:sqlite";
import { makeAuth } from "./auth";

export const auth = makeAuth(
  new DatabaseSync(":memory:"),
  "schema-generation-only-secret-32-chars-min",
  "https://learn-mcp-step-07.amna-noor.workers.dev",
);