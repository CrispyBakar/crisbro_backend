const Redis = require("ioredis");

const options = {
  maxRetriesPerRequest: null, // wajib null untuk BullMQ
};

function createRedis(overrides = {}) {
  const clientOptions = { ...options, ...overrides };
  if (process.env.REDIS_URL) return new Redis(process.env.REDIS_URL, clientOptions);
  return new Redis({
    ...clientOptions,
    host: process.env.REDIS_HOST || "127.0.0.1",
    port: Number(process.env.REDIS_PORT || 6379),
    username: process.env.REDIS_USERNAME || undefined,
    password: process.env.REDIS_PASSWORD || undefined,
  });
}

const connection = createRedis();

module.exports = { connection, createRedis };
