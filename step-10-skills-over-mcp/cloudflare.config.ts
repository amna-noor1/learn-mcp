import { bindings, defineConfig } from "cf/config";

/**
 * Secret-like files were detected but not read or migrated: .dev.vars.example. Only `secrets.required` entries are migrated.
 * @see https://developers.cloudflare.com/workers/configuration/secrets/
 */

export default defineConfig({
	worker: {
		name: "learn-mcp-step-10",
		compatibilityDate: "2026-12-12",
		entrypoint: "src/index.ts",
		env: {
			BETTER_AUTH_URL: bindings.text("https://learn-mcp-step-10.amna-noor.workers.dev"),
			BETTER_AUTH_SECRET: bindings.secret(),
			DB: bindings.d1({
				name: "learn-mcp-step-10-auth",
				id: "da804248-f886-4529-9328-f23ccad14009",
			}),
			HYPERDRIVE: bindings.hyperdrive({
				id: "621b81b552f148caae86b1e45f86f1db",
			}),
			HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({
				id: "0f903efb1d2843e1ac4559558d0538ec",
			}),
			SETTINGS: bindings.kv({
				id: "30f999db5dd742b189701056aa1195da",
			}),
			AI: bindings.ai(),
		},
	},
});
