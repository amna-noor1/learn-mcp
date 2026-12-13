// Stand-in for cloudflare:workers so unit tests can construct UserState in Node.
export class DurableObject<E = unknown> {
  ctx: { storage: unknown };
  env: E;
  constructor(ctx: { storage: unknown }, env: E) {
    this.ctx = ctx;
    this.env = env;
  }
}

export class WorkflowEntrypoint<E = unknown, T = unknown> {
  ctx: unknown;
  env: E;
  constructor(ctx: unknown, env: E) {
    this.ctx = ctx;
    this.env = env;
  }
  async run(_event: { payload: T; instanceId: string }, _step: unknown): Promise<unknown> {
    return undefined;
  }
}
