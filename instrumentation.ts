export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { startMemoryProbe } = await import(
      "./lib/observability/memory-probe"
    );
    startMemoryProbe();
  }
}
