const safeLogger = require("../../lib/safeLogger");
const dotenv = require("dotenv").config();

const { Worker } = require("bullmq");
const { registerPushBroadcastScheduler } = require("./scheduler");
const { connection } = require("../../lib/redis");
const { processPendingBroadcasts } = require("../../services/push.service");

const worker = new Worker("push-broadcast", () => processPendingBroadcasts(), {
  connection,
  concurrency: 1,
});

worker.on("error", (error) => {
  safeLogger.error("jobs.push.worker:14", error);
});

worker.on("completed", (job, result) => {
  if (result?.processed?.length) {
    safeLogger.info("jobs.push.worker:19");
  }
});

worker.on("failed", (job, error) => {
  safeLogger.error("jobs.push.worker:26", error);
});

registerPushBroadcastScheduler()
  .then(() =>
    safeLogger.log("jobs.push.worker:31"),
  )
  .catch((error) => {
    safeLogger.error("jobs.push.worker:34", error);
    process.exit(1);
  });
