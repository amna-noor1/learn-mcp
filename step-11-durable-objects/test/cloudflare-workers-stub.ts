// Stand-in for cloudflare:workers so unit tests can construct UserState in Node.
export class DurableObject<E = unknown> {
  ctx: { storage: unknown };
  env: E;
  constructor(ctx: { storage: unknown }, env: E) {
    this.ctx = ctx;
    this.env = env;
  }
}
