import { syncAdmitadCoupons } from "@/lib/integrations/admitad/coupon-sync";

const argv = process.argv.slice(2);
const dryRun = argv.includes("--dry-run");
const batchArg = argv.find((arg) => arg.startsWith("--batch-size="));
const batchSize = Number(batchArg?.split("=")[1] ?? 100);

async function main(): Promise<void> {
  const result = await syncAdmitadCoupons({ dryRun, batchSize });
  console.log("[admitad-coupons] result:", JSON.stringify(result, null, 2));
  if (!dryRun && result.fetched > 0 && result.upserted === 0) {
    process.exitCode = 1;
  }
}

void main().catch((error) => {
  console.error("[admitad-coupons] fatal:", error);
  process.exitCode = 1;
});
