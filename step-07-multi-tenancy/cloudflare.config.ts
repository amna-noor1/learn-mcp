import { bindings, defineConfig } from "cf/config";

/**
 * Secret-like files were detected but not read or migrated: .dev.vars.example. Only `secrets.required` entries are migrated.
 * @see https://developers.cloudflare.com/workers/configuration/secrets/
 */

export default defineConfig({
	worker: {
		name: "learn-mcp-step-07",
		compatibilityDate: "2026-12-10",
		entrypoint: "src/index.ts",
		env: {
			BETTER_AUTH_URL: bindings.text("https://learn-mcp-step-07.amna-noor.workers.dev"),
			BETTER_AUTH_SECRET: bindings.secret(),
			DB: bindings.d1({
				name: "learn-mcp-step-07-auth",
				id: "b095bd0b-e906-4cda-92b7-90ebd9a34d00",
			}),
			HYPERDRIVE: bindings.hyperdrive({
				id: "20d021bb0dee4bf68c95fcc58e80dbb8",
			}),
			HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({
				id: "7ab748630b2b406eb13324dd3c948514",
			}),
			SETTINGS: bindings.kv({
				id: "b27cba9da1f44b17a11552b544d89482",
			}),
		},
	},
});
