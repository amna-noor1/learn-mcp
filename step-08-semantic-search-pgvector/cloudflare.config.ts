import { bindings, defineConfig } from "cf/config";

/**
 * Secret-like files were detected but not read or migrated: .dev.vars.example. Only `secrets.required` entries are migrated.
 * @see https://developers.cloudflare.com/workers/configuration/secrets/
 */

export default defineConfig({
	worker: {
		name: "learn-mcp-step-08",
		compatibilityDate: "2026-12-11",
		entrypoint: "src/index.ts",
		env: {
			BETTER_AUTH_URL: bindings.text("https://learn-mcp-step-08.amna-noor.workers.dev"),
			BETTER_AUTH_SECRET: bindings.secret(),
			DB: bindings.d1({
				name: "learn-mcp-step-08-auth",
				id: "f0aca30b-dda3-4564-9044-4dfc3b2df650",
			}),
			HYPERDRIVE: bindings.hyperdrive({
				id: "4d3b7f9803ad4295936909281b08b5d6",
			}),
			HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({
				id: "dd834551803b40069a4220c371eca5a4",
			}),
			SETTINGS: bindings.kv({
				id: "e539f9b2c99a4bafb40322115bc8fd57",
			}),
			AI: bindings.ai(),
		},
	},
});
