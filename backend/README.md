# SkillTwin Backend

Modular Express.js + TypeScript + PostgreSQL + Prisma + Cloudinary backend for **SkillTwin** (excluding AI integration).

## Architecture Overview

- **Direct-to-Cloudinary Signed Uploads**: The backend never receives video binary payloads. Instead, it initializes a `PENDING` database record and issues SHA-1 signed upload parameters (`skilltwin/videos` folder), supports chunked uploads for large recordings (>20 MB), and verifies uploaded assets directly against Cloudinary's Admin API before marking them `READY`.
- **Recording Session Lifecycle**: Tracks expert recording sessions (`RECORDING` → `UPLOADING` → `COMPLETED` / `CANCELLED`), prevents duplicate completions, and links sessions 1-to-1 with uploaded videos.
- **JWT Auth & Ownership Isolation**: All video and recording routes require JWT authentication and enforce strict `userId` ownership checks. A `/api/auth/demo` endpoint issues a scoped JWT for the default frontend expert workspace so the existing login-free frontend works seamlessly.
- **Future AI Extensibility**: The `Video` model includes `aiStatus` and `aiMetadata` JSON fields ready for future AI video analysis, workflow extraction, Q&A, and robotic task planning without breaking existing endpoints.

## Environment Variables

Copy `.env.example` to `.env` in `backend/` and fill in your credentials:

```bash
cp .env.example .env
```

Required variables:
- `DATABASE_URL` — PostgreSQL connection string
- `JWT_SECRET` — Strong random string (at least 16 characters)
- `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` — Cloudinary credentials
- `CORS_ORIGIN` — Frontend origin (default `http://localhost:5173`)

## Database Migrations & Running Locally

```bash
cd backend
npm install
npx prisma generate
npx prisma migrate dev --name init
npm run dev
```

In a separate terminal, start the existing frontend:

```bash
cd client
npm install
npm run dev
```

## Verification Commands

```bash
cd backend
npx prisma validate
npm run typecheck
npm run build
npm test
```

See [API_DOCS.md](./API_DOCS.md) for full endpoint documentation.
