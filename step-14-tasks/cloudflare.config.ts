import { bindings, defineConfig, exports as workerExports, triggers } from "cf/config";

/**
 * Secret-like files were detected but not read or migrated: .dev.vars.example. Only `secrets.required` entries are migrated.
 * @see https://developers.cloudflare.com/workers/configuration/secrets/
 */

export default defineConfig({
	worker: {
		name: "learn-mcp-step-14",
		compatibilityDate: "2026-12-13",
		compatibilityFlags: ["nodejs_compat"],
		entrypoint: "src/index.ts",
		exports: {
			UserState: workerExports.durableObject({ storage: "sqlite" }),
			GenerateSalesReport: workerExports.workflow({ name: "learn-mcp-step-14-generate-sales-report" }),
		},
		triggers: [
			triggers.queue({
				name: "learn-mcp-step-14-order-imports",
				maxBatchSize: 5,
				maxBatchTimeout: 5,
				maxRetries: 3,
				deadLetterQueue: "learn-mcp-step-14-order-imports-dlq",
			}),
			triggers.queue({
				name: "learn-mcp-step-14-order-imports-dlq",
				maxBatchSize: 10,
				maxBatchTimeout: 5,
			}),
		],
		env: {
			BETTER_AUTH_URL: bindings.text("https://learn-mcp-step-14.amna-noor.workers.dev"),
			BETTER_AUTH_SECRET: bindings.secret(),
			DB: bindings.d1({
				name: "learn-mcp-step-13-auth",
				id: "aafef524-8588-4766-b9c8-c30b33565296",
			}),
			HYPERDRIVE: bindings.hyperdrive({
				id: "b59cf52fde8a483386b92ac8ea463521",
			}),
			SETTINGS: bindings.kv({
				id: "a91461d28a7049f3a41abaa0a0134dd3",
			}),
			ORDER_IMPORTS: bindings.queue({
				name: "learn-mcp-step-14-order-imports",
			}),
			AI: bindings.ai(),
			USER_STATE: bindings.durableObject({
				worker: "learn-mcp-step-14",
				exportName: "UserState",
			}),
			SALES_REPORT: bindings.workflow({
				name: "learn-mcp-step-14-generate-sales-report",
				worker: "learn-mcp-step-14",
				exportName: "GenerateSalesReport",
			}),
		},
	},
});