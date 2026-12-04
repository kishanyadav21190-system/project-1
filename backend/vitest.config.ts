import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    globals: true,
    testTimeout: 15000,
    env: {
      NODE_ENV: 'test',
      DATABASE_URL:
        process.env.DATABASE_URL ||
        'postgresql://postgres:postgres@localhost:5432/skilltwin?schema=public',
      JWT_SECRET:
        process.env.JWT_SECRET ||
        'test-jwt-secret-at-least-32-characters-long',
      CLOUDINARY_CLOUD_NAME: process.env.CLOUDINARY_CLOUD_NAME || 'test-cloud',
      CLOUDINARY_API_KEY: process.env.CLOUDINARY_API_KEY || 'test-api-key',
      CLOUDINARY_API_SECRET:
        process.env.CLOUDINARY_API_SECRET || 'test-api-secret',
    },
  },
});
