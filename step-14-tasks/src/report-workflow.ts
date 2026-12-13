import { WorkflowEntrypoint } from "cloudflare:workers";
import { runReportWorkflow, type ReportParams, type ReportWorkflowEnv } from "./report-job";

type WorkflowEvent = {
  payload: ReportParams;
  instanceId: string;
};

type WorkflowStep = {
  do<T>(name: string, callback: () => Promise<T>): Promise<T>;
  waitForEvent<T>(name: string, options: { type: string; timeout?: string | number }): Promise<{ payload: T; type: string }>;
};

// The class name is the Worker export. The Cloudflare Workflow resource is
// learn-mcp-step-14-generate-sales-report. While a wait is pending
// the instance is hibernating: it uses no CPU until approve_report sends the
// event or the two-day timeout fires.
export class GenerateSalesReport extends WorkflowEntrypoint<ReportWorkflowEnv, ReportParams> {
  async run(event: WorkflowEvent, step: WorkflowStep) {
    return runReportWorkflow(
      this.env,
      {
        orgId: event.payload.orgId,
        userId: event.payload.userId,
        requestId: event.payload.requestId,
        year: event.payload.year,
        months: event.payload.months ?? 12,
        runId: event.instanceId,
      },
      step,
    );
  }
}
