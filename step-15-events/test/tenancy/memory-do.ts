import { UserState } from "../../src/user-state";

type MemoryStorage = {
  get<T>(key: string): Promise<T | undefined>;
  put<T>(key: string, value: T): Promise<void>;
  delete(key: string): Promise<boolean>;
  transaction<T>(closure: (txn: MemoryStorage) => Promise<T>): Promise<T>;
  setAlarm(scheduledTime: number | Date): Promise<void>;
  getAlarm(): Promise<number | null>;
  deleteAlarm(): Promise<void>;
};

function delay(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 5));
}

export function memoryStorage(): MemoryStorage {
  const map = new Map<string, unknown>();
  let alarm: number | null = null;
  let chain: Promise<void> = Promise.resolve();
  const storage: MemoryStorage = {
    async get<T>(key: string) {
      await delay();
      const value = map.get(key);
      return value === undefined ? undefined : structuredClone(value) as T;
    },
    async put(key, value) {
      await delay();
      map.set(key, structuredClone(value));
    },
    async delete(key) {
      map.delete(key);
      return true;
    },
    transaction(fn) {
      const run = chain.then(() => fn(storage));
      chain = run.then(() => undefined, () => undefined);
      return run;
    },
    async setAlarm(scheduledTime) {
      alarm = scheduledTime instanceof Date ? scheduledTime.getTime() : scheduledTime;
    },
    async getAlarm() {
      return alarm;
    },
    async deleteAlarm() {
      alarm = null;
    },
  };
  return storage;
}

export function memoryContext() {
  return { storage: memoryStorage() };
}

export function memoryUserStateBinding() {
  const states = new Map<string, UserState>();
  const names: string[] = [];
  return {
    names,
    idFromName(name: string) {
      names.push(name);
      return { toString: () => name, name };
    },
    get(id: { toString(): string }) {
      const key = id.toString();
      let state = states.get(key);
      if (!state) {
        state = new UserState(memoryContext() as never, {} as never);
        states.set(key, state);
      }
      return state;
    },
  };
}
