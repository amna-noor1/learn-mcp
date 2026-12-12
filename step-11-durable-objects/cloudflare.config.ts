import { bindings, defineConfig, exports as workerExports } from "cf/config";

/**
 * Secret-like files were detected but not read or migrated: .dev.vars.example. Only `secrets.required` entries are migrated.
 * @see https://developers.cloudflare.com/workers/configuration/secrets/
 */

export default defineConfig({
	worker: {
		name: "learn-mcp-step-11",
		compatibilityDate: "2026-12-12",
		compatibilityFlags: ["nodejs_compat"],
		entrypoint: "src/index.ts",
		exports: {
			UserState: workerExports.durableObject({ storage: "sqlite" }),
		},
		env: {
			BETTER_AUTH_URL: bindings.text("https://learn-mcp-step-11.amna-noor.workers.dev"),
			BETTER_AUTH_SECRET: bindings.secret(),
			DB: bindings.d1({
				name: "learn-mcp-step-11-auth",
				id: "5bce2029-c7be-4596-ad2a-847534530b2e",
			}),
			HYPERDRIVE: bindings.hyperdrive({
				id: "b59cf52fde8a483386b92ac8ea463521",
			}),
			SETTINGS: bindings.kv({
				id: "04cb6e5a6c82407796cb6528702e160b",
			}),
			AI: bindings.ai(),
			USER_STATE: bindings.durableObject({
				worker: "learn-mcp-step-11",
				exportName: "UserState",
			}),
		},
	},
});
