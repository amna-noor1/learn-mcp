import { bindings, defineConfig } from "cf/config";

/**
 * Secret-like files were detected but not read or migrated: .dev.vars.example. Only `secrets.required` entries are migrated.
 * @see https://developers.cloudflare.com/workers/configuration/secrets/
 */

export default defineConfig({
	worker: {
		name: "learn-mcp-step-09",
		compatibilityDate: "2026-12-12",
		entrypoint: "src/index.ts",
		env: {
			BETTER_AUTH_URL: bindings.text("https://learn-mcp-step-09.amna-noor.workers.dev"),
			BETTER_AUTH_SECRET: bindings.secret(),
			DB: bindings.d1({
				name: "learn-mcp-step-09-auth",
				id: "9fb13531-4ca7-4303-a6ce-08a0e98d8450",
			}),
			HYPERDRIVE: bindings.hyperdrive({
				id: "3f9b61caa87247c0a31f32f3172aa88a",
			}),
			HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({
				id: "7419f54a6a634f0b8bb03ac326b25c96",
			}),
			SETTINGS: bindings.kv({
				id: "f08756ca6b1f4334b9d7a2e040c1606b",
			}),
			AI: bindings.ai(),
		},
	},
});
