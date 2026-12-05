# SkillTwin Backend API Documentation

Base URL: `http://localhost:4000/api`

All responses follow a unified envelope:

```json
{
  "success": true,
  "message": "Descriptive message",
  "data": {}
}
```

Error responses:

```json
{
  "success": false,
  "message": "Error summary",
  "error": {
    "code": "ERROR_CODE",
    "details": []
  }
}
```

Protected routes require `Authorization: Bearer <jwt_token>`.

---

## Health

### `GET /api/health`
Verifies backend and PostgreSQL connectivity.

---

## Authentication (`/api/auth`)

### `POST /api/auth/register`
Creates a new user account and returns `{ user, token }`.
- Body: `{ "name": "R. Sharma", "email": "expert@example.com", "password": "Password123!", "role": "EXPERT" }`

### `POST /api/auth/login`
Authenticates an existing user and returns `{ user, token }`.
- Body: `{ "email": "expert@example.com", "password": "Password123!" }`

### `POST /api/auth/demo`
Returns a scoped JWT for the default frontend demo expert account (`expert@skilltwin.local`), enabling seamless integration with the existing login-free UI.

### `GET /api/auth/me` *(Auth required)*
Returns the authenticated user's profile.

---

## Recording Sessions (`/api/recordings`) *(Auth required)*

### `POST /api/recordings/start`
Creates a new recording session with status `RECORDING`.
- Body: `{ "title": "Panel assembly", "description": "Optional notes" }`

### `GET /api/recordings`
Lists the authenticated user's recording sessions ordered newest-first.

### `GET /api/recordings/:id`
Returns a single recording session (owner only).

### `POST /api/recordings/:id/uploading`
Transitions an active session to `UPLOADING`.

### `POST /api/recordings/:id/complete`
Marks a session `COMPLETED` and sets `completedAt`. Prevents duplicate completion (`409 Conflict`).

### `POST /api/recordings/:id/cancel`
Cancels an unfinished (`RECORDING` or `UPLOADING`) session (`CANCELLED`).

---

## Videos (`/api/videos`) *(Auth required)*

### `POST /api/videos/upload/init`
Validates file metadata, creates a `PENDING` video record in PostgreSQL, transitions any linked `recordingSessionId` to `UPLOADING`, and returns signed Cloudinary upload parameters.
- Body:
```json
{
  "title": "Panel assembly demo",
  "description": "Optional description",
  "expertName": "R. Sharma",
  "category": "Assembly",
  "fileName": "panel_assembly.mp4",
  "fileSize": 10485760,
  "mimeType": "video/mp4",
  "source": "upload",
  "recordingSessionId": "optional-uuid"
}
```
- Returns `{ video, uploadParams }`. The client uploads directly to `uploadParams.uploadUrl` (using standard multipart `POST` or Cloudinary chunked `Content-Range` + `X-Unique-Upload-Id` for files > `chunkSizeBytes`).

### `POST /api/videos/upload/complete`
Verifies the asset directly against Cloudinary Admin API using the server-assigned `publicId`, validates format/size/duration, marks the video `READY`, stores HTTPS `secureUrl` and `thumbnailUrl`, and auto-completes any linked recording session.
- Body: `{ "videoId": "uuid", "publicId": "skilltwin/videos/vid_...", "duration": 145 }`

### `GET /api/videos`
Lists the authenticated user's videos.
- Query params: `status`, `category`, `search`, `limit`, `offset`

### `GET /api/videos/:id`
Returns a single video's metadata and HTTPS `playbackUrl` / `secureUrl` (owner only).

### `PATCH /api/videos/:id`
Updates video metadata (`title`, `description`, `expertName`, `category`, `steps`, `tools`) (owner only).

### `DELETE /api/videos/:id`
Verifies ownership, deletes the video asset from Cloudinary, and removes the database record.

### `POST /api/videos/:id/analyze`
Queues AI instruction generation (`skill/ai_server.py`) for a ready video, updating `aiStatus` (`QUEUED` -> `COMPLETED` / `FAILED`) and populating `steps`, `tools`, and `aiMetadata`.

### `POST /api/videos/:id/ask`
Answers a viewer's question about the currently watched video using ChromaDB semantic retrieval + local Qwen3-VL / Gemini.
- Body: `{ "question": "Why torque before checking alignment?", "currentSeconds": 74 }`
- Returns: `{ "answer": "...", "citations": [{ "start": 74, "end": 95, "timestamp": "01:14", "text": "..." }], "responseTimeSeconds": 0.85 }`

---

## Try It Yourself Practice (`/api/practice`) *(Auth required)*

### `POST /api/practice/start`
Starts or resumes an in-progress `PracticeSession` for a video's structured workflow (`{ "videoId": "uuid", "reset": false }`).

### `GET /api/practice/video/:videoId`
Returns the learner's latest `PracticeSession` and step-by-step progress (`stepResults`).

### `POST /api/practice/:id/evaluate`
Evaluates a throttled webcam snapshot + MediaPipe telemetry against the active workflow step via `skill/workflow_comparator.py`, enforcing confidence gating (`>= 0.72`) and saving progress to PostgreSQL without storing webcam images.

### `PATCH /api/practice/:id/step`
Updates `currentStepIndex` when the learner selects a step manually.
