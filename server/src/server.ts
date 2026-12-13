import "./config/env"; // validates server/.env first
import { app } from "./app";
import { env } from "./config/env";
import { prisma } from "./lib/prisma";
import { syncPropertyCatalog } from "./properties/sync";
import { syncRbacCatalog } from "./rbac/service";
import { syncBillingCatalog } from "./services/billing/seed";
import { backfillFreeSlots } from "./services/billing/backfill";
import { seedStoreChannels } from "./services/billing/storeSeed";
import { startJobs } from "./jobs";

async function start(): Promise<void> {
  try {
    await prisma.$connect();
  } catch (error) {
    console.error("\n❌ Could not connect to MySQL. Check DATABASE_URL in server/.env and that MySQL is running.\n", error);
    process.exit(1);
  }
  // Keep roles / permissions / default settings in MySQL in sync with the code catalog.
  await syncRbacCatalog();
  // Property types, field schemas and amenities (served to Android, iOS and the Admin Panel).
  await syncPropertyCatalog();
  // Landlord billing: default plans (version 1), add-ons and settings (only missing rows).
  await syncBillingCatalog();
  // Android / iOS setup for every plan period (store ids + prices), once per period, so the apps show plans.
  await seedStoreChannels().catch(() => console.error("[billing] store channel setup failed"));
  // One time: free slots for landlords who had properties before billing (background, idempotent).
  void backfillFreeSlots().catch(() => console.error("[billing] free slot backfill failed"));

  const server = app.listen(env.PORT, () => {
    console.log(`\n🏠 SafeRent API running on http://localhost:${env.PORT}  (email: ${env.EMAIL_PROVIDER})`);
    console.log(`   API docs: http://localhost:${env.PORT}/api/v1/docs\n`);
  });

  // Time-based work (agreed lease closes, review publication).
  const stopJobs = startJobs();

  const shutdown = async () => {
    stopJobs();
    server.close();
    await prisma.$disconnect();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

void start();
