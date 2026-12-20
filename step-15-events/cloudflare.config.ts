import { bindings, defineConfig, exports as workerExports, triggers } from "cf/config";

/**
 * Secret-like files were detected but not read or migrated: .dev.vars.example. Only `secrets.required` entries are migrated.
 * @see https://developers.cloudflare.com/workers/configuration/secrets/
 */

export default defineConfig({
	worker: {
		name: "learn-mcp-step-15",
		compatibilityDate: "2026-12-16",
		compatibilityFlags: ["nodejs_compat"],
		entrypoint: "src/index.ts",
		exports: {
			UserState: workerExports.durableObject({ storage: "sqlite" }),
			GenerateSalesReport: workerExports.workflow({ name: "learn-mcp-step-15-generate-sales-report" }),
		},
		triggers: [
			triggers.queue({
				name: "learn-mcp-step-15-order-imports",
				maxBatchSize: 5,
				maxBatchTimeout: 5,
				maxRetries: 3,
				deadLetterQueue: "learn-mcp-step-15-order-imports-dlq",
			}),
			triggers.queue({
				name: "learn-mcp-step-15-order-imports-dlq",
				maxBatchSize: 10,
				maxBatchTimeout: 5,
			}),
			triggers.queue({
				name: "learn-mcp-step-15-events",
				maxBatchSize: 10,
				maxBatchTimeout: 5,
				maxRetries: 3,
				deadLetterQueue: "learn-mcp-step-15-events-dlq",
			}),
			triggers.queue({
				name: "learn-mcp-step-15-events-dlq",
				maxBatchSize: 10,
				maxBatchTimeout: 5,
			}),
		],
		env: {
			BETTER_AUTH_URL: bindings.text("https://learn-mcp-step-15.amna-noor.workers.dev"),
			BETTER_AUTH_SECRET: bindings.secret(),
			DB: bindings.d1({
				name: "learn-mcp-step-13-auth",
				id: "aafef524-8588-4766-b9c8-c30b33565296",
			}),
			HYPERDRIVE: bindings.hyperdrive({
				id: "b59cf52fde8a483386b92ac8ea463521",
			}),
			SETTINGS: bindings.kv({
				id: "c111727d05a0456b81aaebe3e6122da8",
			}),
			ORDER_IMPORTS: bindings.queue({
				name: "learn-mcp-step-15-order-imports",
			}),
			EVENTS_QUEUE: bindings.queue({
				name: "learn-mcp-step-15-events",
			}),
			AI: bindings.ai(),
			USER_STATE: bindings.durableObject({
				worker: "learn-mcp-step-15",
				exportName: "UserState",
			}),
			SALES_REPORT: bindings.workflow({
				name: "learn-mcp-step-15-generate-sales-report",
				worker: "learn-mcp-step-15",
				exportName: "GenerateSalesReport",
			}),
		},
	},
});