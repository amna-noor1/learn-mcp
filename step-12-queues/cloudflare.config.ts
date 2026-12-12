import { bindings, defineConfig, exports as workerExports } from "cf/config";

/**
 * Secret-like files were detected but not read or migrated: .dev.vars.example. Only `secrets.required` entries are migrated.
 * @see https://developers.cloudflare.com/workers/configuration/secrets/
 */

export default defineConfig({
	worker: {
		name: "learn-mcp-step-12",
		compatibilityDate: "2026-12-12",
		compatibilityFlags: ["nodejs_compat"],
		entrypoint: "src/index.ts",
		exports: {
			UserState: workerExports.durableObject({ storage: "sqlite" }),
		},
		env: {
			BETTER_AUTH_URL: bindings.text("https://learn-mcp-step-12.amna-noor.workers.dev"),
			BETTER_AUTH_SECRET: bindings.secret(),
			DB: bindings.d1({
				name: "learn-mcp-step-12-auth",
				id: "d5cc27c6-0523-4c9e-a225-c68acdf75809",
			}),
			HYPERDRIVE: bindings.hyperdrive({
				id: "b59cf52fde8a483386b92ac8ea463521",
			}),
			SETTINGS: bindings.kv({
				id: "0d29746ec6e1498fbcb0c25ea98fa2ef",
			}),
			ORDER_IMPORTS: bindings.queue({
				name: "learn-mcp-step-12-order-imports",
			}),
			AI: bindings.ai(),
			USER_STATE: bindings.durableObject({
				worker: "learn-mcp-step-12",
				exportName: "UserState",
			}),
		},
	},
});