// Types for the Workers runtime module. The deployed Worker uses the real
// class. Tests replace the module with a small stub.
declare module "cloudflare:workers" {
  interface DurableObjectTransaction {
    get<T = unknown>(key: string): Promise<T | undefined>;
    put<T>(key: string, value: T): Promise<void>;
    delete(key: string): Promise<boolean | void>;
  }

  interface DurableObjectStorage extends DurableObjectTransaction {
    transaction<T>(closure: (txn: DurableObjectTransaction) => Promise<T>): Promise<T>;
    setAlarm(scheduledTime: number | Date): Promise<void>;
    getAlarm(): Promise<number | null>;
    deleteAlarm(): Promise<void>;
  }

  interface DurableObjectState {
    storage: DurableObjectStorage;
  }

  export class DurableObject<E = unknown> {
    ctx: DurableObjectState;
    env: E;
    constructor(ctx: DurableObjectState, env: E);
  }

  export abstract class WorkflowEntrypoint<Env = unknown, T = unknown> {
    protected ctx: ExecutionContext;
    protected env: Env;
    constructor(ctx: ExecutionContext, env: Env);
    abstract run(event: { payload: T; instanceId: string }, step: WorkflowStep): Promise<unknown>;
  }

  export abstract class WorkflowStep {
    do<T>(name: string, callback: () => Promise<T>): Promise<T>;
    waitForEvent<T>(name: string, options: { type: string; timeout?: string | number }): Promise<{ payload: T; type: string; timestamp: Date }>;
  }
}
