export class EphemeralStorage {
  private values = new Map<string, unknown>();
  private disposed = false;

  async getKeys(): Promise<string[]> {
    return [...this.values.keys()];
  }

  async getEntries<T>(): Promise<[string, T][]> {
    return [...this.values.entries()].map(
      ([key, value]) => [key, structuredClone(value) as T]
    );
  }

  async getItem<T>(key: string): Promise<T | undefined> {
    return structuredClone(this.values.get(key)) as
      T | undefined;
  }

  async setItem<T>(key: string, value: T): Promise<void> {
    if (this.disposed) return;

    this.values.set(key, structuredClone(value));
  }

  async removeItem(key: string): Promise<void> {
    this.values.delete(key);
  }

  dispose(): void {
    this.disposed = true;
    this.values.clear();
  }
}
