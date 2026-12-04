const safeLogger = require("./safeLogger");
const { Queue } = require("bullmq");
const { createRedis } = require("./redis");

let readyQueue;

function getSaleWebhookQueue() {
  if (!readyQueue) {
    const connection = createRedis({
      lazyConnect: true,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
      commandTimeout: 5000,
      connectTimeout: 3000,
    });

    const queue = new Queue("customer-sync", { connection });
    queue.on("error", (error) => {
      safeLogger.error("lib.saleWebhookQueue:18", error);
    });
    readyQueue = queue.waitUntilReady().then(() => queue).catch(async (error) => {
      connection.disconnect();
      await queue.close();
      readyQueue = undefined;
      throw error;
    });
  }
  return readyQueue;
}

module.exports = { getSaleWebhookQueue };
