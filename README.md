# Geyser & Grid

Hostel geyser and high-wattage appliance slot scheduler with wing-level electrical load caps, atomic DynamoDB capacity enforcement, EventBridge Scheduler lifecycle jobs, and SNS waitlist alerts.

## Live Deployment

- **Student View**: https://geyser-and-grid.amplify.app
- **Warden Console**: https://geyser-and-grid.amplify.app/warden

## Architecture

The project pairs a Next.js 16 frontend (`src/`, `types/`) with an AWS SAM backend (`backend/`) in `ap-south-1` (`Asia/Kolkata`).

- **Live API mode**: Set `NEXT_PUBLIC_API_URL` to the deployed API Gateway HTTP API URL.
- **Local mode**: Leave `NEXT_PUBLIC_API_URL` empty to persist state in browser `localStorage`.

```mermaid
flowchart LR
    Browser["Student / Warden Browser"] -->|"HTTPS"| Amplify["AWS Amplify Gen 3 (Next.js 16)"]
    Browser -->|"REST JSON"| ApiGw["Amazon API Gateway (HTTP API)"]

    ApiGw -->|"GET /wing/{wingId}, PUT /warden/config"| WingFn["WingFunction"]
    ApiGw -->|"GET /wings, /bookings, /waitlist\nPATCH /bookings/{id}, POST /waitlist, /reset"| GridOpsFn["GridOpsFunction"]
    ApiGw -->|"POST /book"| BookFn["BookSlotFunction"]
    ApiGw -->|"POST /skip"| SkipFn["SkipSlotFunction"]

    WingFn --> DDB[("DynamoDB: GeyserGridTable")]
    GridOpsFn --> DDB
    BookFn -->|"Atomic wattage check"| DDB
    SkipFn -->|"Free watts + FIFO waitlist pop"| DDB

    BookFn -->|"at() start & end schedules"| Scheduler["EventBridge Scheduler"]
    Scheduler -->|"SLOT_START / SLOT_END"| SNS["SNS: SlotAlertsTopic"]
    SkipFn -->|"SLOT_OPENED"| SNS
```

### DynamoDB Single-Table Layout (`GeyserGridTable`)

| `entityType` | Partition Key (`PK`) | Sort Key (`SK`) | Purpose |
|---|---|---|---|
| `WING_CONFIG` | `WING#<wingId>` | `CONFIG` | Wing `maxWatts` cap and `slotDurationMinutes` |
| `SLOT_USAGE` | `WING#<wingId>` | `SLOT#<YYYY-MM-DD>#<timeSlot>` | Atomic `activeWatts` and `bookingCount` |
| `BOOKING` | `BOOKING#<bookingId>` | `METADATA` | Student booking record and `status` |
| `WAITLIST` | `WAITLIST#<wingId>#<timeSlot>` | `<createdAt>#<waitlistId>` | Chronological FIFO waitlist queue |

### Project Structure

- `src/` — Next.js App Router pages (`/` for students, `/warden` for wardens), UI components, and API client (`src/lib/api.ts`).
- `types/` — Re-exports shared Zod schemas from `backend/src/shared/` via `@shared/*` for both frontend and Amplify builds.
- `backend/src/handlers/` — Lambda handlers (`wing.ts`, `bookSlot.ts`, `skipSlot.ts`, `gridOps.ts`).
- `backend/src/shared/` — Canonical Zod schemas and API contracts shared across frontend and backend.
- `backend/tests/` — Vitest unit and handler tests with mocked AWS SDK v3 clients.

## Local Development

```bash
cp .env.example .env.local
# Set NEXT_PUBLIC_API_URL=<ApiInvokeUrl> for Live API mode, or leave blank for Local Mode.

npm install
npm run dev
```

Open `/` for the Student view and `/warden` for the Warden console.

## Verification

```bash
npx tsc --noEmit
npm run lint
npm run build

npm --prefix backend run typecheck
npm --prefix backend test
npm --prefix backend run build
```

## AWS Deployment

### 1. Backend (AWS SAM)

```bash
npm --prefix backend install
npm --prefix backend test

cd backend
sam validate --lint
sam build
sam deploy --profile geyser-prod --no-confirm-changeset
```

Subscribe an email address to `SlotAlertsTopicArn` from the stack outputs if you want live SNS alerts.

### 2. Frontend (AWS Amplify Gen 3)

```bash
aws amplifygen3 create --name geyser-and-grid --profile geyser-prod --region ap-south-1
aws amplifygen3 var set NEXT_PUBLIC_API_URL "<ApiInvokeUrl>" -e preview -e production --profile geyser-prod --region ap-south-1
aws amplifygen3 deploy --profile geyser-prod --region ap-south-1
aws amplifygen3 deploy -e production --profile geyser-prod --region ap-south-1
```

Then update `CorsAllowOrigins` in the SAM stack with your Amplify URLs:

```bash
cd backend
sam deploy --profile geyser-prod --no-confirm-changeset \
  --parameter-overrides "CorsAllowOrigins=http://localhost:3000,https://<preview-url>,https://geyser-and-grid.amplify.app"
```
