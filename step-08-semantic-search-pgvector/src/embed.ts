// The question and the stored passages must use one model.
// Vectors from a different model are not comparable, even when both lists have 1,024 numbers.

export const EMBEDDING_DIMENSIONS = 1024;
export const EMBEDDING_MODEL = "@cf/baai/bge-m3";

// Tuned on evals/retrieval.json. The test embedder and bge-m3 do not share a scale.
export const TEST_SIMILARITY_THRESHOLD = 0.2;
export const WORKERS_SIMILARITY_THRESHOLD = 0.45;

export type EmbedMode = "test" | "workers";

export type AiBinding = {
  run(model: string, input: { text: string[] }): Promise<unknown>;
};

export function embedModeFrom(env: { STOCKROOM_EMBEDDER?: string }): EmbedMode {
  return env.STOCKROOM_EMBEDDER === "test" ? "test" : "workers";
}

export function thresholdFor(mode: EmbedMode): number {
  return mode === "test" ? TEST_SIMILARITY_THRESHOLD : WORKERS_SIMILARITY_THRESHOLD;
}

export function assertVectors(vectors: number[][]): void {
  for (const vector of vectors) {
    if (!Array.isArray(vector) || vector.length !== EMBEDDING_DIMENSIONS) {
      throw new Error(`Expected every embedding to have ${EMBEDDING_DIMENSIONS} numbers`);
    }
    for (const value of vector) {
      if (typeof value !== "number" || !Number.isFinite(value)) {
        throw new Error(`Expected every embedding to have ${EMBEDDING_DIMENSIONS} numbers`);
      }
    }
  }
}

// Same text always returns the same vector. No network, so unit tests and CI can run it.
export function testEmbed(text: string): number[] {
  const vector = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
  const tokens = text.toLowerCase().match(/[a-z0-9]+/g) ?? ["empty"];
  for (const token of tokens) {
    if (token.length < 3 && !/^\d+$/.test(token)) continue;
    let hash = 2166136261;
    for (let i = 0; i < token.length; i++) {
      hash ^= token.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    const index = (hash >>> 0) % EMBEDDING_DIMENSIONS;
    vector[index] += 1;
  }
  let sum = 0;
  for (const value of vector) sum += value * value;
  const norm = Math.sqrt(sum) || 1;
  return vector.map((value) => value / norm);
}

export function vectorLiteral(values: number[]): string {
  assertVectors([values]);
  return `[${values.join(",")}]`;
}

function vectorsFromAi(result: unknown, expected: number): number[][] {
  const payload = result as { data?: unknown; result?: { data?: unknown } };
  const data = payload?.data ?? payload?.result?.data;
  if (!Array.isArray(data)) throw new Error(`Expected every embedding to have ${EMBEDDING_DIMENSIONS} numbers`);
  if (data.length === EMBEDDING_DIMENSIONS && typeof data[0] === "number") {
    if (expected !== 1) throw new Error("Workers AI returned the wrong number of vectors");
    return [data as number[]];
  }
  if (data.length !== expected) throw new Error("Workers AI returned the wrong number of vectors");
  return data as number[][];
}

export async function embedTexts(
  texts: string[],
  options: { mode: EmbedMode; ai?: AiBinding },
): Promise<number[][]> {
  if (texts.length === 0) return [];
  if (options.mode === "test") {
    const vectors = texts.map((text) => testEmbed(text));
    assertVectors(vectors);
    return vectors;
  }
  if (!options.ai) throw new Error("Workers AI binding is missing");
  const result = await options.ai.run(EMBEDDING_MODEL, { text: texts });
  const vectors = vectorsFromAi(result, texts.length);
  assertVectors(vectors);
  return vectors;
}
