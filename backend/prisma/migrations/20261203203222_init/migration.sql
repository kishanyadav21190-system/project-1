-- CreateEnum
CREATE TYPE "UserRole" AS ENUM ('EXPERT', 'ADMIN', 'VIEWER');

-- CreateEnum
CREATE TYPE "RecordingSessionStatus" AS ENUM ('RECORDING', 'UPLOADING', 'COMPLETED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "VideoStatus" AS ENUM ('PENDING', 'UPLOADING', 'PROCESSING', 'READY', 'FAILED');

-- CreateEnum
CREATE TYPE "VideoSource" AS ENUM ('UPLOAD', 'RECORD');

-- CreateEnum
CREATE TYPE "AiProcessingStatus" AS ENUM ('NOT_STARTED', 'QUEUED', 'COMPLETED', 'FAILED');

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "role" "UserRole" NOT NULL DEFAULT 'EXPERT',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "recording_sessions" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "status" "RecordingSessionStatus" NOT NULL DEFAULT 'RECORDING',
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "recording_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "videos" (
    "id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "expertName" TEXT NOT NULL DEFAULT 'Expert',
    "category" TEXT NOT NULL DEFAULT 'Assembly',
    "publicId" TEXT NOT NULL,
    "secureUrl" TEXT,
    "thumbnailUrl" TEXT,
    "duration" DOUBLE PRECISION,
    "format" TEXT,
    "fileSize" BIGINT,
    "status" "VideoStatus" NOT NULL DEFAULT 'PENDING',
    "source" "VideoSource" NOT NULL DEFAULT 'UPLOAD',
    "steps" JSONB,
    "tools" JSONB,
    "aiStatus" "AiProcessingStatus" NOT NULL DEFAULT 'NOT_STARTED',
    "aiMetadata" JSONB,
    "uploadedBy" UUID NOT NULL,
    "recordingSessionId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "videos_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE INDEX "recording_sessions_userId_status_idx" ON "recording_sessions"("userId", "status");

-- CreateIndex
CREATE INDEX "recording_sessions_userId_createdAt_idx" ON "recording_sessions"("userId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "videos_publicId_key" ON "videos"("publicId");

-- CreateIndex
CREATE UNIQUE INDEX "videos_recordingSessionId_key" ON "videos"("recordingSessionId");

-- CreateIndex
CREATE INDEX "videos_uploadedBy_status_idx" ON "videos"("uploadedBy", "status");

-- CreateIndex
CREATE INDEX "videos_uploadedBy_createdAt_idx" ON "videos"("uploadedBy", "createdAt");

-- AddForeignKey
ALTER TABLE "recording_sessions" ADD CONSTRAINT "recording_sessions_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "videos" ADD CONSTRAINT "videos_uploadedBy_fkey" FOREIGN KEY ("uploadedBy") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "videos" ADD CONSTRAINT "videos_recordingSessionId_fkey" FOREIGN KEY ("recordingSessionId") REFERENCES "recording_sessions"("id") ON DELETE SET NULL ON UPDATE CASCADE;
